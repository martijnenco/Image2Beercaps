// The "important area": a box that the user draws on the target image. Its cells count more in the
// score of the picture, so that the caps that fit worst end up outside of it.

import { cellInImage, mapToImage } from './geometry.js';

// How much more a cell counts at most. In the middle of a box about 3 is left of it, as the weight
// falls off from there. Kept low so that the rest stays recognizable.
export const FOCUS_WEIGHT = 4;

// How far the weight falls off across the sides of the box, as a share of its width or height.
// There are only so many good caps, and even a slightly higher weight wins them. So wherever the
// weights change quickly there is a visible line, also if that is not at the side itself.
const SOFTNESS = 0.25;

// Boxes smaller than this share of the image's width or height are taken for a stray click
const MIN_SIZE = 0.03;

/**
 * Smooth step along one axis: near 1 between two sides, 0.5 on them, falling to 0 outside.
 * A side on the border of the image (0 or 1) has no outside, so there is no step there.
 */
function softRange(value, from, to, softness) {
    const rise = from > 0 ? 1 / (1 + Math.exp((from - value) / softness)) : 1;
    const fall = to < 1 ? 1 / (1 + Math.exp((value - to) / softness)) : 1;
    return rise * fall;
}

/**
 * Weight per cell for createPictureScore
 * @param {{left: number, top: number, right: number, bottom: number}} box - Box on the image, as
 *     shares (0 to 1) of its width and height
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout, offset}
 * @param {number} imageWidth - Image width in pixels
 * @param {number} imageHeight - Image height in pixels
 * @returns {Float64Array} Highest in the middle of the box, falling smoothly to 1 far outside
 */
export function focusImportance(box, { width: cols, height: rows, layout, offset }, imageWidth, imageHeight) {
    const mapping = mapToImage({ cols, rows, layout }, imageWidth, imageHeight, offset);
    // At least one cap, so that a very thin box is soft too
    const softX = Math.max(SOFTNESS * (box.right - box.left), mapping.scale / imageWidth);
    const softY = Math.max(SOFTNESS * (box.bottom - box.top), mapping.scale / imageHeight);
    return Float64Array.from({ length: cols * rows }, (_, i) => {
        const centre = cellInImage(mapping, Math.floor(i / cols), i % cols);
        const inside = softRange(centre.x / imageWidth, box.left, box.right, softX) *
            softRange(centre.y / imageHeight, box.top, box.bottom, softY);
        return 1 + (FOCUS_WEIGHT - 1) * inside;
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
    // The image can also move without changing its size, when the area around it gets wider
    const observer = new ResizeObserver(placeLayer);
    observer.observe(image);
    observer.observe(image.parentElement);

    return { getBox: () => drawing ? null : box };
}
