// Opens one photo file and cuts out its caps. Only small copies stay in memory.

import { computeAverageColor, cropSize, detectCircles, drawScaled, extractCapImage } from './scanner.js';
import { createBreather } from './capGrouping.js';
import { describeCap, summarizeCap } from './capMatcher.js';
import { pictureFingerprint } from './photoFingerprint.js';

// iOS Safari refuses canvases over 16.7 megapixels; larger photos are scaled down to fit
const MAX_SOURCE_PIXELS = 16e6;
// Long side of the copies that are shown
const PREVIEW_SIDE = 1400;
const THUMB_SIDE = 360;

async function toJpegUrl(canvas) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) throw new Error('The browser could not make a small copy of the photo');
    return URL.createObjectURL(blob);
}

/** Give the memory back now instead of when the browser gets to it */
function release(canvas) {
    canvas.width = 0;
    canvas.height = 0;
}

/** Draw a file on a canvas, upright as its EXIF data says */
async function drawPhoto(file) {
    const limits = { maxPixels: MAX_SOURCE_PIXELS };
    try {
        // Unlike an image element, this frees the full-size photo at once
        const bitmap = await createImageBitmap(file);
        const canvas = drawScaled(bitmap, bitmap.width, bitmap.height, limits);
        bitmap.close();
        return canvas;
    } catch { /* Some browsers open more formats as an image element */ }
    const img = new Image();
    const url = URL.createObjectURL(file);
    try {
        img.src = url;
        await img.decode();
        return drawScaled(img, img.naturalWidth, img.naturalHeight, limits);
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * Open a photo
 * @param {Blob} file
 * @returns {Promise<Object>} width and height in px; picture: result of pictureFingerprint;
 *   makeCopies(): small copies to show as object URLs {preview, thumb}, see releasePhoto; findCaps(radius): the caps,
 *   radius in photo px or null to estimate it; close(): frees the large image and must be called
 * @throws {Error} When the browser cannot read the file
 */
export async function openPhoto(file) {
    const canvas = await drawPhoto(file);
    const { width, height } = canvas;
    const small = drawScaled(canvas, width, height, { maxSide: PREVIEW_SIDE });
    return {
        width,
        height,
        picture: pictureFingerprint(small.getContext('2d').getImageData(0, 0, small.width, small.height)),
        async makeCopies() {
            const thumb = drawScaled(small, small.width, small.height, { maxSide: THUMB_SIDE });
            const urls = { preview: await toJpegUrl(small), thumb: await toJpegUrl(thumb) };
            release(thumb);
            return urls;
        },
        findCaps: (radius = null) => findCaps(canvas, radius),
        close() {
            release(canvas);
            release(small);
        }
    };
}

/** Free the small copies */
export function releasePhoto({ preview, thumb }) {
    for (const url of [preview, thumb]) if (url) URL.revokeObjectURL(url);
}

/**
 * @returns {Promise<Array<Object>>} Caps for the scan session: circle in photo px, imageData (data URL), color,
 *   summary (see summarizeCap) and quality
 */
async function findCaps(canvas, radius) {
    const breathe = createBreather();
    const caps = [];
    for (const circle of await detectCircles(canvas, radius)) {
        await breathe();
        const image = extractCapImage(canvas, circle, cropSize(circle));
        const description = describeCap(image.getContext('2d').getImageData(0, 0, image.width, image.height));
        caps.push({
            circle,
            imageData: image.toDataURL('image/jpeg', 0.85),
            color: computeAverageColor(image),
            summary: summarizeCap(description),
            quality: circle.confidence
        });
        release(image);
    }
    return caps;
}
