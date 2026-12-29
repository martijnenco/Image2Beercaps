// Tells whether two round cap images show the same design, at any rotation. No DOM access.
//
// Photos of the same cap differ a lot: dim or colored light, shades, reflections, shiny metal, raised print, blur.
// 1. Pixels are turned into lightness and two hues that do not depend on how much light a cap gets, and the image is
//    centred on the cap's round face.
// 2. Both caps are sampled on a coarse polar grid (rings x directions), where a rotation is only a shift. That gives
//    the most likely angles quickly, enough to pick candidates from many caps.
// 3. For a candidate, the second cap is laid exactly over the first one: angle, centre, size and a slight squash.
// 4. The print is compared window by window. Most windows must agree: a reflection, a scratch or a first name on an
//    otherwise equal cap is accepted, but a ring of text that only one cap has is not.

import { findCapCentre } from './capCentre.js';

/** Results of compareCaps */
export const SAME = 'same';
export const UNSURE = 'unsure';
export const DIFFERENT = 'different';

// Side of the images that are compared, and of the half-size copy used to find the alignment
const FINE = 96;
const COARSE = FINE / 2;
// Part of the radius that is compared. Outside, a cap bends down to its crimped edge.
const DISC = 0.86;
// Part in which a cap is searched for any print at all
const INNER_DISC = 0.7;

const RINGS = 7;
const DIRECTIONS = 64;
const HARMONICS = 16;
const CHANNELS = 3;
// Start angles that are refined
const STARTS = 8;
// Where the middle of the other cap may be, in radii: the centre is not always found
const CENTRES = [[0, 0]];
for (const [distance, points] of [[0.1, 6], [0.2, 10], [0.3, 14], [0.4, 18]]) {
    for (let i = 0; i < points; i++) {
        CENTRES.push([distance * Math.cos(2 * Math.PI * i / points), distance * Math.sin(2 * Math.PI * i / points)]);
    }
}
// The best ones that are compared in full
const FINALISTS = 2;
// Part of the print that may be left over in the rough alignment; with more, the caps are not compared in full
const MAX_LEFT_OVER = 0.8;

// Weight of lightness (per e-fold) and hue, and the light (levels, sum of r, g and b) below which they fade
const LIGHTNESS = 60;
const HUE = 300;
const DARK = 30;
const HUE_DARK = 60;

// Largest accepted alignment: shift as part of the radius, stretch factor in any direction
const MAX_SHIFT = 0.45;
const MAX_STRETCH = 1.3;

// Windows in which the artwork must agree
const WINDOW = 12;
const WINDOW_STEP = 4;
// Part of a window that must show both caps
const MIN_SEEN = 0.4;
// Lighter and darker areas wider than this (px to each side) are taken as highlights and shades
const SHADE_REACH = 8;
// Expected difference between two pictures of the same cap
const NOISE = 3;
// The same for coarseDistance, and its weight of the hue of the whole cap
const COARSE_NOISE = 100;
const COARSE_HUE = 0.003;
// Difference in a window that counts as other print, and agreement below which it does
const OTHER_PRINT = 12;
const MAX_LIKENESS = 0.4;
// Contrast of hues from which they can be judged without the lightness
const CLEAR_HUE = 6;

/** Blurred copy of a square image with 3 channels, separable Gaussian */
function blur(source, size, sigma) {
    const reach = Math.ceil(sigma * 2.5);
    const kernel = Float32Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
    const sum = kernel.reduce((a, b) => a + b);
    const pass = (from, step, line) => {
        const to = new Float32Array(from.length);
        for (let row = 0; row < size; row++) {
            for (let i = 0; i < size; i++) {
                const o = (row * line + i * step) * CHANNELS;
                for (let k = -reach; k <= reach; k++) {
                    const j = i + k < 0 ? 0 : i + k >= size ? size - 1 : i + k;
                    const p = (row * line + j * step) * CHANNELS;
                    const w = kernel[k + reach] / sum;
                    to[o] += from[p] * w;
                    to[o + 1] += from[p + 1] * w;
                    to[o + 2] += from[p + 2] * w;
                }
            }
        }
        return to;
    };
    return pass(pass(source, 1, size), size, 1);
}

/** Resize the largest square of an RGBA image to size x size x RGB. centre is the middle to use, in radii. */
function resample({ data, width, height }, size, centre = [0, 0]) {
    const side = Math.min(width, height);
    const left = (width - side) / 2 + centre[0] * side / 2;
    const top = (height - side) / 2 + centre[1] * side / 2;
    const out = new Float32Array(size * size * CHANNELS);
    // Average several points per pixel when shrinking
    const points = Math.max(1, Math.ceil(side / size));
    const step = side / size / points;
    for (let y = 0, o = 0; y < size; y++) {
        for (let x = 0; x < size; x++, o += CHANNELS) {
            for (let b = 0; b < points; b++) {
                const sy = Math.max(0, Math.min(height - 1, top + (y * points + b + 0.5) * step - 0.5));
                const y0 = Math.floor(sy), fy = sy - y0;
                const down = y0 + 1 < height ? width * 4 : 0;
                for (let a = 0; a < points; a++) {
                    const sx = Math.max(0, Math.min(width - 1, left + (x * points + a + 0.5) * step - 0.5));
                    const x0 = Math.floor(sx), fx = sx - x0;
                    const right = x0 + 1 < width ? 4 : 0;
                    const k = (y0 * width + x0) * 4;
                    for (let c = 0; c < CHANNELS; c++) {
                        out[o + c] += (1 - fy) * ((1 - fx) * data[k + c] + fx * data[k + right + c]) +
                            fy * ((1 - fx) * data[k + down + c] + fx * data[k + down + right + c]);
                    }
                }
            }
            for (let c = 0; c < CHANNELS; c++) out[o + c] /= points * points;
        }
    }
    return out;
}

