// Lets areas of similar lightness but different color be told apart by lightness.
//
// Most cap collections can't show a red shape on an equally light green background in color, but
// they can show it as light on dark. So the lightness of each cell is shifted along one direction
// in the color plane (e.g. everything red gets a bit lighter, everything green a bit darker). The
// shift is the same smooth function of color everywhere, so it adds no edges where the image has
// none, and it is limited to where it doesn't swap light and dark.
// All colors are OKLab.

import { cellNeighbours } from './geometry.js';

const ANGLES = 24;
// Lightness shift per unit of color (a, b)
const STRENGTHS = [0.4, 0.7, 1];
// Lightness differences from here on must keep their direction
const CLEAR_LIGHTNESS = 0.06;
// Color differences below this don't need to be visible
const CLEAR_COLOR = 0.04;
// Contrast that is enough to tell two cells apart
const ENOUGH_CONTRAST = 0.12;
// A shift has to restore at least this share of the contrast in the image. Photos usually have
// enough lightness contrast, so their tones stay as they are.
const WORTHWHILE = 0.08;
// Largest allowed share of clear light/dark differences that get reversed
const MAX_REVERSED = 0.01;

/**
 * Pairs of cells whose difference should be visible: touching cells, and cells a few steps apart so
 * that soft edges count too
 */
function listPairs(cols, rows, layout) {
    const pairs = [];
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
            const i = row * cols + col;
            for (const { row: r, col: c } of cellNeighbours(row, col, cols, rows, layout)) {
                if (r * cols + c > i) pairs.push([i, r * cols + c]);
            }
            for (const step of [3, 6]) {
                if (col + step < cols) pairs.push([i, i + step]);
                if (row + step < rows) pairs.push([i, i + step * cols]);
            }
        }
    }
    return pairs;
}

/**
 * Find lightness shifts that make color areas visible in light and dark
 * @param {Array} cellLab - Colors {L, a, b} per cell, row by row
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout}
 * @returns {Array<Float64Array>} Possible lightness values per cell, best first. Only the original
 *     lightness if that already shows the image well. Otherwise the best shift and the best one in
 *     roughly the opposite direction, if that is about as good.
 */
export function findColorTones(cellLab, { width, height, layout }) {
    const original = Float64Array.from(cellLab, lab => lab.L);
    const pairs = [];
    for (const [i, k] of listPairs(width, height, layout)) {
        const p = cellLab[i];
        const q = cellLab[k];
        const L = p.L - q.L;
        const a = p.a - q.a;
        const b = p.b - q.b;
        const color = Math.hypot(a, b);
        if (color < CLEAR_COLOR && Math.abs(L) < CLEAR_LIGHTNESS) continue;
        pairs.push({ L, a, b, wanted: Math.min(ENOUGH_CONTRAST, Math.hypot(L, color)) });
    }

    // Missing contrast, or null if light and dark would be swapped
    const missingContrast = (da, db) => {
        let missing = 0;
        let clear = 0;
        let reversed = 0;
        for (const { L, a, b, wanted } of pairs) {
            const contrast = L + da * a + db * b;
            const isClear = Math.abs(L) >= CLEAR_LIGHTNESS;
            if (isClear) {
                clear++;
                if (contrast * L < 0) reversed++;
            }
            missing += Math.max(0, wanted - (isClear ? contrast * Math.sign(L) : Math.abs(contrast))) ** 2;
        }
        return reversed > MAX_REVERSED * clear ? null : missing;
    };

    const originalMissing = missingContrast(0, 0);
    const worthwhile = WORTHWHILE * pairs.reduce((sum, { wanted }) => sum + wanted ** 2, 0);
    const options = [];
    for (const strength of STRENGTHS) {
        for (let n = 0; n < ANGLES; n++) {
            const angle = 2 * Math.PI * n / ANGLES;
            const da = strength * Math.cos(angle);
            const db = strength * Math.sin(angle);
            const missing = missingContrast(da, db);
            if (missing !== null && originalMissing - missing > worthwhile) options.push({ da, db, missing });
        }
    }
    if (options.length === 0) return [original];

    options.sort((p, q) => p.missing - q.missing);
    const best = options[0];
    const opposite = options.find(({ da, db, missing }) =>
        da * best.da + db * best.db < 0 && missing < best.missing + 0.1 * originalMissing);
    return [best, opposite].filter(Boolean).map(({ da, db }) =>
        Float64Array.from(cellLab, ({ L, a, b }) => L + da * a + db * b));
}
