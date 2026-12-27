// Reads the target colors for a mosaic from an image

import { mapToImage, cellInImage } from './geometry.js';

/**
 * Get average color of a disc in an image. Parts outside the image are ignored.
 * @param {ImageData} imageData - Canvas ImageData object
 * @param {number} centreX - Disc centre X in pixels (pixel 0 spans 0 to 1)
 * @param {number} centreY - Disc centre Y in pixels
 * @param {number} radius - Disc radius in pixels
 * @returns {Object} Average color {r, g, b}
 */
export function getDiscAverageColor(imageData, centreX, centreY, radius) {
    const { data, width, height } = imageData;
    let r = 0, g = 0, b = 0;
    let count = 0;

    const startY = Math.max(0, Math.floor(centreY - radius));
    const endY = Math.min(height, Math.ceil(centreY + radius));

    for (let y = startY; y < endY; y++) {
        const dy = y + 0.5 - centreY;
        if (Math.abs(dy) > radius) continue;

        // Pixels of this row whose centre lies in the disc
        const halfWidth = Math.sqrt(radius * radius - dy * dy);
        const startX = Math.max(0, Math.ceil(centreX - halfWidth - 0.5));
        const endX = Math.min(width - 1, Math.floor(centreX + halfWidth - 0.5));

        for (let x = startX; x <= endX; x++) {
            const i = (y * width + x) * 4;
            r += data[i];
            g += data[i + 1];
            b += data[i + 2];
            count++;
        }
    }

    if (count === 0) {
        // Disc smaller than a pixel or outside the image: use the nearest pixel
        const x = Math.max(0, Math.min(width - 1, Math.floor(centreX)));
        const y = Math.max(0, Math.min(height - 1, Math.floor(centreY)));
        const i = (y * width + x) * 4;
        return { r: data[i], g: data[i + 1], b: data[i + 2] };
    }

    return {
        r: Math.round(r / count),
        g: Math.round(g / count),
        b: Math.round(b / count)
    };
}

/**
 * Get the target color of every cell, averaged over the round area its cap covers
 * @param {ImageData} imageData - Canvas ImageData object
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout}, with an optional
 *     offset {x, y} in cap diameters that shifts the grid over the image
 * @returns {Array<{row: number, col: number, color: Object}>} Cells row by row
 */
export function sampleCellColors(imageData, { width: cols, height: rows, layout, offset }) {
    const mapping = mapToImage({ cols, rows, layout }, imageData.width, imageData.height, offset);
    const cells = [];
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
            const { x, y, radius } = cellInImage(mapping, row, col);
            cells.push({ row, col, color: getDiscAverageColor(imageData, x, y, radius) });
        }
    }
    return cells;
}