function halve(source, size) {
    const half = size / 2;
    const out = new Float32Array(half * half * CHANNELS);
    for (let y = 0, o = 0; y < half; y++) {
        for (let x = 0; x < half; x++) {
            for (let c = 0; c < CHANNELS; c++, o++) {
                const p = (2 * y * size + 2 * x) * CHANNELS + c;
                out[o] = (source[p] + source[p + CHANNELS] + source[p + size * CHANNELS] + source[p + (size + 1) * CHANNELS]) / 4;
            }
        }
    }
    return out;
}

/** Turn RGB pixels into lightness and two hues that hardly depend on the amount of light */
function toPrint(rgb) {
    const out = new Float32Array(rgb.length);
    for (let i = 0; i < rgb.length; i += CHANNELS) {
        const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
        const sum = r + g + b;
        out[i] = LIGHTNESS * Math.log(sum + DARK);
        out[i + 1] = HUE * (r - g) / (sum + HUE_DARK);
        out[i + 2] = HUE * (b - (r + g) / 2) / (sum + HUE_DARK);
    }
    return out;
}

/** Pixels within the compared disc, with positions relative to the centre in radii */
function discPixels(size) {
    const index = [], u = [], v = [];
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const px = (2 * x + 1) / size - 1;
            const py = (2 * y + 1) / size - 1;
            if (px * px + py * py > DISC * DISC) continue;
            index.push(y * size + x);
            u.push(px);
            v.push(py);
        }
    }
    return { size, count: index.length, index: Int32Array.from(index), u: Float32Array.from(u), v: Float32Array.from(v) };
}

const discs = { [FINE]: discPixels(FINE), [COARSE]: discPixels(COARSE) };

const COS = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.cos(2 * Math.PI * i / DIRECTIONS));
const SIN = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.sin(2 * Math.PI * i / DIRECTIONS));

/** Fourier coefficients along the directions of each ring and channel, around a point given in radii */
function polarFeatures(image, size, [x, y] = CENTRES[0]) {
    const count = RINGS * CHANNELS * HARMONICS;
    const re = new Float32Array(count);
    const im = new Float32Array(count);
    let energy = 0, sharpEnergy = 0;
    const line = new Float64Array(DIRECTIONS * CHANNELS);
    for (let ring = 0; ring < RINGS; ring++) {
        const distance = DISC * (ring + 0.5) / RINGS * size / 2;
        const area = (2 * ring + 1) / (RINGS * RINGS);
        for (let a = 0; a < DIRECTIONS; a++) {
            sample(image, size,
                size / 2 * (1 + x) + distance * COS[a] - 0.5, size / 2 * (1 + y) + distance * SIN[a] - 0.5, line, a * CHANNELS);
        }
        for (let harmonic = 0; harmonic < HARMONICS; harmonic++) {
            const weight = Math.sqrt(area * (harmonic ? 2 : 1)) / DIRECTIONS;
            for (let c = 0; c < CHANNELS; c++) {
                let real = 0, imaginary = 0;
                for (let a = 0; a < DIRECTIONS; a++) {
                    const value = line[a * CHANNELS + c];
                    const k = (a * harmonic) % DIRECTIONS;
                    real += value * COS[k];
                    imaginary -= value * SIN[k];
                }
                const o = harmonic * RINGS * CHANNELS + ring * CHANNELS + c;
                re[o] = real * weight;
                im[o] = imaginary * weight;
                const power = re[o] * re[o] + im[o] * im[o];
                energy += power;
                sharpEnergy += power * harmonic;
            }
        }
    }
    return { re, im, energy, sharpEnergy };
}

/** Bilinear sample at pixel coordinates; outside the image, its edge counts */
function sample(image, size, x, y, out, o) {
    x = x < 0 ? 0 : x > size - 1.001 ? size - 1.001 : x;
    y = y < 0 ? 0 : y > size - 1.001 ? size - 1.001 : y;
    const x0 = x | 0, y0 = y | 0;
    const fx = x - x0, fy = y - y0;
    const p = (y0 * size + x0) * CHANNELS;
    const d = p + size * CHANNELS;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    for (let c = 0; c < CHANNELS; c++) {
        out[o + c] = w00 * image[p + c] + w10 * image[p + 3 + c] + w01 * image[d + c] + w11 * image[d + 3 + c];
    }
}

/** Horizontal and vertical slope of an image, per pixel */
function slopes(image, size, x, y) {
    const line = size * CHANNELS;
    for (let row = 1; row < size - 1; row++) {
        for (let p = row * line + CHANNELS; p < (row + 1) * line - CHANNELS; p++) {
            x[p] = (image[p + CHANNELS] - image[p - CHANNELS]) / 2;
            y[p] = (image[p + line] - image[p - line]) / 2;
        }
    }
}

