// Loads what rotationSolver.js needs to turn caps so that they fit the picture.
// Also holds the "Rotate caps" setting.

import { centreSquare } from './orientation.js';

const STORAGE_ROTATE_KEY = 'beercap_rotate_caps';

// Pixels per side of the cap images that are compared
const CAP_SIZE = 64;

function loadImage(source) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to load cap image'));
        img.src = source;
    });
}

/**
 * Pixels of every cap image, cropped to a centred square
 * @param {Array} beercaps - Array of beercap objects with imageData and color
 * @returns {Promise<Array<ImageData>>} Square images; plain ones for caps without a usable image
 */
export async function loadCapPixels(beercaps) {
    const canvas = document.createElement('canvas');
    canvas.width = CAP_SIZE;
    canvas.height = CAP_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';

    const images = await Promise.all(beercaps.map(b => b.imageData ? loadImage(b.imageData).catch(() => null) : null));
    return images.map((img, i) => {
        // The cap's color shows through transparent parts
        const { r, g, b } = beercaps[i].color;
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fillRect(0, 0, CAP_SIZE, CAP_SIZE);
        if (img) {
            const { x, y, size } = centreSquare(img.naturalWidth, img.naturalHeight);
            ctx.drawImage(img, x, y, size, size, 0, 0, CAP_SIZE, CAP_SIZE);
        }
        const { data, width, height } = ctx.getImageData(0, 0, CAP_SIZE, CAP_SIZE);
        return { data, width, height };
    });
}

/**
 * Input for placing and turning caps together in the worker
 * @param {ImageData} imageData - Target image
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout, offset}
 * @param {Array} beercaps - Array of beercap objects
 * @param {string} kind - What the costs are, see rotationTable
 * @returns {Promise<Object>} Input of rotationTable (structured-cloneable)
 */
export async function prepareRotation(imageData, gridDimensions, beercaps, kind) {
    return {
        target: { data: imageData.data, width: imageData.width, height: imageData.height },
        gridDimensions,
        capImages: await loadCapPixels(beercaps),
        kind
    };
}

/**
 * Connect the "Rotate caps" checkbox to the saved setting (on by default)
 */
export function setupRotationSetting() {
    const checkbox = document.getElementById('rotate-caps');
    checkbox.checked = localStorage.getItem(STORAGE_ROTATE_KEY) !== 'false';
    checkbox.addEventListener('change', () => {
        localStorage.setItem(STORAGE_ROTATE_KEY, String(checkbox.checked));
    });
}

/**
 * Whether caps should be rotated to fit the picture
 * @returns {boolean} Current setting
 */
export function isRotationEnabled() {
    return document.getElementById('rotate-caps').checked;
}
