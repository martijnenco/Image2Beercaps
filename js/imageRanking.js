// Sorts several images by how recognizable they are as a mosaic of the user's caps, so that one of
// them can be picked as target image. Images and mosaics are only kept as small previews in memory.

import { cellCentre, mosaicSize } from './geometry.js';
import { generateMosaicOptimized } from './gridGenerator.js';
import { levelOf } from './recognizability.js';
import { runSolverJob } from './solverClient.js';
import { planMosaic } from './targetSize.js';

// Longest side of the copy that the mosaic is made from, and of the previews, in pixels
const COPY_SIZE = 600;
const PREVIEW_SIZE = 280;

// Larger mosaics are not improved as a whole picture (see pictureSearch.js), which would take
// seconds per image and hardly changes the order. A smaller grid instead would change it a lot.
const MAX_IMPROVED_CELLS = 1200;

const LEVEL_TEXTS = {
    good: 'Easy to recognize',
    fair: 'Partly recognizable',
    poor: 'Hard to recognize'
};
const PROBLEM_TEXTS = {
    contrast: 'Too little contrast',
    detail: 'Details too small for this mosaic'
};

/**
 * Order of two results: rated images from most to least recognizable, then those with a problem,
 * then those that couldn't be rated, then unreadable files. Otherwise in the order they were given.
 * @param {Object} a - Result {index, score, problem, note, unreadable}
 * @param {Object} b - Result
 * @returns {number} Negative if a comes first
 */
export function compareResults(a, b) {
    const group = ({ problem, note, unreadable }) => unreadable ? 3 : note ? 2 : problem ? 1 : 0;
    return group(a) - group(b) || (b.score ?? 0) - (a.score ?? 0) || a.index - b.index;
}

function createCanvas(width, height, maxSize) {
    const scale = Math.min(1, maxSize / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    return canvas;
}

function shrink(source, width, height, maxSize) {
    const canvas = createCanvas(width, height, maxSize);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
}

/** Decode an image file; only the small copy stays in memory */
async function readSmallCopy(file) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    try {
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error('Not a readable image'));
            img.src = url;
        });
        const { naturalWidth: width, naturalHeight: height } = img;
        if (!(width > 0 && height > 0)) throw new Error('Image without a size');
        return { copy: shrink(img, width, height, COPY_SIZE), width, height };
    } finally {
        img.onload = null;
        img.onerror = null;
        img.removeAttribute('src');
        URL.revokeObjectURL(url);
    }
}

function drawMosaicPreview(grid, { width, height, layout }) {
    const size = mosaicSize(width, height, layout);
    const canvas = createCanvas(size.width * PREVIEW_SIZE, size.height * PREVIEW_SIZE, PREVIEW_SIZE);
    const scale = canvas.width / size.width;
    const ctx = canvas.getContext('2d');
    for (const { row, col, beercapColor: { r, g, b } } of grid.flat()) {
        const { x, y } = cellCentre(row, col, layout);
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.beginPath();
        ctx.arc(x * scale, y * scale, scale / 2, 0, Math.PI * 2);
        ctx.fill();
    }
    return canvas;
}

/** Make a quick mosaic of an image (without turning caps) and rate it */
async function rateImage({ copy, width, height }, { beercaps, sizeSettings, layout, options }) {
    const plan = planMosaic(sizeSettings, {
        totalCaps: beercaps.reduce((sum, { quantity }) => sum + quantity, 0),
        imageWidth: width,
        imageHeight: height,
        layout
    });
    if (!plan) return { note: 'Add beercaps to rate this image' };
    if (plan.error) return { note: plan.error };

    const { dimensions } = plan;
    // With a progress callback, the page gets a chance to react between the steps
    const { grid } = await generateMosaicOptimized(copy, beercaps, dimensions, () => {}, {
        ...options,
        buildPicture: dimensions.totalCells <= MAX_IMPROVED_CELLS ? options.buildPicture : null
    });
    const { data, width: copyWidth, height: copyHeight } = copy.getContext('2d').getImageData(0, 0, copy.width, copy.height);
    const { score, problem } = await runSolverJob('rateMosaic', {
        imageData: { data, width: copyWidth, height: copyHeight },
        gridDimensions: dimensions,
        cellColors: grid.flat().map(cell => cell.beercapColor)
    });
    return { score, problem, mosaic: drawMosaicPreview(grid, dimensions) };
}

/**
 * Connect the list of sorted images below the upload area
 * @param {Object} app
 * @param {Function} app.getSetup - () => what the mosaics depend on: {beercaps, sizeSettings (see
 *     planMosaic), layout, mode, distance, options (for generateMosaicOptimized, without rotation)}
 * @param {Function} app.chooseImage - Called with the File to use as target image
 * @returns {{start: Function, checkSetup: Function, markChosen: Function}} start(files) sorts files;
 *     checkSetup() has to be called when the library or a setting may have changed; markChosen(file)
 *     highlights the file that is the target image
 */