/** How strong the print on a cap is, apart from highlights, shades and the edge of the face */
function printContrast(print) {
    const shade = blur(print, COARSE, 1.4);
    const { index, u, v } = discs[COARSE];
    let sum = 0, count = 0;
    index.forEach((p, i) => {
        if (u[i] * u[i] + v[i] * v[i] > INNER_DISC * INNER_DISC) return;
        for (let c = 0; c < CHANNELS; c++) sum += (print[p * CHANNELS + c] - shade[p * CHANNELS + c]) ** 2;
        count += CHANNELS;
    });
    return Math.sqrt(sum / count);
}

/** Mean per channel within the disc */
function meanColor(image) {
    const { index, count } = discs[FINE];
    return [0, 1, 2].map(c => index.reduce((sum, i) => sum + image[i * CHANNELS + c], 0) / count);
}

/**
 * Prepare a cap image for comparing. The cap should fill the image; it need not be centred exactly.
 * @param {ImageData} image - {data, width, height} of any size; of a non-square image, the centre is used
 * @param {number} [side] - Size of the original in px, if image was made from a larger or smaller one
 * @returns {Object} Description for compareCaps, about 0.2 MB; see summarizeCap for keeping many
 */
export function describeCap(image, side = Math.min(image.width, image.height)) {
    const centre = findCapCentre(toPrint(blur(resample(image, FINE), FINE, 0.8)), FINE);
    return describe(resample(image, FINE, centre), side);
}

function describe(raw, side) {
    const soft = blur(raw, FINE, 0.8);
    const fine = toPrint(soft);
    const coarse = blur(halve(fine, FINE), COARSE, 0.8);
    const { index, count } = discs[COARSE];
    const coarseStructure = removeLighting(warp(coarse, COARSE, identity, new Float32Array(count * CHANNELS)), COARSE);
    const print = new Float32Array(coarse.length);
    index.forEach((p, i) => {
        for (let c = 0; c < CHANNELS; c++) print[p * CHANNELS + c] = coarseStructure[i * CHANNELS + c];
    });
    return {
        side, raw: Uint8ClampedArray.from(raw), fine, coarse, coarseStructure, print,
        ink: printContrast(print), color: meanColor(soft), hue: meanColor(fine),
        polar: polarFeatures(print, COARSE)
    };
}

/**
 * The part of a description that coarseDistance needs plus a small image, about 35 KB
 * @param {Object} cap - Result of describeCap
 * @returns {Object}
 */
export function summarizeCap({ side, raw, color, hue, polar }) {
    return { side, raw, color, hue, polar };
}

/**
 * Get the full description back from a summary
 * @param {Object} summary - Result of summarizeCap
 * @returns {Object}
 */
export function restoreCap({ raw, side }) {
    return describe(Float32Array.from(raw), side);
}

/** Agreement of two caps for every turn. With sharp, fine print counts as much as large shapes. */
function correlate(a, b, scores, sharp) {
    const block = RINGS * CHANNELS;
    scores.fill(0);
    for (let harmonic = 0, o = 0; harmonic < HARMONICS; harmonic++) {
        let re = 0, im = 0;
        for (const end = o + block; o < end; o++) {
            re += a.re[o] * b.re[o] + a.im[o] * b.im[o];
            im += b.im[o] * a.re[o] - b.re[o] * a.im[o];
        }
        const weight = sharp ? harmonic : 1;
        for (let turn = 0, k = 0; turn < DIRECTIONS; turn++, k = (k + harmonic) % DIRECTIONS) {
            scores[turn] += (re * COS[k] - im * SIN[k]) * weight;
        }
    }
}

const turnScores = new Float64Array(DIRECTIONS);

/**
 * Quick estimate of how different two caps are, to pick candidates for compareCaps
 * @param {Object} a - Result of describeCap or summarizeCap
 * @param {Object} b - Result of describeCap or summarizeCap
 * @returns {number} 0 for equal print, about 1 for unrelated print
 */
export function coarseDistance(a, b) {
    correlate(a.polar, b.polar, turnScores, false);
    const likeness = Math.max(...turnScores) / Math.sqrt((a.polar.energy + COARSE_NOISE) * (b.polar.energy + COARSE_NOISE));
    const hue = Math.hypot(a.hue[1] - b.hue[1], a.hue[2] - b.hue[2]);
    return Math.max(0, 1 - likeness) + hue * COARSE_HUE;
}

/**
 * Start transforms for the alignment, best first: turns around different centres that fit better than the ones next
 * to them
 */
function likelyStarts(a, b) {
    b.polars ??= CENTRES.map((centre, i) => i ? polarFeatures(b.print, COARSE, centre) : b.polar);
    const peaks = [];
    b.polars.forEach((polar, centre) => {
        correlate(a.polar, polar, turnScores, true);
        const scale = Math.sqrt(polar.sharpEnergy + 1);
        for (let turn = 0; turn < DIRECTIONS; turn++) {
            const before = turnScores[(turn + DIRECTIONS - 1) % DIRECTIONS];
            const after = turnScores[(turn + 1) % DIRECTIONS];
            if (turnScores[turn] < before || turnScores[turn] <= after) continue;
            peaks.push({ turn, centre, score: turnScores[turn] / scale });
        }
    });
    if (!peaks.length) return [identity.slice()];
    return peaks.sort((p, q) => q.score - p.score).slice(0, STARTS).map(({ turn, centre }) => {
        const [x, y] = CENTRES[centre];
        return [COS[turn], -SIN[turn], x, SIN[turn], COS[turn], y];
    });
}

