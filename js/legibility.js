// "Readable picture" matching: get light and dark right first, color second.
//
// The image's tones are first mapped to the tones the caps can show. Otherwise every cell that is
// darker than the darkest caps (or in a gap between them) would ask for the same few cap types.
// All lightness values are OKLab L (0 = black, 1 = white).

import { findColorTones } from './colorTones.js';
import { rgbToOklab } from './oklab.js';
import { solveByType } from './typeSolver.js';

export const LEGIBILITY_DEFAULTS = {
    // Weight of squared color (a, b) differences; squared lightness differences count 1
    colorWeight: 0.1,
    // Share of cells / caps that make up the dark and the light end, so single outliers don't count
    tailShare: 0.05,
    // How much the contrast of the image may be increased at most...
    maxGain: 3,
    // ...for images with at least this lightness range. Below it the limit falls to 1 (no increase),
    // so that noise in an almost uniform image isn't blown up.
    fullGainRange: 0.15,
    // Make areas of similar lightness but different color lighter or darker, see colorTones.js
    colorTones: true
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function mean(values, start, end) {
    let sum = 0;
    for (let i = start; i < end; i++) sum += values[i];
    return sum / (end - start);
}

const getCapacities = beercaps => beercaps.map(b => Math.max(0, Math.ceil(Number(b.quantity) || 0)));

/**
 * Tone mapping from lightness in the image to lightness the available caps can show.
 * It is linear between the ends and never reverses the order of two tones.
 *
 * The dark and light ends of the image go to the dark and light ends of the caps. Each end is the
 * average of the darkest / lightest few percent of cells and of as many caps, so a type only counts
 * as far as its quantity can cover those cells.
 *
 * No extra correction is needed when (almost) all caps must be used: with squared lightness
 * differences the solver then gives the r-th darkest cell the r-th darkest cap (color aside).
 *
 * @param {ArrayLike<number>} cellLightness - Lightness per cell
 * @param {ArrayLike<number>} capLightness - Lightness per cap type
 * @param {ArrayLike<number>} capacities - Available caps per type
 * @param {Object} [options] - See LEGIBILITY_DEFAULTS
 * @returns {Function} Maps a lightness in the image to the lightness to aim for
 */
export function createToneMap(cellLightness, capLightness, capacities, options = {}) {
    const { tailShare, maxGain, fullGainRange } = { ...LEGIBILITY_DEFAULTS, ...options };
    const cellCount = cellLightness.length;

    const capList = [];
    for (let j = 0; j < capLightness.length; j++) {
        // More caps of one type than cells can never be used
        const count = Math.min(capacities[j], cellCount);
        for (let k = 0; k < count; k++) capList.push(capLightness[j]);
    }
    if (capList.length === 0) return L => L;
    const caps = Float64Array.from(capList).sort();
    const cells = Float64Array.from(cellLightness).sort();

    const tail = Math.min(Math.max(1, Math.ceil(cellCount * tailShare)), caps.length);
    const capLow = mean(caps, 0, tail);
    const capHigh = mean(caps, caps.length - tail, caps.length);
    const imageLow = mean(cells, 0, tail);
    const imageHigh = mean(cells, cellCount - tail, cellCount);

    const imageRange = imageHigh - imageLow;
    const gainLimit = 1 + (maxGain - 1) * Math.min(1, imageRange / fullGainRange);
    const mappedRange = Math.min(imageRange * gainLimit, capHigh - capLow);
    const gain = imageRange > 0 ? mappedRange / imageRange : 1;

    // Keep the middle tone where it is as far as the caps allow
    const imageMiddle = (imageLow + imageHigh) / 2;
    const middle = clamp(imageMiddle, capLow + mappedRange / 2, capHigh - mappedRange / 2);
    return L => clamp(middle + gain * (L - imageMiddle), caps[0], caps[caps.length - 1]);
}

// Cells used to compare tone options
const SAMPLE_CELLS = 400;

/**
 * Lowest cost per cell the caps can reach, estimated from a part of the cells
 */
function reachableCost(prepared, capacities, options) {
    const { cellLab, capLab, targetLightness } = prepared;
    const step = Math.max(1, cellLab.length / SAMPLE_CELLS);
    const sample = [];
    for (let n = 0; Math.floor(n * step) < cellLab.length; n++) sample.push(Math.floor(n * step));
    const costs = legibilityCosts({
        cellLab: sample.map(i => cellLab[i]),
        capLab,
        targetLightness: sample.map(i => targetLightness[i])
    }, options);
    const assignment = solveByType({
        costs,
        cellCount: sample.length,
        typeCount: capLab.length,
        capacities: capacities.map(count => Math.ceil(count * sample.length / cellLab.length))
    });
    return assignment.reduce((sum, type, n) => type < 0 ? sum : sum + costs[n * capLab.length + type], 0);
}

/**
 * Everything needed to score caps in cells for legibility
 * @param {Array} cells - Cells {color}, row by row
 * @param {Array} beercaps - Array of beercap objects with color and quantity
 * @param {Object} [gridDimensions] - Grid dimensions {width, height, layout}, needed for colorTones
 * @param {Object} [options] - See LEGIBILITY_DEFAULTS
 * @returns {{cellLab: Array, capLab: Array, targetLightness: Float64Array}} Original cell colors and
 *     cap colors as OKLab {L, a, b}, and the tone-mapped lightness to aim for in each cell
 */
export function prepareLegibility(cells, beercaps, gridDimensions = null, options = {}) {
    const cellLab = cells.map(cell => rgbToOklab(cell.color));
    const capLab = beercaps.map(beercap => rgbToOklab(beercap.color));
    const capLightness = capLab.map(lab => lab.L);
    const capacities = getCapacities(beercaps);
    const { colorTones } = { ...LEGIBILITY_DEFAULTS, ...options };
    const tones = colorTones && gridDimensions
        ? findColorTones(cellLab, gridDimensions)
        : [cellLab.map(lab => lab.L)];
    const candidates = tones.map(lightness => {
        const toneMap = createToneMap(lightness, capLightness, capacities, options);
        return { cellLab, capLab, targetLightness: Float64Array.from(lightness, L => toneMap(L)) };
    });
    if (candidates.length === 1) return candidates[0];
    const reachable = candidates.map(candidate => reachableCost(candidate, capacities, options));
    return candidates[reachable.indexOf(Math.min(...reachable))];
}

/**
 * Cost table from the result of prepareLegibility: squared differences, lightness first
 * @param {Object} prepared - Result of prepareLegibility
 * @param {Object} [options] - See LEGIBILITY_DEFAULTS
 * @returns {Float64Array} Costs, indexed [cell * capLab.length + type]
 */
export function legibilityCosts({ cellLab, capLab, targetLightness }, options = {}) {
    const { colorWeight } = { ...LEGIBILITY_DEFAULTS, ...options };
    const costs = new Float64Array(cellLab.length * capLab.length);
    let k = 0;
    cellLab.forEach((cell, i) => {
        for (const cap of capLab) {
            costs[k++] = (targetLightness[i] - cap.L) ** 2 +
                colorWeight * ((cell.a - cap.a) ** 2 + (cell.b - cap.b) ** 2);
        }
    });
    return costs;
}

/**
 * Cost table for generateMosaicOptimized's buildCosts option
 * @param {Array} cells - Cells {color}, row by row
 * @param {Array} beercaps - Array of beercap objects with color and quantity
 * @param {Object} [gridDimensions] - Grid dimensions {width, height, layout}
 * @returns {Float64Array} Costs, indexed [cell * beercaps.length + type]
 */
export function buildLegibilityCosts(cells, beercaps, gridDimensions = null) {
    return legibilityCosts(prepareLegibility(cells, beercaps, gridDimensions));
}

/**
 * What the whole mosaic should look like, for generateMosaicOptimized's buildPicture option
 * @param {Array} cells - Cells {color}, row by row
 * @param {Array} beercaps - Array of beercap objects with color and quantity
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout}
 * @returns {Object} Input of createPictureScore, without costs
 */
export function buildLegibilityPicture(cells, beercaps, gridDimensions) {
    const { width, height, layout } = gridDimensions;
    const { cellLab, capLab, targetLightness } = prepareLegibility(cells, beercaps, gridDimensions);
    return {
        cols: width,
        rows: height,
        layout,
        targets: Float64Array.from(cellLab.flatMap(({ a, b }, i) => [targetLightness[i], a, b])),
        capColors: Float64Array.from(capLab.flatMap(({ L, a, b }) => [L, a, b]))
    };
}
