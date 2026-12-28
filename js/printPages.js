// Builds the pages planned by printLayout.js as SVG with mm as units, so that browsers print real sizes

import { rgbToHex } from './colorUtils.js';
import { centreSquare } from './orientation.js';
import { cellCentre, mosaicSize } from './geometry.js';
import {
    tileCaps, alignmentMarks, PAGE_MARGIN, ROW_NUMBERS_WIDTH, COLUMN_NUMBERS_HEIGHT, FOOTER_HEIGHT, LIST_ROW_HEIGHT
} from './printLayout.js';

const SVG = 'http://www.w3.org/2000/svg';

// Cap pictures are stored in the document at this many pixels per mm (about 200 per inch)
const PIXELS_PER_MM = 8;
const MAX_PICTURE_SIZE = 256;

// Part of the color that is left in faint pictures
const FAINT = 0.35;

const RULER_LENGTH = 100;
const LIST_PICTURE_SIZE = 8.5;

// Text height and width of the codes: at most this many cap diameters, or mm
const CODE_HEIGHT = 0.34;
const CODE_WIDTH = 0.5;
const CODE_MAX_HEIGHT = 9;

// Width of a letter compared to the text height
const LETTER_WIDTH = 0.75;

// Building pauses after this many caps so that the page keeps responding
const CAPS_PER_STEP = 500;

/** Arrow at the top edge of a cap with the given diameter, centred on 0, 0 */
function arrowPath(diameter) {
    const at = (x, y) => `${mm(x * diameter)} ${mm(y * diameter)}`;
    return `M${at(0, -0.48)}L${at(0.06, -0.3)}L${at(-0.06, -0.3)}Z`;
}

function mm(value) {
    return Math.round(value * 1000) / 1000;
}

function add(parent, name, attributes = {}, text = null) {
    const element = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) {
        element.setAttribute(key, typeof value === 'number' ? mm(value) : value);
    }
    if (text !== null) element.textContent = text;
    parent.appendChild(element);
    return element;
}

function addPage(root, plan) {
    const page = document.createElement('div');
    page.className = 'print-page';
    root.appendChild(page);
    // A little shorter than the paper: rounding must not cause empty pages. The bottom is empty anyway.
    const height = plan.pageHeight - 1;
    return add(page, 'svg', {
        width: `${plan.pageWidth}mm`, height: `${height}mm`, viewBox: `0 0 ${plan.pageWidth} ${height}`
    });
}

/** Part of a page outside of which nothing is drawn; keeps the page's coordinates */
function addWindow(svg, { left, top, right, bottom }) {
    const width = right - left;
    const height = bottom - top;
    return add(svg, 'svg', { x: left, y: top, width, height, viewBox: `${mm(left)} ${mm(top)} ${mm(width)} ${mm(height)}` });
}

/** Line that shows on pictures of any color */
function addLine(parent, x1, y1, x2, y2, dashes = null) {
    add(parent, 'line', { x1, y1, x2, y2, stroke: '#fff', 'stroke-width': 0.9 });
    add(parent, 'line', {
        x1, y1, x2, y2, stroke: '#000', 'stroke-width': 0.25, ...(dashes && { 'stroke-dasharray': dashes })
    });
}

function loadPicture(source) {
    return new Promise(resolve => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => resolve(null);
        image.src = source;
    });
}

/**
 * Round picture of a cap, small enough for the printed size
 * @returns {Promise<string>} Object URL
 */
async function drawPicture(cap, image, sizeMm, strength) {
    const crop = image && centreSquare(image.naturalWidth, image.naturalHeight);
    const wanted = Math.min(MAX_PICTURE_SIZE, Math.ceil(sizeMm * PIXELS_PER_MM));
    // Small pictures are enlarged a little, for a smooth round edge
    const size = Math.min(wanted, Math.max(128, image ? Math.round(crop.size) : 0));

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = rgbToHex(cap.color);
    ctx.fillRect(0, 0, size, size);
    if (image) ctx.drawImage(image, crop.x, crop.y, crop.size, crop.size, 0, 0, size, size);
    ctx.fillStyle = `rgba(255, 255, 255, ${1 - strength})`;
    ctx.fillRect(0, 0, size, size);

    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    return URL.createObjectURL(blob);
}

