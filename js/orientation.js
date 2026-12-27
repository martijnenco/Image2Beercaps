// Finds the angle at which a cap's artwork best continues the target image.
//
// Angles are in degrees, clockwise as seen on screen; 0 = the cap image as stored.
//
// Caps and cells are compared on a small polar grid (rings x directions). Turning a cap only
// shifts it along the directions, so all angles can be compared at once from Fourier coefficients.
// The mean color is left out: turning doesn't change it, and the color match already covers it.
// Errors are squared RGB differences per pixel (all three channels added up), so
// (difference of mean colors)² + structural error = total squared error over the cap's disc.
// Other color spaces can be used by passing a conversion; they should be scaled so that greys
// differ about as much as in RGB, because that is what the smallest worthwhile gain is made for.

import { mapToImage, cellInImage } from './geometry.js';

// Angles tried by default (every 15 degrees)
export const DEFAULT_ANGLE_STEPS = 24;

const RINGS = 6;
const CHANNELS = 3;
const MIN_DIRECTIONS = 48;

// A turn must lower the structural error by this much, otherwise the cap stays at 0:
// a fixed amount (4 levels per channel) and a share of the error at angle 0
const MIN_GAIN = 3 * 4 * 4;
const MIN_GAIN_SHARE = 0.03;

const layouts = new Map(); // steps -> result of polarLayout

/**
 * Directions to sample and the order of the stored Fourier coefficients for a number of steps.
 * Coefficients that behave the same under all tried angles are stored next to each other.
 */
function polarLayout(steps) {
    if (!Number.isInteger(steps) || steps < 1) throw new Error('Angle steps must be a positive whole number');
    if (layouts.has(steps)) return layouts.get(steps);

    // Every step must be a whole number of directions
    let directions = steps;
    while (directions < MIN_DIRECTIONS || directions % 2) directions += steps;

    const groups = Array.from({ length: Math.floor(steps / 2) + 1 }, () => []);
    for (let harmonic = 0; harmonic <= directions / 2; harmonic++) {
        const rest = harmonic % steps;
        const mirrored = rest > steps - rest;
        const count = harmonic === 0 || harmonic === directions / 2 ? 1 : 2;
        groups[mirrored ? steps - rest : rest].push({ harmonic, sign: mirrored ? -1 : 1, count });
    }

    const angles = Array.from({ length: directions }, (_, k) => 2 * Math.PI * k / directions);
    const layout = {
        directions,
        harmonics: groups.flat(),
        // Number of coefficients per group
        groupSizes: groups.map(group => group.length * RINGS * CHANNELS),
        size: (directions / 2 + 1) * RINGS * CHANNELS,
        cos: Float64Array.from(angles, Math.cos),
        sin: Float64Array.from(angles, Math.sin)
    };
    layouts.set(steps, layout);
    return layout;
}

/** Sample positions relative to the disc centre: ring by ring, direction by direction */
function discOffsets(radius, directions) {
    // Enough points per polar field to average over all its pixels in large discs
    const detail = Math.max(2, Math.min(8, Math.ceil(radius / RINGS)));
    const points = detail * detail;
    const dx = new Float64Array(RINGS * directions * points);
    const dy = new Float64Array(dx.length);
    let i = 0;
    for (let ring = 0; ring < RINGS; ring++) {
        for (let direction = 0; direction < directions; direction++) {
            for (let a = 0; a < detail; a++) {
                // Spread over the ring so that every point stands for the same area
                const part = (a + 0.5) / detail;
                const distance = radius * Math.sqrt(ring * ring + part * (2 * ring + 1)) / RINGS;
                for (let b = 0; b < detail; b++) {
                    const angle = (direction + (b + 0.5) / detail - 0.5) * 2 * Math.PI / directions;
                    dx[i] = distance * Math.cos(angle);
                    dy[i++] = distance * Math.sin(angle);
                }
            }
        }
    }
    return { dx, dy, points };
}

/** Mean color of every polar field, as [ring][channel][direction]. Outside the image, its edge counts. */
function samplePolar({ data, width, height }, centreX, centreY, { dx, dy, points }, directions, out) {
    out.fill(0);
    let i = 0;
    for (let ring = 0; ring < RINGS; ring++) {
        for (let direction = 0; direction < directions; direction++) {
            let r = 0, g = 0, b = 0;
            for (let p = 0; p < points; p++, i++) {
                // Bilinear; pixel 0 spans 0 to 1, so its centre is at 0.5
                const x = Math.max(0, Math.min(width - 1, centreX + dx[i] - 0.5));
                const y = Math.max(0, Math.min(height - 1, centreY + dy[i] - 0.5));
                const x0 = Math.floor(x), y0 = Math.floor(y);
                const fx = x - x0, fy = y - y0;
                const right = x0 + 1 < width ? 4 : 0;
                const down = y0 + 1 < height ? width * 4 : 0;
                const k = (y0 * width + x0) * 4;
                const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
                r += w00 * data[k] + w10 * data[k + right] + w01 * data[k + down] + w11 * data[k + right + down];
                g += w00 * data[k + 1] + w10 * data[k + right + 1] + w01 * data[k + down + 1] + w11 * data[k + right + down + 1];
                b += w00 * data[k + 2] + w10 * data[k + right + 2] + w01 * data[k + down + 2] + w11 * data[k + right + down + 2];
            }
            const o = ring * CHANNELS * directions + direction;
            out[o] = r / points;
            out[o + directions] = g / points;
            out[o + 2 * directions] = b / points;
        }
    }
}

