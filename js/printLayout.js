// Splits a mosaic into printable pages. Pure calculations, all lengths in mm.
//
// The mosaic is cut by straight lines into tiles, one per page, each with whole columns and rows
// (hex rows are shifted by half a cap, so no straight vertical line runs between all caps).
// - Square layout: the lines run between the caps.
// - Hex layout: vertical lines run a quarter of a cap from the centres to either side, and
//   horizontal ones halfway between two rows. A line cuts the edge of some caps but never a
//   centre, where the code is.
// Every page is a window onto the same picture: it shows all that lies in its tile, plus a strip
// around it that shows the neighbouring page's content and is cut off or covered when taping.

import { cellCentre, mosaicSize } from './geometry.js';

export const PAPERS = {
    a4: { name: 'A4', width: 210, height: 297 },
    letter: { name: 'US Letter', width: 215.9, height: 279.4 }
};

// Kept empty around every page; home printers can't print the outer 3 to 6 mm
export const PAGE_MARGIN = 8;

// Room for the row numbers (left) and column numbers (top)
export const ROW_NUMBERS_WIDTH = 5;
export const COLUMN_NUMBERS_HEIGHT = 4.5;

// Page label and ruler at the bottom
export const FOOTER_HEIGHT = 8;

// Life size: a little picture beyond the line to cut along, and the strip the next page is taped onto
const CUT_BLEED = 1;
const TAPE_STRIP = 6;

// Cap sizes of the compact plan: codes stay readable, small mosaics don't fill a page for nothing
const COMPACT_MIN_CAP = 8;
const COMPACT_MAX_CAP = 20;
const COMPACT_STEP = 0.25;

// Cap list
const LIST_HEADER_HEIGHT = 16;
export const LIST_ROW_HEIGHT = 10;
const LIST_COLUMN_WIDTH = 60;

// More than this overwhelms browsers, and nobody wants to tape it
export const MAX_PAGES = 500;

// Absorbs floating point noise
const EPSILON = 1e-6;

/**
 * Split one direction of the mosaic into page-sized pieces
 * @param {number} size - Length of the mosaic
 * @param {number} count - Number of columns or rows
 * @param {Function} cutAfter - (i) => position of the line between column or row i - 1 and i
 * @param {number} capacity - Longest piece
 * @param {number} strip - Extra room on the last page, which needs no strip for taping
 * @returns {Array<{start: number, end: number}>} Pieces without gaps or overlap
 */
function splitAxis(size, count, cutAfter, capacity, strip) {
    const pitch = cutAfter(2) - cutAfter(1);
    const pieces = [];
    let start = 0;
    while (size - start > capacity + strip + EPSILON) {
        const fitting = Math.floor((start + capacity - cutAfter(0) + EPSILON) / pitch);
        const line = Math.min(fitting, count - 1);
        // Caps larger than a page are cut wherever the page ends
        const end = line >= 1 && cutAfter(line) > start + EPSILON ? cutAfter(line) : start + capacity;
        pieces.push({ start, end });
        start = end;
    }
    pieces.push({ start, end: size });
    return pieces;
}

/** Letters for page columns: A, B, ... Z, AA, ... */
function columnLetters(index) {
    let letters = '';
    for (let n = index; n >= 0; n = Math.floor(n / 26) - 1) {
        letters = String.fromCharCode(65 + n % 26) + letters;
    }
    return letters;
}

/** Pages of the mosaic itself for one page orientation */
function layOut({ cols, rows, layout }, capMm, compact, pageWidth, pageHeight) {
    // In the compact plan the strip is wide enough to show every cap of the page whole
    const before = compact ? capMm / 4 + 0.5 : CUT_BLEED;
    const after = compact ? before : TAPE_STRIP;
    const originX = PAGE_MARGIN + ROW_NUMBERS_WIDTH + before;
    const originY = PAGE_MARGIN + COLUMN_NUMBERS_HEIGHT + before;
    const capacityX = pageWidth - PAGE_MARGIN - originX - after;
    const capacityY = pageHeight - PAGE_MARGIN - FOOTER_HEIGHT - originY - after;

    const size = mosaicSize(cols, rows, layout);
    const rowPitch = cellCentre(1, 0, layout).y - cellCentre(0, 0, layout).y;
    const cutColumn = layout === 'hex' ? i => (i + 0.25) * capMm : i => i * capMm;
    const cutRow = i => (0.5 + (i - 0.5) * rowPitch) * capMm;
    return {
        capMm, before, after, originX, originY, pageWidth, pageHeight,
        across: splitAxis(size.width * capMm, cols, cutColumn, capacityX, after),
        down: splitAxis(size.height * capMm, rows, cutRow, capacityY, after)
    };
}