/** Pictures of all caps as {id: url} */
async function drawPictures(caps, sizeMm, strength, keep) {
    const urls = new Map();
    for (const cap of caps) {
        const image = cap.imageData ? await loadPicture(cap.imageData) : null;
        const url = await drawPicture(cap, image, sizeMm, strength);
        // Loaded images are kept, so that printing doesn't start before they are there
        keep.push({ url, image: await loadPicture(url) });
        urls.set(cap.id, url);
    }
    return urls;
}

function addPicture(parent, url, x, y, size) {
    add(parent, 'image', { href: url, x: x - size / 2, y: y - size / 2, width: size, height: size });
}

/** Draws one cap of the plan: picture, outline, arrow at its top and code */
function addCap(parent, { cell, code, x, y, size, picture, showCode, showArrow }) {
    const turned = add(parent, 'g', { transform: `translate(${mm(x)} ${mm(y)}) rotate(${mm(cell.angle || 0)})` });
    if (picture) addPicture(turned, picture, 0, 0, size);

    const line = Math.min(0.2, size / 50);
    add(parent, 'circle', { cx: x, cy: y, r: (size - line) / 2, fill: 'none', stroke: '#555', 'stroke-width': line });

    if (showArrow) {
        add(turned, 'path', {
            d: arrowPath(size), fill: '#000', stroke: '#fff', 'stroke-width': size * 0.03, 'paint-order': 'stroke'
        });
    }
    if (showCode) {
        const { height, width } = codeSize(code, size);
        const boxHeight = height * 1.05;
        const boxWidth = width + height * 0.25;
        add(parent, 'rect', {
            x: x - boxWidth / 2, y: y - boxHeight / 2, width: boxWidth, height: boxHeight, rx: height * 0.2, fill: '#fff'
        });
        add(parent, 'text', {
            x, y: y + height * 0.36, 'font-size': height, 'font-weight': 'bold', 'text-anchor': 'middle'
        }, code);
    }
}

function codeSize(code, capSize) {
    const letters = code.length * LETTER_WIDTH;
    const height = Math.min(CODE_HEIGHT * capSize, CODE_WIDTH * capSize / letters, CODE_MAX_HEIGHT);
    return { height, width: height * letters };
}

/** 10 cm ruler with a mark per mm; right is where it ends */
function addRuler(svg, right, y) {
    const left = right - RULER_LENGTH;
    let path = `M${mm(left)} ${mm(y)}h${RULER_LENGTH}`;
    for (let i = 0; i <= RULER_LENGTH; i++) {
        path += `M${mm(left + i)} ${mm(y)}v${i % 10 === 0 ? 3 : i % 5 === 0 ? 2 : 1.2}`;
    }
    add(svg, 'path', { d: path, fill: 'none', stroke: '#000', 'stroke-width': 0.15, class: 'print-ruler' });
    for (let i = 0; i <= 10; i++) {
        // The last label ends with the ruler, to stay inside the margin
        add(svg, 'text', {
            x: left + i * 10, y: y + 5.5, 'font-size': 2.4, 'text-anchor': ['start', 'middle', 'end'][i === 0 ? 0 : i === 10 ? 2 : 1]
        }, i === 10 ? '10 cm' : String(i));
    }
}

function range(name, indexes) {
    if (!indexes) return '';
    const [first, last] = indexes;
    return first === last ? `${name} ${first + 1}` : `${name}s ${first + 1}–${last + 1}`;
}