function convertPolar(polar, directions, convert) {
    for (let ring = 0; ring < RINGS; ring++) {
        for (let direction = 0; direction < directions; direction++) {
            const o = ring * CHANNELS * directions + direction;
            const channels = convert({ r: polar[o], g: polar[o + directions], b: polar[o + 2 * directions] });
            for (let channel = 0; channel < CHANNELS; channel++) polar[o + channel * directions] = channels[channel];
        }
    }
}

/**
 * Polar features of round areas
 * @param {Array<{image: ImageData, x: number, y: number, radius: number}>} discs - Areas to describe
 * @param {number} steps - Number of angles that will be compared
 * @param {Function} [convert] - ({r, g, b}) => [three channels to compare instead of RGB]
 * @returns {{data: Float32Array, energy: Float64Array, count: number, steps: number}} Features;
 *     energy is the squared deviation from the mean color, per pixel
 */
function discFeatures(discs, steps, convert = null) {
    const { directions, harmonics, size, cos, sin } = polarLayout(steps);
    const data = new Float32Array(discs.length * size * 2);
    const energy = new Float64Array(discs.length);
    const polar = new Float64Array(RINGS * CHANNELS * directions);
    let offsets = null;
    let offsetsRadius = null;

    discs.forEach(({ image, x, y, radius }, index) => {
        if (offsetsRadius !== radius) {
            offsets = discOffsets(radius, directions);
            offsetsRadius = radius;
        }
        samplePolar(image, x, y, offsets, directions, polar);
        if (convert) convertPolar(polar, directions, convert);

        const means = [0, 0, 0];
        for (let ring = 0; ring < RINGS; ring++) {
            const area = (2 * ring + 1) / (RINGS * RINGS);
            for (let channel = 0; channel < CHANNELS; channel++) {
                const o = (ring * CHANNELS + channel) * directions;
                for (let a = 0; a < directions; a++) means[channel] += polar[o + a] * area / directions;
            }
        }

        let re = index * size * 2;
        let sum = 0;
        for (const { harmonic, sign, count } of harmonics) {
            for (let ring = 0; ring < RINGS; ring++) {
                // Weights go into both the cap and the cell, hence the square root
                const weight = Math.sqrt(count * (2 * ring + 1)) / RINGS / directions;
                for (let channel = 0; channel < CHANNELS; channel++, re++) {
                    const o = (ring * CHANNELS + channel) * directions;
                    let real = 0, imaginary = 0;
                    for (let a = 0, k = 0; a < directions; a++) {
                        const value = polar[o + a] - means[channel];
                        real += value * cos[k];
                        imaginary -= value * sin[k];
                        k += harmonic;
                        if (k >= directions) k -= directions;
                    }
                    data[re] = real * weight;
                    data[re + size] = imaginary * weight * sign;
                    sum += (real * real + imaginary * imaginary) * weight * weight;
                }
            }
        }
        energy[index] = sum;
    });
    return { data, energy, count: discs.length, steps };
}

/**
 * Largest centred square of an image: the part of a cap image that is used
 * @param {number} width - Image width
 * @param {number} height - Image height
 * @returns {{x: number, y: number, size: number}} Square in image pixels
 */
export function centreSquare(width, height) {
    const size = Math.min(width, height);
    return { x: (width - size) / 2, y: (height - size) / 2, size };
}

/**
 * Polar features of cap images. The cap is the disc inscribed in the image.
 * @param {Array<ImageData>} images - Square images {data, width, height} of any size
 * @param {number} [steps] - Number of angles to compare, evenly spread over the full turn
 * @param {Function} [convert] - ({r, g, b}) => [three channels to compare instead of RGB]
 * @returns {Object} Features for bestAngle and angleTable (structured-cloneable)
 */
export function capFeatures(images, steps = DEFAULT_ANGLE_STEPS, convert = null) {
    return discFeatures(images.map(image => ({
        image, x: image.width / 2, y: image.height / 2, radius: image.width / 2
    })), steps, convert);
}