/** Largest cap size that needs no more pages than the smallest one */
function layOutCompact(mosaic, realCapMm, pageWidth, pageHeight) {
    const at = capMm => layOut(mosaic, capMm, true, pageWidth, pageHeight);
    const pages = result => result.across.length * result.down.length;

    let best = at(Math.min(COMPACT_MIN_CAP, realCapMm));
    const fewest = pages(best);
    const largest = Math.min(COMPACT_MAX_CAP, realCapMm);
    for (let capMm = COMPACT_MIN_CAP + COMPACT_STEP; capMm <= largest; capMm += COMPACT_STEP) {
        const larger = at(capMm);
        if (pages(larger) <= fewest) best = larger;
    }
    return best;
}

/**
 * Plan all pages, in the orientation that needs fewer of them
 * @param {Object} options
 * @param {number} options.cols - Caps per row
 * @param {number} options.rows - Number of rows
 * @param {string} options.layout - 'square' or 'hex'
 * @param {number} options.capDiameterMm - Real cap diameter
 * @param {number} options.capTypes - Entries in the cap list
 * @param {string} options.format - 'life' (real size, to put caps on) or 'compact' (scaled down)
 * @param {string} options.paper - Key of PAPERS
 * @returns {Object} Plan: format, layout, cols, rows, capMm (diameter as printed), pageWidth,
 *     pageHeight, landscape, tilesAcross, tilesDown, overviewPages, listPages, listColumns, listRows,
 *     totalPages, tooManyPages and tiles (empty if there are too many). A tile is
 *     {label, across, down, x0, y0, x1, y1} with its area in the mosaic, measured from the
 *     mosaic's top left; {originX, originY}, where that top left lies on the page;
 *     {left, top, right, bottom}, the part of the page with picture on it; and
 *     {columns, rows}, the [first, last] index of the caps whose centres it holds, or null
 */
export function planPrint({ cols, rows, layout, capDiameterMm, capTypes, format, paper }) {
    const mosaic = { cols, rows, layout };
    const { width, height } = PAPERS[paper];

    const candidates = [[width, height], [height, width]].map(([pageWidth, pageHeight]) => {
        const pages = format === 'compact'
            ? layOutCompact(mosaic, capDiameterMm, pageWidth, pageHeight)
            : layOut(mosaic, capDiameterMm, false, pageWidth, pageHeight);
        const tileCount = pages.across.length * pages.down.length;
        const listColumns = Math.floor((pageWidth - 2 * PAGE_MARGIN) / LIST_COLUMN_WIDTH);
        const listRows = Math.floor((pageHeight - 2 * PAGE_MARGIN - LIST_HEADER_HEIGHT) / LIST_ROW_HEIGHT);
        const listPages = Math.ceil(capTypes / (listColumns * listRows));
        const overviewPages = tileCount > 1 ? 1 : 0;
        return { ...pages, listColumns, listRows, listPages, overviewPages,
            totalPages: tileCount + listPages + overviewPages };
    });
    const [portrait, landscape] = candidates;
    const isLandscape = landscape.totalPages < portrait.totalPages ||
        (landscape.totalPages === portrait.totalPages && landscape.capMm > portrait.capMm);
    const { across, down, before, after, originX, originY, ...best } = isLandscape ? landscape : portrait;

    const plan = {
        ...best, format, layout, cols, rows,
        landscape: isLandscape,
        tilesAcross: across.length,
        tilesDown: down.length,
        tooManyPages: best.totalPages > MAX_PAGES,
        tiles: []
    };
    if (plan.tooManyPages) return plan;

    const centres = (count, position, piece) => {
        const inside = Array.from({ length: count }, (_, i) => i)
            .filter(i => position(i) >= piece.start && position(i) < piece.end);
        return inside.length ? [inside[0], inside.at(-1)] : null;
    };
    // The lines keep columns whole, so any row will do
    const columnRanges = across.map(piece => centres(cols, i => cellCentre(1, i, layout).x * plan.capMm, piece));
    const rowRanges = down.map(piece => centres(rows, i => cellCentre(i, 0, layout).y * plan.capMm, piece));

    down.forEach((vertical, j) => across.forEach((horizontal, i) => {
        const x = originX - horizontal.start;
        const y = originY - vertical.start;
        plan.tiles.push({
            label: `${columnLetters(i)}${j + 1}`,
            across: i,
            down: j,
            x0: horizontal.start,
            x1: horizontal.end,
            y0: vertical.start,
            y1: vertical.end,
            originX: x,
            originY: y,
            left: originX - (i > 0 ? before : 0),
            top: originY - (j > 0 ? before : 0),
            right: x + horizontal.end + (i < across.length - 1 ? after : 0),
            bottom: y + vertical.end + (j < down.length - 1 ? after : 0),
            columns: columnRanges[i],
            rows: rowRanges[j]
        });
    }));
    return plan;
}