/** Solve a small symmetric system in place; returns null if it has no clear solution */
function solve(m, rhs, n) {
    for (let i = 0; i < n; i++) {
        let pivot = i;
        for (let r = i + 1; r < n; r++) if (Math.abs(m[r * n + i]) > Math.abs(m[pivot * n + i])) pivot = r;
        if (Math.abs(m[pivot * n + i]) < 1e-9) return null;
        if (pivot !== i) {
            for (let k = 0; k < n; k++) [m[i * n + k], m[pivot * n + k]] = [m[pivot * n + k], m[i * n + k]];
            [rhs[i], rhs[pivot]] = [rhs[pivot], rhs[i]];
        }
        for (let r = i + 1; r < n; r++) {
            const f = m[r * n + i] / m[i * n + i];
            for (let k = i; k < n; k++) m[r * n + k] -= f * m[i * n + k];
            rhs[r] -= f * rhs[i];
        }
    }
    for (let i = n - 1; i >= 0; i--) {
        for (let k = i + 1; k < n; k++) rhs[i] -= m[i * n + k] * rhs[k];
        rhs[i] /= m[i * n + i];
    }
    return rhs;
}

// Lighting terms: constant, slopes and curvature over the cap
const LIGHT = 6;
const light = (u, v, out) => {
    out[0] = 1; out[1] = u; out[2] = v; out[3] = u * u; out[4] = v * v; out[5] = u * v;
};

const lights = {};
for (const size of [FINE, COARSE]) {
    const { count, u, v } = discs[size];
    const terms = new Float32Array(count * LIGHT);
    for (let i = 0; i < count; i++) light(u[i], v[i], terms.subarray(i * LIGHT));
    // Normal matrix of a fit with these terms only
    const normal = new Float64Array(LIGHT * LIGHT);
    for (let i = 0; i < count; i++) {
        for (let p = 0; p < LIGHT; p++) for (let q = 0; q < LIGHT; q++) normal[p * LIGHT + q] += terms[i * LIGHT + p] * terms[i * LIGHT + q];
    }
    lights[size] = { terms, normal };
}

/** Remove the best-fitting lighting from values [pixel * CHANNELS + channel], weighted equally */
function removeLighting(values, size) {
    const { count } = discs[size];
    const { terms, normal } = lights[size];
    for (let c = 0; c < CHANNELS; c++) {
        const rhs = new Float64Array(LIGHT);
        for (let i = 0; i < count; i++) {
            const value = values[i * CHANNELS + c];
            for (let p = 0; p < LIGHT; p++) rhs[p] += terms[i * LIGHT + p] * value;
        }
        const fit = solve(Float64Array.from(normal), rhs, LIGHT);
        for (let i = 0; i < count; i++) {
            let sum = 0;
            for (let p = 0; p < LIGHT; p++) sum += terms[i * LIGHT + p] * fit[p];
            values[i * CHANNELS + c] -= sum;
        }
    }
    return values;
}

/**
 * Values of an image within the disc, laid over the other cap by the transform t = [xx, xy, x, yx, yy, y].
 * first and step select some of the pixels.
 */
function warp(image, size, t, out, first = 0, step = 1) {
    const { count, u, v } = discs[size];
    const half = size / 2, end = size - 1.001, line = size * CHANNELS;
    const xx = half * t[0], xy = half * t[1], left = half * (1 + t[2]) - 0.5;
    const yx = half * t[3], yy = half * t[4], top = half * (1 + t[5]) - 0.5;
    // The same as sample(), written out because most of the time is spent here
    for (let i = first; i < count; i += step) {
        const x = Math.max(0, Math.min(end, xx * u[i] + xy * v[i] + left));
        const y = Math.max(0, Math.min(end, yx * u[i] + yy * v[i] + top));
        const x0 = x | 0, y0 = y | 0;
        const fx = x - x0, fy = y - y0;
        const w11 = fx * fy, w10 = fx - w11, w01 = fy - w11, w00 = 1 - fx - w01;
        const p = y0 * line + x0 * CHANNELS, d = p + line, o = i * CHANNELS;
        out[o] = w00 * image[p] + w10 * image[p + 3] + w01 * image[d] + w11 * image[d + 3];
        out[o + 1] = w00 * image[p + 1] + w10 * image[p + 4] + w01 * image[d + 1] + w11 * image[d + 4];
        out[o + 2] = w00 * image[p + 2] + w10 * image[p + 5] + w01 * image[d + 2] + w11 * image[d + 5];
    }
    return out;
}