function addTilePage(root, plan, tile, { grid, codes }, pictures) {
    const svg = addPage(root, plan);
    const life = plan.format === 'life';
    const { capMm } = plan;
    const { originX, originY } = tile;
    const view = addWindow(svg, tile);

    const lineX = [originX + tile.x0, originX + tile.x1];
    const lineY = [originY + tile.y0, originY + tile.y1];
    for (const { row, col, x, y } of tileCaps(plan, tile)) {
        const cell = grid[row][col];
        const code = codes.get(cell.beercapId) || '-';
        // Neighbours outside the lines are only there to line up the pages
        const text = codeSize(code, capMm);
        const showCode = x + text.width / 2 > lineX[0] + 0.01 && x - text.width / 2 < lineX[1] - 0.01 &&
            y + text.height / 2 > lineY[0] + 0.01 && y - text.height / 2 < lineY[1] - 0.01;
        addCap(view, {
            cell, code, x, y, size: capMm, picture: pictures.get(cell.beercapId), showCode,
            showArrow: codes.has(cell.beercapId)
        });
    }

    // Dashed: cut here. Solid: the next page goes on here.
    const dashes = '3 1.5';
    if (tile.across < plan.tilesAcross - 1) addLine(view, lineX[1], tile.top, lineX[1], tile.bottom);
    if (tile.down < plan.tilesDown - 1) addLine(view, tile.left, lineY[1], tile.right, lineY[1]);
    if (tile.across > 0) addLine(view, lineX[0], tile.top, lineX[0], tile.bottom, dashes);
    if (tile.down > 0) addLine(view, tile.left, lineY[0], tile.right, lineY[0], dashes);
    const reach = Math.min(5, capMm / 4);
    for (const { x, y, vertical } of alignmentMarks(plan, tile)) {
        if (vertical) addLine(view, x - reach, y, x + reach, y);
        else addLine(view, x, y - reach, x, y + reach);
    }

    // Column numbers of hex layouts sit between the positions of both kinds of rows
    const numbers = { 'font-size': 3, fill: '#000' };
    const columnShift = plan.layout === 'hex' ? 0.25 : 0;
    if (tile.columns) {
        for (let col = tile.columns[0]; col <= tile.columns[1]; col++) {
            const x = originX + (cellCentre(1, col, plan.layout).x + columnShift) * capMm;
            add(svg, 'text', { ...numbers, x, y: PAGE_MARGIN + COLUMN_NUMBERS_HEIGHT - 1, 'text-anchor': 'middle' }, col + 1);
        }
    }
    if (tile.rows) {
        for (let row = tile.rows[0]; row <= tile.rows[1]; row++) {
            const y = originY + cellCentre(row, 0, plan.layout).y * capMm + 1.1;
            add(svg, 'text', { ...numbers, x: PAGE_MARGIN + ROW_NUMBERS_WIDTH - 0.5, y, 'text-anchor': 'end' }, row + 1);
        }
    }

    const footer = plan.pageHeight - PAGE_MARGIN - FOOTER_HEIGHT + 1.5;
    add(svg, 'text', { x: PAGE_MARGIN, y: footer + 5, 'font-size': 6.5, 'font-weight': 'bold' }, tile.label);
    const index = plan.tiles.indexOf(tile);
    const labels = [
        tile.across > 0 ? `${plan.tiles[index - 1].label} (left)` : '',
        tile.down > 0 ? `${plan.tiles[index - plan.tilesAcross].label} (above)` : ''
    ].filter(Boolean);
    const notes = [
        [range('Column', tile.columns), range('row', tile.rows)].filter(Boolean).join(', '),
        labels.length ? `Cut at the dashed line, tape onto ${labels.join(', ')}` : '',
        life ? 'Print at 100% (actual size). The ruler must be 10 cm.' : 'Compact plan, not life size'
    ].filter(Boolean);
    notes.forEach((note, i) => {
        add(svg, 'text', { x: PAGE_MARGIN + 6 + 4 * tile.label.length, y: footer + 1 + i * 2.7, 'font-size': 2.3 }, note);
    });
    if (life) addRuler(svg, plan.pageWidth - PAGE_MARGIN, footer);
}

