// The "important area": a box that the user draws on the target image. Its cells count more in the
// score of the picture, so that the caps that fit worst end up outside of it.

import { cellInImage, mapToImage } from './geometry.js';

// How much more a cell in the box counts. Kept low so that the rest stays recognizable.
export const FOCUS_WEIGHT = 3;

// Boxes smaller than this share of the image's width or height are taken for a stray click
const MIN_SIZE = 0.03;

/**
 * Weight per cell for createPictureScore
 * @param {{left: number, top: number, right: number, bottom: number}} box - Box on the image, as
 *     shares (0 to 1) of its width and height
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout, offset}
 * @param {number} imageWidth - Image width in pixels
 * @param {number} imageHeight - Image height in pixels
 * @returns {Float64Array} FOCUS_WEIGHT for cells with their centre in the box, 1 for the others
 */
export function focusImportance(box, { width: cols, height: rows, layout, offset }, imageWidth, imageHeight) {
    const mapping = mapToImage({ cols, rows, layout }, imageWidth, imageHeight, offset);
    return Float64Array.from({ length: cols * rows }, (_, i) => {
        const centre = cellInImage(mapping, Math.floor(i / cols), i % cols);
        const x = centre.x / imageWidth;
        const y = centre.y / imageHeight;
        return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom ? FOCUS_WEIGHT : 1;
    });
}

/**
 * Connect the button and the box on the image preview. A new image removes the box.
 * @returns {{getBox: Function}} getBox() returns the box as for focusImportance, or null
 */
export function setupFocusArea() {
    const image = document.getElementById('target-image-preview');
    const button = document.getElementById('focus-area-btn');
    const hint = document.getElementById('focus-area-hint');
    const layer = document.getElementById('focus-area-layer');
    const marker = document.getElementById('focus-area-box');
    let box = null;
    let drawing = false; // waiting for or following a drag
    let start = null;

    const clamp = value => Math.min(1, Math.max(0, value));
    const pointOf = event => {
        const rect = layer.getBoundingClientRect();
        return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
    };
    // The image is centred in the upload area, so the layer has to follow its position
    const placeLayer = () => {
        layer.style.left = `${image.offsetLeft}px`;
        layer.style.top = `${image.offsetTop}px`;
        layer.style.width = `${image.offsetWidth}px`;
        layer.style.height = `${image.offsetHeight}px`;
    };
    const update = () => {
        layer.classList.toggle('hidden', !box && !drawing);
        layer.classList.toggle('drawing', drawing);
        marker.classList.toggle('hidden', !box);
        if (box) {
            marker.style.left = `${box.left * 100}%`;
            marker.style.top = `${box.top * 100}%`;
            marker.style.width = `${(box.right - box.left) * 100}%`;
            marker.style.height = `${(box.bottom - box.top) * 100}%`;
        }
        button.textContent = drawing ? 'Cancel' : box ? 'Remove important area' : 'Mark important area';
        hint.textContent = drawing
            ? 'Drag a box over the part of the image that matters most.'
            : box ? 'The caps that fit best go into the marked area first.' : '';
        placeLayer();
    };
    const reset = () => {
        box = null;
        drawing = false;
        start = null;
        update();
    };

    button.addEventListener('click', () => {
        if (box || drawing) return reset();
        drawing = true;
        update();
    });
    layer.addEventListener('pointerdown', event => {
        if (!drawing) return;
        event.preventDefault();
        layer.setPointerCapture(event.pointerId);
        start = pointOf(event);
    });
    layer.addEventListener('pointermove', event => {
        if (!start) return;
        const end = pointOf(event);
        box = {
            left: Math.min(start.x, end.x),
            top: Math.min(start.y, end.y),
            right: Math.max(start.x, end.x),
            bottom: Math.max(start.y, end.y)
        };
        update();
    });
    const finish = () => {
        if (!start) return;
        start = null;
        if (box && box.right - box.left >= MIN_SIZE && box.bottom - box.top >= MIN_SIZE) drawing = false;
        else box = null;
        update();
    };
    layer.addEventListener('pointerup', finish);
    layer.addEventListener('pointercancel', finish);
    image.addEventListener('load', () => {
        button.disabled = false;
        reset();
    });
    new ResizeObserver(placeLayer).observe(image);

    return { getBox: () => drawing ? null : box };
}
