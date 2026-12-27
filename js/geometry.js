// Mosaic geometry: where every cap sits and which part of the image it covers.
// Mosaic positions and sizes are in units of one cap diameter, measured from the mosaic's top left.
//
// Hex layout: all rows have the same number of caps. Even rows (0, 2, 4...) are shifted right
// by half a cap, and rows are packed closer together vertically.

// Distance between hex rows (cos 30°)
export const HEX_ROW_PITCH = Math.sqrt(3) / 2;

const HEX_ROW_OFFSET = 0.5;

// How much a mismatch with the image's aspect ratio counts compared to leaving caps unused
// (1% mismatch weighs as much as 3% unused caps)
const ASPECT_WEIGHT = 3;

// Absorbs floating point noise when checking whether caps fit in a given size
const EPSILON = 1e-9;

/**
 * Centre of a cell
 * @param {number} row - Row index
 * @param {number} col - Column index
 * @param {string} layout - 'square' or 'hex'
 * @returns {{x: number, y: number}} Centre in cap diameters
 */
export function cellCentre(row, col, layout) {
    if (layout === 'hex') {
        const offset = row % 2 === 0 ? HEX_ROW_OFFSET : 0;
        return { x: col + offset + 0.5, y: row * HEX_ROW_PITCH + 0.5 };
    }
    return { x: col + 0.5, y: row + 0.5 };
}

/**
 * Overall size of a mosaic, including the hex row offset
 * @param {number} cols - Caps per row
 * @param {number} rows - Number of rows
 * @param {string} layout - 'square' or 'hex'
 * @returns {{width: number, height: number}} Size in cap diameters
 */
export function mosaicSize(cols, rows, layout) {
    if (layout === 'hex') {
        return { width: cols + HEX_ROW_OFFSET, height: 1 + (rows - 1) * HEX_ROW_PITCH };
    }
    return { width: cols, height: rows };
}

/**
 * Cells whose caps touch the given cell's cap (up to 6 in hex, 4 in square)
 * @param {number} row - Row index
 * @param {number} col - Column index
 * @param {number} cols - Caps per row
 * @param {number} rows - Number of rows
 * @param {string} layout - 'square' or 'hex'
 * @returns {Array<{row: number, col: number}>} Neighbouring cells inside the grid
 */
export function cellNeighbours(row, col, cols, rows, layout) {
    const neighbours = [[row, col - 1], [row, col + 1]];
    if (layout === 'hex') {
        const left = row % 2 === 0 ? col : col - 1;
        neighbours.push([row - 1, left], [row - 1, left + 1], [row + 1, left], [row + 1, left + 1]);
    } else {
        neighbours.push([row - 1, col], [row + 1, col]);
    }
    return neighbours
        .filter(([r, c]) => r >= 0 && r < rows && c >= 0 && c < cols)
        .map(([r, c]) => ({ row: r, col: c }));
}

/**
 * Choose the grid that best matches an aspect ratio while filling the given limits.
 * Limits can be combined; at least one is required and none is ever exceeded
 * (except that the grid always has at least one cell).
 * @param {number} aspectRatio - Wanted width / height
 * @param {string} layout - 'square' or 'hex'
 * @param {Object} limits - Upper limits
 * @param {number} [limits.maxCaps] - Number of caps
 * @param {number} [limits.maxWidth] - Mosaic width in cap diameters
 * @param {number} [limits.maxHeight] - Mosaic height in cap diameters
 * @returns {{cols: number, rows: number}} Best grid
 */
export function chooseGrid(aspectRatio, layout, { maxCaps = Infinity, maxWidth = Infinity, maxHeight = Infinity }) {
    const pitch = layout === 'hex' ? HEX_ROW_PITCH : 1;
    const rowOffset = layout === 'hex' ? HEX_ROW_OFFSET : 0;

    // Largest size with exactly the wanted aspect ratio inside the width and height limits
    const idealHeight = Math.min(maxHeight, maxWidth / aspectRatio);
    const idealCaps = Math.min(maxCaps, idealHeight * idealHeight * aspectRatio / pitch);
    if (!Number.isFinite(idealCaps)) {
        throw new Error('chooseGrid needs a positive aspect ratio and at least one limit');
    }

    const maxCols = Math.floor(maxWidth - rowOffset + EPSILON);
    const maxRows = Math.max(1, Math.min(
        Math.floor(maxCaps),
        Math.floor((maxHeight - 1) / pitch + EPSILON) + 1,
        Math.ceil(idealHeight / pitch) + 1
    ));

    let best = null;
    for (let rows = 1; rows <= maxRows; rows++) {
        const { height } = mosaicSize(1, rows, layout);
        const idealCols = Math.floor(aspectRatio * height - rowOffset);
        const limit = Math.min(maxCols, Math.floor(maxCaps / rows));

        for (const wanted of [idealCols, idealCols + 1]) {
            const cols = Math.max(1, Math.min(wanted, limit));
            const { width } = mosaicSize(cols, rows, layout);
            const mismatch = Math.abs(Math.log(width / height / aspectRatio));
            const unused = Math.max(0, 1 - cols * rows / idealCaps);
            const penalty = ASPECT_WEIGHT * mismatch + unused;
            if (!best || penalty < best.penalty) {
                best = { cols, rows, penalty };
            }
        }
    }
    return { cols: best.cols, rows: best.rows };
}

/**
 * Map a mosaic onto an image. The scale is the same in both directions; the mosaic is as large
 * as fits and centred, so a small strip of the image may be left over on two sides.
 * @param {Object} grid - Grid {cols, rows, layout}
 * @param {number} imageWidth - Image width in pixels
 * @param {number} imageHeight - Image height in pixels
 * @param {{x: number, y: number}} offset - Shift of the grid over the image, in cap diameters
 * @returns {{scale: number, originX: number, originY: number, layout: string}} Pixels per cap
 *     diameter, and the image position of the mosaic's top left
 */
export function mapToImage({ cols, rows, layout }, imageWidth, imageHeight, offset = { x: 0, y: 0 }) {
    const { width, height } = mosaicSize(cols, rows, layout);
    const scale = Math.min(imageWidth / width, imageHeight / height);
    return {
        scale,
        originX: (imageWidth - width * scale) / 2 + offset.x * scale,
        originY: (imageHeight - height * scale) / 2 + offset.y * scale,
        layout
    };
}

/**
 * The round image area covered by a cell's cap
 * @param {Object} mapping - Result of mapToImage
 * @param {number} row - Row index
 * @param {number} col - Column index
 * @returns {{x: number, y: number, radius: number}} Centre and radius in image pixels
 */
export function cellInImage(mapping, row, col) {
    const centre = cellCentre(row, col, mapping.layout);
    return {
        x: mapping.originX + centre.x * mapping.scale,
        y: mapping.originY + centre.y * mapping.scale,
        radius: mapping.scale / 2
    };
}