function addOverviewPage(root, plan, { grid, codes }, pictures) {
    const svg = addPage(root, plan);
    const life = plan.format === 'life';
    const size = mosaicSize(plan.cols, plan.rows, plan.layout);
    add(svg, 'text', { x: PAGE_MARGIN, y: PAGE_MARGIN + 6, 'font-size': 6.5, 'font-weight': 'bold' }, 'How the pages fit together');
    const notes = [
        life
            ? 'Print at 100% (“actual size”), not “fit to page”. The ruler on each page must be exactly 10 cm long.'
            : 'This plan is scaled down. Keep it next to you while placing the caps.',
        'To join pages: cut each page along its dashed lines (left and top), lay it on the solid lines of its neighbors',
        'so that the short marks meet, and tape it.',
        `${life ? 'Put each cap on its circle.' : ''} The arrow shows where the top of the cap goes, see the cap list.`.trim(),
        `${plan.cols} columns × ${plan.rows} rows = ${plan.cols * plan.rows} caps`
    ];
    notes.forEach((note, i) => {
        add(svg, 'text', { x: PAGE_MARGIN, y: PAGE_MARGIN + 13 + i * 4.5, 'font-size': 3.4 }, note);
    });

    const top = PAGE_MARGIN + 13 + notes.length * 4.5;
    const scale = Math.min((plan.pageWidth - 2 * PAGE_MARGIN) / size.width, (plan.pageHeight - PAGE_MARGIN - 1 - top) / size.height, 20);
    const left = (plan.pageWidth - size.width * scale) / 2;
    grid.forEach((cells, row) => cells.forEach((cell, col) => {
        const centre = cellCentre(row, col, plan.layout);
        const turned = add(svg, 'g', {
            transform: `translate(${mm(left + centre.x * scale)} ${mm(top + centre.y * scale)}) rotate(${mm(cell.angle || 0)})`
        });
        if (codes.has(cell.beercapId)) addPicture(turned, pictures.get(cell.beercapId), 0, 0, scale);
        else add(turned, 'circle', { r: scale * 0.48, fill: 'none', stroke: '#555', 'stroke-width': scale * 0.03 });
    }));

    const perMm = scale / plan.capMm;
    for (const tile of plan.tiles) {
        const [x0, x1] = [tile.x0, tile.x1].map(x => left + x * perMm);
        const [y0, y1] = [tile.y0, tile.y1].map(y => top + y * perMm);
        if (tile.across > 0) addLine(svg, x0, y0, x0, y1);
        if (tile.down > 0) addLine(svg, x0, y0, x1, y0);
        const height = Math.max(2, Math.min(12, (y1 - y0) * 0.5, (x1 - x0) * 0.8 / tile.label.length / 0.7));
        add(svg, 'text', {
            x: (x0 + x1) / 2, y: (y0 + y1) / 2 + height * 0.36, 'font-size': height, 'font-weight': 'bold',
            'text-anchor': 'middle', stroke: '#fff', 'stroke-width': height * 0.25, 'stroke-linejoin': 'round',
            'paint-order': 'stroke'
        }, tile.label);
    }
}