/** Contrast of b that fits a best, per channel. Limited, so that a plain cap never "fits" a printed one. */
function contrast(a, b) {
    const gain = [1, 1, 1];
    for (let c = 0; c < CHANNELS; c++) {
        let ab = 0, bb = 0;
        for (let i = c; i < a.length; i += CHANNELS) {
            ab += a[i] * b[i];
            bb += b[i] * b[i];
        }
        const prior = a.length / CHANNELS * 30; // Keeps the gain near 1 where there is hardly any print
        gain[c] = Math.max(0.6, Math.min(1.67, (ab + prior) / (bb + prior)));
    }
    return gain;
}

const scratch = {};
for (const size of [FINE, COARSE]) {
    const length = discs[size].count * CHANNELS;
    scratch[size] = {
        a: new Float32Array(length), b: new Float32Array(length), dx: new Float32Array(length), dy: new Float32Array(length),
        slopeX: new Float32Array(size * size * CHANNELS), slopeY: new Float32Array(size * size * CHANNELS)
    };
}

// How the scale, turn and shift of a similarity change the 6 numbers of a transform
const SIMILARITY = [[1, 0, 0, 0, 1, 0], [0, -1, 0, 1, 0, 0], [0, 0, 1, 0, 0, 0], [0, 0, 0, 0, 0, 1]];
const AFFINE = [0, 1, 2, 3, 4, 5].map(i => [0, 1, 2, 3, 4, 5].map(k => k === i ? 1 : 0));

/**
 * Improve the alignment t with Gauss-Newton steps
 * @param {Array<Array<number>>} moves - Allowed changes of the transform: SIMILARITY or AFFINE
 * @returns {number} Mean squared difference before the last step (reflections count less)
 */
function refine(target, image, size, t, steps, moves) {
    const { count, u, v } = discs[size];
    const { b, dx, dy, slopeX, slopeY } = scratch[size];
    let error = Infinity;
    for (let step = 0; step < steps; step++) {
        warp(image, size, t, b);
        warp(slopeX, size, t, dx, step % 2, 2); // Every other pixel is enough
        warp(slopeY, size, t, dy, step % 2, 2);
        removeLighting(b, size);
        const gain = contrast(target, b);

        // Differences far above the usual (reflections) count less
        let usual = 0;
        for (let k = 0; k < b.length; k++) usual += (target[k] - gain[k % CHANNELS] * b[k]) ** 2;
        const limit = Math.max(1500, 4 * usual / count);

        // Sums of slope products times 1, u, v, u*u, u*v, v*v
        const xx = new Float64Array(6), xy = new Float64Array(6), yy = new Float64Array(6), terms = new Float64Array(6);
        const right = new Float64Array(6);
        let sum = 0, weights = 0;
        for (let i = step % 2; i < count; i += 2) {
            let squared = 0, sxx = 0, sxy = 0, syy = 0, sxr = 0, syr = 0;
            for (let c = 0, k = i * CHANNELS; c < CHANNELS; c++, k++) {
                const r = target[k] - gain[c] * b[k];
                const gx = dx[k] * gain[c], gy = dy[k] * gain[c];
                squared += r * r;
                sxx += gx * gx;
                sxy += gx * gy;
                syy += gy * gy;
                sxr += gx * r;
                syr += gy * r;
            }
            const weight = 1 / (1 + squared / limit);
            sum += squared * weight;
            weights += weight;
            const wu = weight * u[i], wv = weight * v[i];
            terms[0] = weight; terms[1] = wu; terms[2] = wv;
            terms[3] = wu * u[i]; terms[4] = wu * v[i]; terms[5] = wv * v[i];
            for (let k = 0; k < 6; k++) {
                xx[k] += sxx * terms[k];
                xy[k] += sxy * terms[k];
                yy[k] += syy * terms[k];
            }
            right[0] += sxr * wu; right[1] += sxr * wv; right[2] += sxr * weight;
            right[3] += syr * wu; right[4] += syr * wv; right[5] += syr * weight;
        }
        error = sum / weights / CHANNELS;

        const block = s => [[s[3], s[4], s[1]], [s[4], s[5], s[2]], [s[1], s[2], s[0]]];
        const [bxx, bxy, byy] = [xx, xy, yy].map(block);
        const full = (p, q) => (p < 3 ? (q < 3 ? bxx : bxy) : (q < 3 ? bxy : byy))[p % 3][q % 3];
        const n = moves.length;
        const m = new Float64Array(n * n);
        const rhs = new Float64Array(n);
        const unit = size / 2; // Slopes are per pixel, transforms in radii
        for (let i = 0; i < n; i++) {
            for (let p = 0; p < 6; p++) {
                if (!moves[i][p]) continue;
                rhs[i] += moves[i][p] * right[p] * unit;
                for (let j = 0; j < n; j++) for (let q = 0; q < 6; q++) m[i * n + j] += moves[i][p] * full(p, q) * moves[j][q] * unit * unit;
            }
            m[i * n + i] = m[i * n + i] * 1.01 + count * 2.5; // Stay put if nothing guides the step
        }
        const d = solve(m, rhs, n);
        if (!d) break;
        for (let p = 0; p < 6; p++) {
            let delta = 0;
            for (let i = 0; i < n; i++) delta += moves[i][p] * d[i];
            t[p] += Math.max(-0.15, Math.min(0.15, delta));
        }
    }
    return error;
}