/**
 * Polar features of the target image under every cap
 * @param {ImageData} imageData - Target image
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout, offset}, as for sampleCellColors
 * @param {number} [steps] - Number of angles; must be the same as for the caps
 * @param {Function} [convert] - As for capFeatures; the color space must be the same as for the caps
 * @returns {Object} Features of the cells, row by row
 */
export function cellFeatures(imageData, { width: cols, height: rows, layout, offset }, steps = DEFAULT_ANGLE_STEPS, convert = null) {
    const mapping = mapToImage({ cols, rows, layout }, imageData.width, imageData.height, offset);
    const discs = [];
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
            discs.push({ image: imageData, ...cellInImage(mapping, row, col) });
        }
    }
    return discFeatures(discs, steps, convert);
}

/** Returns a function (cell, cap) that sets result.angle and result.error */
function createMatcher(cells, caps, result) {
    const { steps } = cells;
    if (caps.steps !== steps) throw new Error('Caps and cells need the same number of angle steps');
    const { groupSizes, size } = polarLayout(steps);
    const half = groupSizes.length;
    const real = new Float64Array(half);
    const imaginary = new Float64Array(half);
    const cos = new Float64Array(half * half);
    const sin = new Float64Array(half * half);
    for (let turn = 0; turn < half; turn++) {
        for (let group = 0; group < half; group++) {
            const angle = 2 * Math.PI * ((turn * group) % steps) / steps;
            cos[turn * half + group] = Math.cos(angle);
            sin[turn * half + group] = Math.sin(angle);
        }
    }

    return (cell, cap) => {
        let t = cell * size * 2;
        let c = cap * size * 2;
        let unturned = 0;
        for (let group = 0; group < half; group++) {
            let re = 0, im = 0;
            for (const end = t + groupSizes[group]; t < end; t++, c++) {
                const tr = cells.data[t], ti = cells.data[t + size];
                const cr = caps.data[c], ci = caps.data[c + size];
                re += tr * cr + ti * ci;
                im += ti * cr - tr * ci;
            }
            real[group] = re;
            imaginary[group] = im;
            unturned += re;
        }

        // Smallest turns first, so that equally good angles give the smallest one
        const total = cells.energy[cell] + caps.energy[cap];
        const tie = total * 1e-6;
        let best = unturned;
        let bestTurn = 0;
        for (let turn = 1; turn < half; turn++) {
            let even = 0, odd = 0;
            for (let group = 0, k = turn * half; group < half; group++, k++) {
                even += real[group] * cos[k];
                odd += imaginary[group] * sin[k];
            }
            if (even - odd > best + tie) {
                best = even - odd;
                bestTurn = turn;
            }
            if (even + odd > best + tie) {
                best = even + odd;
                bestTurn = steps - turn;
            }
        }

        const unturnedError = total - 2 * unturned;
        if (2 * (best - unturned) <= Math.max(MIN_GAIN, MIN_GAIN_SHARE * unturnedError)) {
            best = unturned;
            bestTurn = 0;
        }
        result.angle = bestTurn * 360 / steps;
        result.error = Math.max(0, total - 2 * best);
    };
}

/**
 * Best angle of one cap in one cell. It is 0 if turning the cap gains practically nothing.
 * @param {Object} cells - Result of cellFeatures
 * @param {number} cell - Cell index
 * @param {Object} caps - Result of capFeatures
 * @param {number} cap - Cap index
 * @returns {{angle: number, error: number}} Angle in degrees (0 to 360, clockwise on screen) and
 *     structural error at that angle
 */
export function bestAngle(cells, cell, caps, cap) {
    const result = { angle: 0, error: 0 };
    createMatcher(cells, caps, result)(cell, cap);
    return result;
}

/**
 * Best angle and structural error of every cap type in every cell
 * @param {Object} cells - Result of cellFeatures
 * @param {Object} caps - Result of capFeatures
 * @param {Function} [onProgress] - Called with the finished fraction (0 to 1)
 * @returns {{angles: Float32Array, errors: Float32Array}} Values as in bestAngle,
 *     indexed [cell * caps.count + cap]
 */
export function angleTable(cells, caps, onProgress = () => {}) {
    const angles = new Float32Array(cells.count * caps.count);
    const errors = new Float32Array(angles.length);
    const result = { angle: 0, error: 0 };
    const match = createMatcher(cells, caps, result);
    let k = 0;
    for (let cell = 0; cell < cells.count; cell++) {
        if (cell % 100 === 0) onProgress(cell / cells.count);
        for (let cap = 0; cap < caps.count; cap++, k++) {
            match(cell, cap);
            angles[k] = result.angle;
            errors[k] = result.error;
        }
    }
    onProgress(1);
    return { angles, errors };
}