/**
 * All caps of which a page shows at least a part
 * @param {Object} plan - Result of planPrint
 * @param {Object} tile - One of plan.tiles
 * @returns {Array<{row: number, col: number, x: number, y: number, own: boolean}>} Centre on the page.
 *     own is true on exactly one page per cap: the one that holds its centre
 */
export function tileCaps(plan, tile) {
    const { capMm, layout, cols, rows } = plan;
    const radius = capMm / 2;
    const rowPitch = cellCentre(1, 0, layout).y - cellCentre(0, 0, layout).y;
    const clamp = (value, count) => Math.max(0, Math.min(count - 1, value));
    const firstRow = clamp(Math.floor((tile.top - tile.originY) / capMm / rowPitch) - 1, rows);
    const lastRow = clamp(Math.ceil((tile.bottom - tile.originY) / capMm / rowPitch), rows);
    const firstCol = clamp(Math.floor((tile.left - tile.originX) / capMm) - 1, cols);
    const lastCol = clamp(Math.ceil((tile.right - tile.originX) / capMm), cols);

    const caps = [];
    for (let row = firstRow; row <= lastRow; row++) {
        for (let col = firstCol; col <= lastCol; col++) {
            const centre = cellCentre(row, col, layout);
            const inMosaicX = centre.x * capMm;
            const inMosaicY = centre.y * capMm;
            const x = tile.originX + inMosaicX;
            const y = tile.originY + inMosaicY;
            const gapX = Math.max(tile.left - x, 0, x - tile.right);
            const gapY = Math.max(tile.top - y, 0, y - tile.bottom);
            if (Math.hypot(gapX, gapY) >= radius - EPSILON) continue;
            caps.push({
                row, col, x, y,
                own: inMosaicX >= tile.x0 && inMosaicX < tile.x1 && inMosaicY >= tile.y0 && inMosaicY < tile.y1
            });
        }
    }
    return caps;
}

/**
 * Marks across the lines to tape along. Both pages at a line get the same marks, which meet
 * when the pages lie correctly.
 * @param {Object} plan - Result of planPrint
 * @param {Object} tile - One of plan.tiles
 * @returns {Array<{x: number, y: number, vertical: boolean}>} Positions on the page; vertical: on a
 *     line to the left or right of the tile
 */
export function alignmentMarks(plan, tile) {
    const marks = [];
    for (const part of [0.2, 0.8]) {
        const x = tile.originX + tile.x0 + part * (tile.x1 - tile.x0);
        const y = tile.originY + tile.y0 + part * (tile.y1 - tile.y0);
        if (tile.across > 0) marks.push({ x: tile.originX + tile.x0, y, vertical: true });
        if (tile.across < plan.tilesAcross - 1) marks.push({ x: tile.originX + tile.x1, y, vertical: true });
        if (tile.down > 0) marks.push({ x, y: tile.originY + tile.y0, vertical: false });
        if (tile.down < plan.tilesDown - 1) marks.push({ x, y: tile.originY + tile.y1, vertical: false });
    }
    return marks;
}

/**
 * Text about the number of pages
 * @param {Object} plan - Result of planPrint
 * @param {string} paper - Key of PAPERS
 * @returns {string} For example '14 pages (A4 portrait): 12 for the template (3 × 4), 1 overview, 1 cap list'
 */
export function describePages(plan, paper) {
    const { totalPages, tilesAcross, tilesDown, overviewPages, listPages, landscape, format } = plan;
    const count = totalPages.toLocaleString('en-US');
    if (plan.tooManyPages) {
        const advice = format === 'life' ? 'Try the compact plan.' : 'Try a smaller mosaic.';
        return `This would take ${count} pages; at most ${MAX_PAGES} can be printed. ${advice}`;
    }
    const tiles = tilesAcross * tilesDown;
    const parts = [
        `${tiles} for the ${format === 'life' ? 'template' : 'plan'}${tiles > 1 ? ` (${tilesAcross} × ${tilesDown})` : ''}`,
        overviewPages ? '1 overview' : '',
        listPages ? `${listPages} cap list` : ''
    ].filter(Boolean).join(', ');
    return `${count} ${totalPages === 1 ? 'page' : 'pages'} ` +
        `(${PAPERS[paper].name} ${landscape ? 'landscape' : 'portrait'}): ${parts}`;
}