/** Whether a transform is a turn with only small errors in centre, size and roundness */
function isPlausible(t) {
    if (Math.hypot(t[2], t[5]) > MAX_SHIFT) return false;
    const sum = (t[0] ** 2 + t[1] ** 2 + t[3] ** 2 + t[4] ** 2) / 2;
    const det = t[0] * t[4] - t[1] * t[3];
    const spread = Math.sqrt(Math.max(0, sum * sum - det * det));
    return det > 0 && sum + spread < MAX_STRETCH ** 2 && sum - spread > 1 / MAX_STRETCH ** 2;
}

const fineCount = discs[FINE].count;
const identity = [1, 0, 0, 0, 1, 0];

let lastCap = null;
/** Print of a cap in full detail, without lighting */
function structure(cap) {
    if (lastCap !== cap) removeLighting(warp(cap.fine, FINE, identity, scratch[FINE].a), FINE);
    lastCap = cap;
    return scratch[FINE].a;
}

function summedArea(values, table) {
    const { index } = discs[FINE];
    const line = FINE + 1;
    table.fill(0);
    for (let i = 0; i < fineCount; i++) table[(Math.floor(index[i] / FINE) + 1) * line + index[i] % FINE + 1] = values[i];
    for (let y = 1; y <= FINE; y++) {
        let sum = 0;
        for (let x = 1; x <= FINE; x++) {
            sum += table[y * line + x];
            table[y * line + x] = table[(y - 1) * line + x] + sum;
        }
    }
    return table;
}

const windowSum = (table, x, y) => {
    const line = FINE + 1;
    return table[(y + WINDOW) * line + x + WINDOW] - table[y * line + x + WINDOW] - table[(y + WINDOW) * line + x] + table[y * line + x];
};
/** Sum over the square around a pixel, cut off at the image border */
function boxSum(table, x, y, reach) {
    const line = FINE + 1;
    const left = Math.max(0, x - reach), top = Math.max(0, y - reach);
    const right = Math.min(FINE, x + reach + 1), bottom = Math.min(FINE, y + reach + 1);
    return table[bottom * line + right] - table[top * line + right] - table[bottom * line + left] + table[top * line + left];
}
const tables = [0, 1, 2, 3].map(() => new Float64Array((FINE + 1) ** 2));
const windows = (() => {
    const ones = summedArea(new Float32Array(fineCount).fill(1), tables[0]);
    const list = [];
    for (let y = 0; y + WINDOW <= FINE; y += WINDOW_STEP) {
        for (let x = 0; x + WINDOW <= FINE; x += WINDOW_STEP) {
            const pixels = windowSum(ones, x, y);
            if (pixels >= WINDOW * WINDOW / 2) list.push({ x, y, pixels });
        }
    }
    return list;
})();
const maps = [0, 1, 2].map(() => new Float32Array(fineCount));
const plane = new Float32Array(fineCount);
const detailA = new Float32Array(fineCount * CHANNELS);
const detailB = new Float32Array(fineCount * CHANNELS);

/** The print on a cap: without noise (small mean) and without highlights and shades (large mean) */
function printDetail(values, seen, used, out) {
    const { index } = discs[FINE];
    for (let c = 0; c < CHANNELS; c++) {
        for (let i = 0; i < fineCount; i++) plane[i] = seen[i] ? values[i * CHANNELS + c] : 0;
        const table = summedArea(plane, tables[1]);
        for (let i = 0; i < fineCount; i++) {
            const x = index[i] % FINE, y = Math.floor(index[i] / FINE);
            out[i * CHANNELS + c] = seen[i] ? boxSum(table, x, y, 1) / boxSum(used, x, y, 1) -
                boxSum(table, x, y, SHADE_REACH) / boxSum(used, x, y, SHADE_REACH) : 0;
        }
    }
    return out;
}

/** Tables with the sums of a * a, a * b and b * b over the given channels */
function productTables(a, b, gain, first, last) {
    for (const map of maps) map.fill(0);
    for (let c = first; c <= last; c++) {
        for (let i = 0; i < fineCount; i++) {
            const va = a[i * CHANNELS + c], vb = b[i * CHANNELS + c] * gain[c];
            maps[0][i] += va * va;
            maps[1][i] += va * vb;
            maps[2][i] += vb * vb;
        }
    }
    return maps.map((map, k) => summedArea(map, tables[k + 1]));
}

/** The point halfway between the centres of two aligned caps, on the first one, in case one of them is off */
function middleOf(t) {
    const det = t[0] * t[4] - t[1] * t[3];
    return [(t[1] * t[5] - t[4] * t[2]) / det / 2, (t[3] * t[2] - t[0] * t[5]) / det / 2];
}

// Overlapping areas of a cap that are also judged on their own: how many, their distance from the centre and their
// radius, in radii of the cap, and the print contrast below which an area says nothing
const AREAS = 12;
const AREA_DISTANCE = 0.5;
const AREA_RADIUS = 0.5;
const AREA_PRINT = 12;
const MIN_AREA_WINDOWS = 6;
// Numbers of the windows in each area
const areas = Array.from({ length: AREAS }, (_, k) => {
    const x = AREA_DISTANCE * Math.cos(2 * Math.PI * k / AREAS), y = AREA_DISTANCE * Math.sin(2 * Math.PI * k / AREAS);
    const inRadii = start => 2 * (start + WINDOW / 2) / FINE - 1;
    return windows.flatMap((window, i) => Math.hypot(inRadii(window.x) - x, inRadii(window.y) - y) <= AREA_RADIUS ? [i] : []);
});

