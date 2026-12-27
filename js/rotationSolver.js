// Places and turns caps together: how well a cap's artwork, turned to its best angle, fits a cell
// also counts when choosing the cell. For every cell and cap type that angle and its structural
// error (see orientation.js) don't depend on the other cells, so the error can simply become part
// of the cost of the cap in the cell, and any solver for such costs can be used.

import { DEFAULT_ANGLE_STEPS, capFeatures, cellFeatures, angleTable } from './orientation.js';
import { LEGIBILITY_DEFAULTS } from './legibility.js';
import { rgbToOklab } from './oklab.js';
import { solvePicture } from './pictureSearch.js';
import { solveByType } from './typeSolver.js';

// How much artwork counts compared to a difference in mean color of the same size. More gives
// sharper outlines and calmer plain areas, but colors that are further off from a distance.
export const STRUCTURE_WEIGHT = 0.25;

// Share of the progress that goes to comparing artwork
const TABLE_PROGRESS_SHARE = 0.3;

// Grey with a lightness difference of 1 is as far apart as black and white in RGB
const OKLAB_SCALE = 255 * Math.sqrt(3);

// colorDistance counts squared channel differences about 2.5, 4 and 2.5 times: 3 on average
const COLOR_DISTANCE_SCALE = 3;

// Color differences count as little as in the "Readable picture" costs
const COLOR_SCALE = OKLAB_SCALE * Math.sqrt(LEGIBILITY_DEFAULTS.colorWeight);

// How to compare artwork, and how to combine its error with a cost, per kind of cost table
const KINDS = {
    // Costs are color distances as in buildColorCosts. Cost² + error is the mean squared distance
    // over the cap's disc.
    distance: {
        convert: null, // RGB
        combine: (cost, error) => Math.sqrt(cost * cost + COLOR_DISTANCE_SCALE * error)
    },
    // Costs are squared OKLab differences, lightness first, as in legibilityCosts
    oklab: {
        convert: color => {
            const { L, a, b } = rgbToOklab(color);
            return [L * OKLAB_SCALE, a * COLOR_SCALE, b * COLOR_SCALE];
        },
        combine: (cost, error) => cost + error / OKLAB_SCALE ** 2
    }
};

/**
 * Best angle and structural error of every cap type in every cell. The angle is 0 where turning
 * the cap gains practically nothing, and the error is always the one at the given angle.
 * @param {Object} rotation
 * @param {ImageData} rotation.target - Target image {data, width, height}
 * @param {Object} rotation.gridDimensions - Grid dimensions {width, height, layout, offset}
 * @param {Array<ImageData>} rotation.capImages - Square image per cap type
 * @param {string} [rotation.kind] - What the costs are: 'distance' or 'oklab'
 * @param {number} [rotation.steps] - Number of angles to choose from
 * @param {Function} [onProgress] - Called with the finished fraction (0 to 1)
 * @returns {{angles: Float32Array, errors: Float32Array, cells: Object, caps: Object}} Tables
 *     indexed [cell * typeCount + type], and the features of cells and caps they come from
 */
export function rotationTable({ target, gridDimensions, capImages, kind = 'distance', steps = DEFAULT_ANGLE_STEPS }, onProgress) {
    const { convert } = KINDS[kind];
    const cells = cellFeatures(target, gridDimensions, steps, convert);
    const caps = capFeatures(capImages, steps, convert);
    return { ...angleTable(cells, caps, onProgress), cells, caps };
}

/**
 * Costs that include how well the artwork fits at its best angle
 * @param {ArrayLike<number>} costs - Cost table without artwork
 * @param {ArrayLike<number>} errors - Structural errors from rotationTable
 * @param {string} [kind] - What the costs are: 'distance' or 'oklab'
 * @param {number} [weight] - See STRUCTURE_WEIGHT
 * @returns {Float64Array} New cost table with the same layout
 */
export function jointCosts(costs, errors, kind = 'distance', weight = STRUCTURE_WEIGHT) {
    const { combine } = KINDS[kind];
    return Float64Array.from(costs, (cost, k) => combine(cost, weight * errors[k]));
}

/**
 * Find a cap type and an angle for every cell
 * @param {Object} problem - Input of solveByType, or of solvePicture if it has a picture
 * @param {Object} problem.rotation - See rotationTable
 * @returns {{assignment: Int32Array, angles: Float32Array}} Type index per cell (-1 = no cap) and
 *     angle per cell in degrees, clockwise on screen
 */
export function solveWithRotation({ rotation, costs, onProgress = () => {}, ...problem }) {
    const table = rotationTable(rotation, fraction => onProgress(fraction * TABLE_PROGRESS_SHARE));
    const solve = problem.picture ? solvePicture : solveByType;
    const assignment = solve({
        ...problem,
        costs: jointCosts(costs, table.errors, rotation.kind),
        onProgress: fraction => onProgress(TABLE_PROGRESS_SHARE + fraction * (1 - TABLE_PROGRESS_SHARE))
    });
    const angles = Float32Array.from(assignment, (type, cell) =>
        type < 0 ? 0 : table.angles[cell * problem.typeCount + type]);
    return { assignment, angles };
}