function addListPages(root, plan, caps, pictures) {
    const perPage = plan.listColumns * plan.listRows;
    const columnWidth = (plan.pageWidth - 2 * PAGE_MARGIN) / plan.listColumns;
    const total = caps.reduce((sum, cap) => sum + cap.count, 0);

    for (let page = 0; page < plan.listPages; page++) {
        const svg = addPage(root, plan);
        const title = plan.listPages > 1 ? `Caps you need (${page + 1} of ${plan.listPages})` : 'Caps you need';
        add(svg, 'text', { x: PAGE_MARGIN, y: PAGE_MARGIN + 6, 'font-size': 6.5, 'font-weight': 'bold' }, title);
        add(svg, 'text', { x: PAGE_MARGIN, y: PAGE_MARGIN + 11.5, 'font-size': 3.4 },
            `${total} caps of ${caps.length} ${caps.length === 1 ? 'kind' : 'kinds'}. ` +
            'The arrow marks the top of each cap, here and on the plan.');

        caps.slice(page * perPage, (page + 1) * perPage).forEach((cap, i) => {
            const x = PAGE_MARGIN + Math.floor(i / plan.listRows) * columnWidth;
            const y = PAGE_MARGIN + 16 + (i % plan.listRows) * LIST_ROW_HEIGHT;
            const middle = y + LIST_ROW_HEIGHT / 2;
            const pictureX = x + 10 + LIST_PICTURE_SIZE / 2;
            add(svg, 'text', { x, y: middle + 1.4, 'font-size': 4, 'font-weight': 'bold' }, cap.code);
            addPicture(svg, pictures.get(cap.id), pictureX, middle, LIST_PICTURE_SIZE);
            add(svg, 'path', {
                d: arrowPath(LIST_PICTURE_SIZE), transform: `translate(${mm(pictureX)} ${mm(middle)})`,
                fill: '#000', stroke: '#fff', 'stroke-width': 0.3, 'paint-order': 'stroke'
            });
            add(svg, 'text', { x: x + 20, y: middle + 1.2, 'font-size': 3.4, 'font-weight': 'bold' }, `${cap.count} ×`);

            // Drawn ten times larger and scaled down, because browsers round tiny line heights
            const name = add(svg, 'foreignObject', {
                width: (columnWidth - 33) * 10, height: LIST_ROW_HEIGHT * 10,
                transform: `translate(${mm(x + 31)} ${mm(y)}) scale(0.1)`
            });
            const box = document.createElement('div');
            box.className = 'print-cap-name';
            const text = document.createElement('span');
            text.textContent = cap.name;
            box.appendChild(text);
            name.appendChild(box);
        });
    }
}

/**
 * Caps of a mosaic with the number needed of each, in the order of their codes
 * @param {Array} grid - 2D grid of beercap assignments
 * @param {Map} codes - Beercap ID to code mapping
 * @returns {Array<{id, code, name, color, imageData, count: number}>} Without empty cells
 */
export function neededCaps(grid, codes) {
    const caps = new Map();
    for (const cell of grid.flat()) {
        if (!codes.has(cell.beercapId)) continue;
        const cap = caps.get(cell.beercapId);
        if (cap) {
            cap.count++;
        } else {
            caps.set(cell.beercapId, {
                id: cell.beercapId, code: codes.get(cell.beercapId), name: cell.beercapName, color: cell.beercapColor,
                imageData: cell.beercapImage, count: 1
            });
        }
    }
    return [...codes.keys()].filter(id => caps.has(id)).map(id => caps.get(id));
}

/**
 * Build all pages. Large mosaics take a few seconds; the app keeps responding meanwhile.
 * @param {Object} plan - Result of planPrint
 * @param {{grid: Array, codes: Map}} mosaic - Grid of beercap assignments, and beercap ID to code mapping
 * @param {string} pictures - 'full', 'faint' or 'outline'
 * @param {Function} onProgress - Called with the number of finished pages
 * @returns {Promise<{element: HTMLElement, dispose: Function}>} Element with one child per page
 */
export async function buildPrintPages(plan, mosaic, pictures, onProgress) {
    const element = document.createElement('div');
    element.id = 'print-pages';
    const loaded = [];
    const caps = neededCaps(mosaic.grid, mosaic.codes);
    const small = await drawPictures(caps, LIST_PICTURE_SIZE, 1, loaded);
    const large = pictures === 'outline'
        ? new Map()
        : await drawPictures(caps, plan.capMm, pictures === 'faint' ? FAINT : 1, loaded);

    if (plan.overviewPages) addOverviewPage(element, plan, mosaic, small);
    addListPages(element, plan, caps, small);

    let waiting = 0;
    for (const tile of plan.tiles) {
        addTilePage(element, plan, tile, mosaic, large);
        waiting += plan.cols * plan.rows / plan.tiles.length;
        if (waiting >= CAPS_PER_STEP) {
            waiting = 0;
            onProgress(element.childElementCount);
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }
    return {
        element,
        dispose() {
            element.remove();
            loaded.forEach(({ url }) => URL.revokeObjectURL(url));
        }
    };
}