export function setupImageRanking({ getSetup, chooseImage }) {
    const panel = document.getElementById('image-ranking');
    const status = document.getElementById('image-ranking-status');
    const list = document.getElementById('image-ranking-list');
    const outdatedNote = document.getElementById('image-ranking-outdated');
    const againButton = document.getElementById('image-ranking-again');
    const closeButton = document.getElementById('image-ranking-close');

    let files = [];
    let results = []; // sorted, with their list item
    let run = 0; // increases with every start and stop, so that older runs notice
    let running = false;
    let ratedSetup = '';
    let chosen = null;

    const describeSetup = ({ beercaps, sizeSettings, layout, mode, distance }) => JSON.stringify([
        beercaps.map(({ id, quantity, color }) => [id, quantity, color.r, color.g, color.b]),
        sizeSettings,
        layout,
        mode,
        mode === 'readable' ? distance : null
    ]);

    const update = (outdated = !outdatedNote.classList.contains('hidden')) => {
        const done = results.length;
        const count = `${done} of ${files.length} images`;
        status.textContent = running ? `Making quick mosaics: ${count} done…`
            : done < files.length ? `Stopped: ${count} done.`
                : `${files.length} images${results.some(({ note }) => !note) ? ', best first' : ''}. Click one to use it.`;
        outdatedNote.classList.toggle('hidden', !outdated);
        againButton.classList.toggle('hidden', !outdated && (running || done === files.length));
        closeButton.textContent = running ? 'Cancel' : 'Close';
    };

    const markChosen = file => {
        chosen = file;
        for (const result of results) {
            const isChosen = result.file === file;
            result.item.classList.toggle('chosen', isChosen);
            result.button.setAttribute('aria-pressed', String(isChosen));
        }
    };

    const addResult = result => {
        const { file, original, mosaic, score, problem, note, unreadable } = result;
        result.item = document.createElement('li');
        result.button = document.createElement('button');
        result.button.type = 'button';
        result.button.className = 'ranking-image';
        result.button.disabled = Boolean(unreadable);
        result.button.addEventListener('click', () => chooseImage(file));

        const pictures = document.createElement('span');
        pictures.className = 'ranking-pictures';
        pictures.append(...[original, mosaic].filter(Boolean));

        const text = document.createElement('span');
        text.className = 'ranking-text';
        const name = document.createElement('span');
        name.className = 'ranking-name';
        name.textContent = file.name;
        name.title = file.name;
        const rating = document.createElement('span');
        const level = !note && !problem ? levelOf(score) : null;
        rating.className = `ranking-level ${level ?? 'none'}`;
        rating.textContent = note ?? PROBLEM_TEXTS[problem] ?? LEVEL_TEXTS[level];
        text.append(name, rating);

        result.button.append(pictures, text);
        result.item.append(result.button);

        const next = results.findIndex(other => compareResults(result, other) < 0);
        const position = next < 0 ? results.length : next;
        list.insertBefore(result.item, results[position]?.item ?? null);
        results.splice(position, 0, result);
        markChosen(chosen);
    };

    const clear = () => {
        results = [];
        list.replaceChildren();
    };

    const start = async newFiles => {
        const current = ++run;
        files = Array.from(newFiles);
        clear();
        const setup = getSetup();
        ratedSetup = describeSetup(setup);
        running = true;
        panel.classList.remove('hidden');
        update(false);

        // One at a time: decoded photos are large
        for (const [index, file] of files.entries()) {
            const result = { index, file };
            try {
                const image = await readSmallCopy(file);
                if (run !== current) return;
                result.original = shrink(image.copy, image.copy.width, image.copy.height, PREVIEW_SIZE);
                try {
                    Object.assign(result, await rateImage(image, setup));
                } catch (error) {
                    console.error('Error rating image:', error);
                    result.note = 'This image could not be rated';
                }
            } catch {
                result.unreadable = true;
                result.note = 'This file can\'t be read as an image';
            }
            if (run !== current) return;
            addResult(result);
            update();
        }
        running = false;
        update();
    };

    const checkSetup = () => {
        if (!panel.classList.contains('hidden')) update(describeSetup(getSetup()) !== ratedSetup);
    };

    againButton.addEventListener('click', () => start(files));
    closeButton.addEventListener('click', () => {
        run++;
        if (running) {
            running = false;
            update();
            return;
        }
        files = [];
        clear();
        panel.classList.add('hidden');
    });
    // Matching settings
    document.addEventListener('change', checkSetup);

    return { start, checkSetup, markChosen };
}