const seenByBoth = new Uint8Array(fineCount);

/**
 * How well the print of two aligned caps agrees
 * @returns {{agreement: number, weakest: number, foreign: number}} agreement: average over the windows, 1 for equal and
 *   about 0 for unrelated print, stronger print counts more; weakest: the same for the area that agrees least; foreign:
 *   share of the windows with print in a hue only one cap has
 */
function comparePrint(a, b, t) {
    const { count, u, v } = discs[FINE];
    const [mx, my] = middleOf(t);
    for (let i = 0; i < count; i++) seenByBoth[i] = (u[i] - mx) ** 2 + (v[i] - my) ** 2 <= DISC * DISC ? 1 : 0;
    const used = summedArea(seenByBoth, tables[0]);
    printDetail(structure(a), seenByBoth, used, detailA);
    printDetail(removeLighting(warp(b.fine, FINE, t, scratch[FINE].b), FINE), seenByBoth, used, detailB);
    const gain = contrast(detailA, detailB);

    const noise = NOISE * NOISE;
    const seen = windows.map(({ x, y, pixels }) => ({ x, y, pixels, count: windowSum(used, x, y) }));
    // Hue alone tells most where shiny metal changes from dark to bright; reflections, though, have no hue of their own
    const measure = (first, last) => {
        const [aa, ab, bb] = productTables(detailA, detailB, gain, first, last);
        return seen.map(({ x, y, count }) => {
            const powerA = windowSum(aa, x, y) / count, powerB = windowSum(bb, x, y) / count;
            const common = windowSum(ab, x, y) / count;
            return {
                power: Math.max(powerA, powerB), difference: powerA + powerB - 2 * common,
                likeness: common / Math.sqrt((powerA + noise) * (powerB + noise))
            };
        });
    };
    const all = measure(0, 2);
    const hues = measure(1, 2);
    const strength = all.map(({ power }) => Math.sqrt(power));
    const likeness = all.map((one, i) => hues[i].power > CLEAR_HUE ** 2 ? Math.max(one.likeness, hues[i].likeness) : one.likeness);
    let sum = 0, weights = 0, foreign = 0, compared = 0;
    seen.forEach(({ pixels, count }, i) => {
        if (count < pixels * MIN_SEEN) return;
        sum += strength[i] * likeness[i];
        weights += strength[i];
        if (count < pixels * 0.6) return;
        compared++;
        if (hues[i].difference > OTHER_PRINT ** 2 && hues[i].likeness < MAX_LIKENESS) foreign++;
    });
    let weakest = 1;
    for (const area of areas) {
        const inside = area.filter(i => seen[i].count >= seen[i].pixels * 0.6);
        const print = inside.reduce((total, i) => total + strength[i], 0);
        if (inside.length < MIN_AREA_WINDOWS || print < inside.length * AREA_PRINT) continue;
        weakest = Math.min(weakest, inside.reduce((total, i) => total + strength[i] * likeness[i], 0) / print);
    }
    return { agreement: weights ? sum / weights : 0, weakest, foreign: foreign / Math.max(1, compared) };
}

// Points at which the rims are compared, in radii
const RIM_RADII = [0.88, 0.92, 0.96];
const RIM_DIRECTIONS = 96;

/** Difference in lightness and hue of the rims, each compared to the average of its cap */
function rimDifference(a, b, t) {
    const [mx, my] = middleOf(t);
    const values = [0, 1, 2, 3, 4, 5].map(() => []);
    const pixel = [0, 0, 0];
    const read = (image, x, y) => sample(image, FINE, FINE / 2 * (1 + x) - 0.5, FINE / 2 * (1 + y) - 0.5, pixel, 0);
    for (let k = 0; k < RIM_DIRECTIONS; k++) {
        const cos = Math.cos(2 * Math.PI * k / RIM_DIRECTIONS), sin = Math.sin(2 * Math.PI * k / RIM_DIRECTIONS);
        for (const radius of RIM_RADII) {
            const u = mx + radius * cos, v = my + radius * sin;
            const x = t[0] * u + t[1] * v + t[2], y = t[3] * u + t[4] * v + t[5];
            if (Math.max(Math.abs(u), Math.abs(v), Math.abs(x), Math.abs(y)) > 0.97) continue;
            read(a.fine, u, v);
            for (let c = 0; c < CHANNELS; c++) values[c].push(pixel[c] - a.hue[c]);
            read(b.fine, x, y);
            for (let c = 0; c < CHANNELS; c++) values[CHANNELS + c].push(pixel[c] - b.hue[c]);
        }
    }
    const mean = list => list.reduce((sum, value) => sum + value, 0) / Math.max(1, list.length);
    const median = list => list.sort((p, q) => p - q)[list.length >> 1] ?? 0;
    return {
        light: Math.abs(median(values[0]) - median(values[3])),
        hue: Math.hypot(mean(values[1]) - mean(values[4]), mean(values[2]) - mean(values[5]))
    };
}

/** Lay cap b over cap a and compare them */
function overlay(a, b) {
    const target = a.coarseStructure;
    slopes(b.coarse, COARSE, scratch[COARSE].slopeX, scratch[COARSE].slopeY);
    const improve = (starts, steps) => starts.map(({ t, start }) =>
        ({ t, start, error: refine(target, b.coarse, COARSE, t, steps, SIMILARITY) })).sort((p, q) => p.error - q.error);
    const starts = improve(improve(likelyStarts(a, b).map(start => ({ t: start.slice(), start })), 2).slice(0, STARTS / 2), 4);
    // Several starts can lead to the same alignment
    const finalists = [];
    for (const start of starts) {
        const isNew = finalists.every(({ t }) => Math.hypot(t[0] - start.t[0], t[3] - start.t[3]) > 0.1);
        if (isNew && finalists.length < FINALISTS) finalists.push(start);
    }
    const print = target.reduce((sum, value) => sum + value * value, 0) / target.length;
    if (finalists[0].error > MAX_LEFT_OVER * print) return { agreement: 0, weakest: 0, foreign: 0, rim: { light: 0, hue: 0 }, size: 0 };

    slopes(b.fine, FINE, scratch[FINE].slopeX, scratch[FINE].slopeY);
    let best = null;
    for (const { t, start } of finalists) {
        refine(target, b.coarse, COARSE, t, 3, AFFINE);
        refine(structure(a), b.fine, FINE, t, 2, AFFINE);
        if (!isPlausible(t)) t.splice(0, 6, ...start);
        const compared = comparePrint(a, b, t);
        if (!best || compared.agreement > best.agreement) best = { ...compared, t };
    }
    const { t } = best;
    // The same artwork can come in another size on another cap, with something printed around it
    return { ...best, rim: rimDifference(a, b, t), size: Math.abs(Math.log(t[0] * t[4] - t[1] * t[3])) / 2 };
}

function toLab(rgb) {
    const [r, g, b] = rgb.map(value => {
        const s = Math.max(0, Math.min(1, value / 255));
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    const f = value => value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116;
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
    const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// Largest differences between two pictures of the same cap
const LIMITS = { print: 0.5, area: 0.15, foreign: 0.09, rimHue: 28, hue: 60, size: 0.13 };
// Caps of one brand can share all but one part. Light and shade alone leave this much agreement in every area.
const FAIR_AREA = 0.55;
// Rims differ in lightness when light falls on them from the side; only what goes beyond counts
const RIM_SHADE = 25;
const RIM_LIGHT = 24;
// Print contrast below which a cap counts as plain, and below which its color must fit better: where there is hardly
// any print, highlights in the same place can look like equal print
const PLAIN_INK = 1.5;
const FAINT_INK = 3;
const FAINT_HUE = 25;
// Plain caps offer nothing but their color, so it must fit well
const PLAIN_LIMITS = { chroma: 3, lightness: 8 };
// Caps with fewer pixels across than this can't be told apart with certainty
const MIN_SIDE = 32;
// How many times the limit is certainly another cap
const CERTAINLY_DIFFERENT = 1.6;

/**
 * Compare two caps
 * @param {Object} a - Result of describeCap
 * @param {Object} b - Result of describeCap
 * @param {Object} [options]
 * @param {boolean} [options.samePhoto] - Whether both come from the same photo, so that colors are comparable
 * @returns {{result: string, score: number, difference: number}} result: SAME, UNSURE or DIFFERENT; difference: 0 for
 *   identical images, 1 at the limit of SAME; score: the same from 1 down to 0, at least 0.5 for SAME
 */
export function compareCaps(a, b, { samePhoto = false } = {}) {
    let difference;
    if (Math.max(a.ink, b.ink) < PLAIN_INK) {
        const [p, q] = [a.color, b.color].map(toLab);
        difference = Math.max(Math.hypot(p[1] - q[1], p[2] - q[2]) / PLAIN_LIMITS.chroma, Math.abs(p[0] - q[0]) / PLAIN_LIMITS.lightness);
        // Without print, the light in another photo leaves nothing to rely on
        if (!samePhoto) difference = Math.max(difference, 1.01);
    } else {
        const { agreement, weakest, foreign, rim, size } = overlay(a, b);
        difference = Math.hypot(
            (1 - agreement) / LIMITS.print, Math.max(0, FAIR_AREA - weakest) / LIMITS.area, foreign / LIMITS.foreign, size / LIMITS.size,
            rim.hue / LIMITS.rimHue, Math.max(0, rim.light - RIM_SHADE) / RIM_LIGHT,
            Math.hypot(a.hue[1] - b.hue[1], a.hue[2] - b.hue[2]) / (Math.min(a.ink, b.ink) < FAINT_INK ? FAINT_HUE : LIMITS.hue)
        );
    }
    if (Math.min(a.side, b.side) < MIN_SIDE) difference = Math.max(difference, 1.01);
    return { ...rateDifference(difference), difference };
}

/**
 * What a difference means
 * @param {number} difference - From compareCaps, or the average of several
 * @returns {{result: string, score: number}} As for compareCaps
 */
export function rateDifference(difference) {
    return {
        result: difference <= 1 ? SAME : difference <= CERTAINLY_DIFFERENT ? UNSURE : DIFFERENT,
        score: 1 / (1 + difference)
    };
}
