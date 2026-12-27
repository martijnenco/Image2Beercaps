// Tells whether two round cap images show the same design, at any rotation. No DOM access.
//
// 1. Both caps are sampled on a coarse polar grid (rings x directions), where a rotation is only a shift.
//    That gives the most likely angles quickly, enough to pick candidates from a large library.
// 2. For a candidate, the second cap is laid exactly over the first one: angle, centre, size and a slight squash
//    are refined, and brightness, contrast, color cast and lighting gradients are evened out.
// 3. What still differs is judged per small window, so that a different word counts even if the rest is equal.

/** Results of compareCaps */
export const SAME = 'same';
export const UNSURE = 'unsure';
export const DIFFERENT = 'different';

// Side of the images that are compared, and of the half-size copy used to find the alignment
const FINE = 96;
const COARSE = FINE / 2;
// Part of the radius that is compared. Outside, a cap bends down to its crimped edge, which looks different from
// every angle and shows light and shadow rather than artwork.
const DISC = 0.76;

const RINGS = 7;
const DIRECTIONS = 64;
const HARMONICS = 16;
const CHANNELS = 3;
// Start angles that are refined
const STARTS = 6;
// Where the middle of the other cap may be, in radii: crops of raised caps are often not centred on the print
const CENTRES = [[0, 0]];
for (const [distance, points] of [[0.13, 6], [0.26, 10]]) {
    for (let i = 0; i < points; i++) {
        CENTRES.push([distance * Math.cos(2 * Math.PI * i / points), distance * Math.sin(2 * Math.PI * i / points)]);
    }
}
// Weight of the color in coarseDistance
const COARSE_COLOR = 0.6;
// The best ones that are compared in full
const FINALISTS = 2;

// Images less sharp than the other one: blur (sigma in px of the fine image) tried on the sharper one
const EXTRA_BLUR = [0, 0.9, 1.5, 2.3];

// How strongly matchBlur keeps an image as it is
const FILTER_INERTIA = 0.003;

// Largest accepted alignment: shift as part of the radius, stretch factor in any direction
const MAX_SHIFT = 0.36;
const MAX_STRETCH = 1.3;

// Windows in which the artwork must agree
const WINDOW = 12;
const WINDOW_STEP = 4;
// Part of a window that must show both caps
const MIN_SEEN = 0.4;
// How far a window may be off, in px of the fine image
const WINDOW_SLACK = 1;
const WINDOW_SHIFTS = [];
for (let y = -WINDOW_SLACK; y <= WINDOW_SLACK; y++) {
    for (let x = -WINDOW_SLACK; x <= WINDOW_SLACK; x++) if (x || y) WINDOW_SHIFTS.push([x, y]);
}
WINDOW_SHIFTS.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
// Expected difference between two pictures of the same cap (levels), besides the measured noise
const BASE_NOISE = 1.2;
// Part of the contrast that may differ
const EXPECTED_MISFIT = 0.04;
// Lighter and darker areas wider than this (px to each side) are taken as highlights and shades
const SHADE_REACH = 4;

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

/** Resize the largest centred square of an RGBA image to size x size x RGB */
function resample({ data, width, height }, size) {
    const side = Math.min(width, height);
    const left = (width - side) / 2;
    const top = (height - side) / 2;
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

// A reflection: one compact, almost white spot of at most this part of the disc
const GLARE_LEVEL = 165;
const MAX_GLARE = 0.09;

/**
 * Find a reflection on a cap. Print can look the same, so it is only used to explain a difference.
 * @returns {Float32Array|null} 1 per pixel of the fine image that shows the reflection or its soft edge
 */
function findGlare(fine, color) {
    const { index, count } = discs[FINE];
    const level = Math.max(GLARE_LEVEL, Math.min(...color) + 35);
    const bright = new Uint8Array(FINE * FINE);
    for (const i of index) {
        const p = i * CHANNELS;
        if (Math.min(fine[p], fine[p + 1], fine[p + 2]) >= level) bright[i] = 1;
    }
    // Thin print disappears when only the inner pixels are kept
    const inner = new Uint8Array(FINE * FINE);
    for (const i of index) {
        let all = 1;
        for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) all &= bright[i + y * FINE + x];
        inner[i] = all;
    }
    let spot = null;
    for (const first of index) {
        if (!inner[first]) continue;
        const stack = [first];
        const found = [];
        inner[first] = 0;
        while (stack.length) {
            const i = stack.pop();
            found.push(i);
            for (const next of [i - 1, i + 1, i - FINE, i + FINE]) {
                if (inner[next]) {
                    inner[next] = 0;
                    stack.push(next);
                }
            }
        }
        if (!spot || found.length > spot.length) spot = found;
    }
    if (!spot) return null;
    let cx = 0, cy = 0;
    for (const i of spot) {
        cx += i % FINE / spot.length;
        cy += Math.floor(i / FINE) / spot.length;
    }
    // Radius of a round spot of this size, plus what was cut off above
    const radius = Math.sqrt(spot.length / Math.PI) + 3;
    const reach = Math.max(...spot.map(i => Math.hypot(i % FINE - cx, Math.floor(i / FINE) - cy))) + 3;
    if (Math.PI * radius * radius > MAX_GLARE * count || reach > radius * 1.5 + 1) return null;
    const mask = new Float32Array(FINE * FINE);
    for (const i of index) {
        if (Math.hypot(i % FINE - cx, Math.floor(i / FINE) - cy) <= reach * 1.25 + 3) mask[i] = 1;
    }
    return mask;
}

/** Horizontal and vertical slope of an image, per pixel */
function slopes(image, size) {
    const x = new Float32Array(image.length);
    const y = new Float32Array(image.length);
    const line = size * CHANNELS;
    for (let row = 1; row < size - 1; row++) {
        for (let p = row * line + CHANNELS; p < (row + 1) * line - CHANNELS; p++) {
            x[p] = (image[p + CHANNELS] - image[p - CHANNELS]) / 2;
            y[p] = (image[p + line] - image[p - line]) / 2;
        }
    }
    return { x, y };
}

/** How strong the print on a cap is, apart from highlights and shades */
function printContrast(coarseStructure) {
    const { index, count } = discs[COARSE];
    const smooth = new Float32Array(COARSE * COARSE * CHANNELS);
    index.forEach((p, i) => {
        for (let c = 0; c < CHANNELS; c++) smooth[p * CHANNELS + c] = coarseStructure[i * CHANNELS + c];
    });
    const shade = blur(smooth, COARSE, 5);
    let sum = 0;
    for (const p of index) for (let c = 0; c < CHANNELS; c++) sum += (smooth[p * CHANNELS + c] - shade[p * CHANNELS + c]) ** 2;
    return Math.sqrt(sum / count / CHANNELS);
}

/**
 * How blurred the clearest edges of a cap are: their height divided by their slope, about 1 for a sharp image and
 * 2 where small print can't be read. Infinity if there are hardly any edges.
 */
function edgeWidth(fine, glare) {
    const { index } = discs[FINE];
    const line = FINE * CHANNELS;
    const grey = p => fine[p] + fine[p + 1] + fine[p + 2];
    const edges = [];
    for (const i of index) {
        if (glare?.[i]) continue;
        const p = i * CHANNELS;
        const slope = Math.hypot(grey(p + CHANNELS) - grey(p - CHANNELS), grey(p + line) - grey(p - line)) / 2;
        if (slope >= 9) edges.push({ p, slope });
    }
    edges.sort((a, b) => b.slope - a.slope);
    const widths = [];
    for (let k = 0; k < edges.length && k < index.length * 0.08; k += 2) {
        const { p, slope } = edges[k];
        let low = Infinity, high = -Infinity;
        for (let y = -4; y <= 4; y++) {
            for (let x = -4; x <= 4; x++) {
                const value = grey(p + y * line + x * CHANNELS);
                low = Math.min(low, value);
                high = Math.max(high, value);
            }
        }
        widths.push((high - low) / slope / 2.507);
    }
    return widths.length < 8 ? Infinity : widths.sort((a, b) => a - b)[widths.length >> 1];
}

/**
 * Prepare a cap image for comparing. The cap should fill the image; a few percent off is fine.
 * @param {ImageData} image - {data, width, height} of any size; of a non-square image, the centre is used
 * @param {number} [side] - Size of the original in px, if image was made from a larger or smaller one
 * @returns {Object} Description for compareCaps, about 0.5 MB; see summarizeCap for keeping many
 */
export function describeCap(image, side = Math.min(image.width, image.height)) {
    const raw = resample(image, FINE);
    const fine = blur(raw, FINE, 0.8);
    const { index, count } = discs[FINE];
    // Median, so that a reflection or print does not change the color much
    const color = [0, 1, 2].map(c => {
        const values = Float32Array.from(index, i => fine[i * CHANNELS + c]).sort();
        return (values[count * 0.35 | 0] + values[count >> 1] + values[count * 0.65 | 0]) / 3;
    });
    // Without the reflection, so that it doesn't mislead the search for the angle
    const glare = findGlare(fine, color);
    const calm = fine.slice();
    if (glare) for (const i of index) if (glare[i]) for (let c = 0; c < CHANNELS; c++) calm[i * CHANNELS + c] = color[c];
    const coarse = blur(halve(calm, FINE), COARSE, 0.8);
    const coarseStructure = removeLighting(warp(coarse, COARSE, identity, new Float32Array(discs[COARSE].count * CHANNELS)), COARSE);
    const print = new Float32Array(coarse.length);
    const ink = printContrast(coarseStructure);
    discs[COARSE].index.forEach((p, i) => {
        for (let c = 0; c < CHANNELS; c++) print[p * CHANNELS + c] = coarseStructure[i * CHANNELS + c];
    });

    // Noise: typical difference to the neighbours in the calmest part of the cap
    const rough = [];
    for (let k = 0; k < count; k += 3) {
        const i = index[k] * CHANNELS;
        let sum = 0;
        for (let c = 0; c < CHANNELS; c++) {
            const d = fine[i + c] - (fine[i + c - 3] + fine[i + c + 3] + fine[i + c - 3 * FINE] + fine[i + c + 3 * FINE]) / 4;
            sum += d * d;
        }
        rough.push(sum / CHANNELS);
    }
    rough.sort((a, b) => a - b);
    const noise = Math.sqrt(rough[rough.length * 0.3 | 0]) * 2;

    return {
        side, raw, fine, blurred: [calm], fineSlopes: slopes(calm, FINE), coarse, coarseSlopes: slopes(coarse, COARSE),
        coarseStructure, ink, color, noise, glare, edgeWidth: edgeWidth(fine, glare), polar: polarFeatures(print, COARSE), print
    };
}

/**
 * The part of a description that coarseDistance needs plus a small image, about 35 KB
 * @param {Object} cap - Result of describeCap
 * @returns {Object}
 */
export function summarizeCap({ side, raw, color, polar }) {
    const data = new Uint8ClampedArray(FINE * FINE * 4).fill(255);
    for (let i = 0; i < FINE * FINE; i++) for (let c = 0; c < CHANNELS; c++) data[i * 4 + c] = raw[i * CHANNELS + c];
    return { side, color, polar, image: { data, width: FINE, height: FINE } };
}

/**
 * Get the full description back from a summary
 * @param {Object} summary - Result of summarizeCap
 * @returns {Object}
 */
export function restoreCap({ image, side }) {
    return describeCap(image, side);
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
 * @returns {number} Root mean square difference in color levels at the best angle
 */
export function coarseDistance(a, b) {
    correlate(a.polar, b.polar, turnScores, false);
    const structure = a.polar.energy + b.polar.energy - 2 * Math.max(...turnScores);
    const d = a.color.map((value, c) => value - b.color[c]);
    const grey = (d[0] + d[1] + d[2]) / CHANNELS;
    // Lightness depends most on the photo, so it counts less
    const color = d.reduce((sum, value) => sum + (value - grey) ** 2, 0) + grey * grey * CHANNELS * 0.15;
    return Math.sqrt(Math.max(0, structure + color * COARSE_COLOR) / CHANNELS);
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
        for (let turn = 0; turn < DIRECTIONS; turn++) {
            const before = turnScores[(turn + DIRECTIONS - 1) % DIRECTIONS];
            const after = turnScores[(turn + 1) % DIRECTIONS];
            if (turnScores[turn] < before || turnScores[turn] <= after) continue;
            peaks.push({ turn, centre, distance: polar.sharpEnergy - 2 * turnScores[turn] });
        }
    });
    if (!peaks.length) return [identity.slice()];
    return peaks.sort((p, q) => p.distance - q.distance).slice(0, STARTS).map(({ turn, centre }) => {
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

/** Values of an image within the disc, laid over the other cap by the transform t = [xx, xy, x, yx, yy, y] */
function warp(image, size, t, out) {
    const { count, u, v } = discs[size];
    const half = size / 2;
    for (let i = 0; i < count; i++) {
        sample(image, size,
            half * (1 + t[0] * u[i] + t[1] * v[i] + t[2]) - 0.5,
            half * (1 + t[3] * u[i] + t[4] * v[i] + t[5]) - 0.5, out, i * CHANNELS);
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
    scratch[size] = { b: new Float32Array(length), dx: new Float32Array(length), dy: new Float32Array(length) };
}

// How the scale, turn and shift of a similarity change the 6 numbers of a transform
const SIMILARITY = [[1, 0, 0, 0, 1, 0], [0, -1, 0, 1, 0, 0], [0, 0, 1, 0, 0, 0], [0, 0, 0, 0, 0, 1]];
const AFFINE = [0, 1, 2, 3, 4, 5].map(i => [0, 1, 2, 3, 4, 5].map(k => k === i ? 1 : 0));

/**
 * Improve the alignment t with Gauss-Newton steps
 * @param {Array<Array<number>>} moves - Allowed changes of the transform: SIMILARITY or AFFINE
 * @returns {number} Mean squared difference before the last step (reflections count less)
 */
function refine(target, image, imageSlopes, size, t, steps, moves) {
    const { count, u, v } = discs[size];
    const { b, dx, dy } = scratch[size];
    let error = Infinity;
    for (let step = 0; step < steps; step++) {
        warp(image, size, t, b);
        warp(imageSlopes.x, size, t, dx);
        warp(imageSlopes.y, size, t, dy);
        removeLighting(b, size);
        const gain = contrast(target, b);

        // Differences far above the usual (reflections) count less
        let usual = 0;
        for (let k = 0; k < b.length; k++) usual += (target[k] - gain[k % CHANNELS] * b[k]) ** 2;
        const limit = Math.max(1500, 4 * usual / count);

        // Sums of slope products times 1, u, v, u*u, u*v, v*v
        const xx = [0, 0, 0, 0, 0, 0], xy = [0, 0, 0, 0, 0, 0], yy = [0, 0, 0, 0, 0, 0];
        const right = [0, 0, 0, 0, 0, 0];
        let sum = 0, weights = 0;
        for (let i = step % 2; i < count; i += 2) { // Every other pixel is enough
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
            const terms = [weight, wu, wv, wu * u[i], wu * v[i], wv * v[i]];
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

function blurred(cap, level) {
    return cap.blurred[level] ??= blur(cap.blurred[0], FINE, EXTRA_BLUR[level]);
}

const fineCount = discs[FINE].count;
const identity = [1, 0, 0, 0, 1, 0];

function structure(cap, level) {
    cap.structure ??= [];
    return cap.structure[level] ??= removeLighting(warp(blurred(cap, level), FINE, identity, new Float32Array(fineCount * CHANNELS)), FINE);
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
            if (pixels >= WINDOW * WINDOW * 0.7) list.push({ x, y, pixels });
        }
    }
    return list;
})();
// Detail of both caps per pixel and channel, and the pixels that count, for worstWindow
const planes = [0, 1].map(() => new Float32Array(FINE * FINE * CHANNELS));
const inPlay = new Uint8Array(FINE * FINE);
const maps = [0, 1, 2].map(() => new Float32Array(fineCount));

/** Share of the artwork that differs between two aligned caps, 0 = none, about 1 = unrelated */
function misfit(a, b, noise, skip) {
    const gain = contrast(a, b);
    let residuals = 0, prints = 0, used = 0;
    for (let i = 0; i < fineCount; i++) {
        if (skip[i]) continue;
        used++;
        for (let c = 0; c < CHANNELS; c++) {
            const va = a[i * CHANNELS + c];
            const vb = b[i * CHANNELS + c] * gain[c];
            residuals += (va - vb) ** 2;
            prints += va * va + vb * vb;
        }
    }
    return residuals / (prints + 2 * CHANNELS * noise * noise * used + 1);
}

/**
 * Difference between two aligned caps in the worst window, compared to what may be expected there
 * @param {Uint8Array} skip - 1 per disc pixel that must not count
 */
function worstWindow(a, b, noise, skip) {
    const gain = contrast(a, b);
    const { index } = discs[FINE];
    const used = summedArea(skip.map(value => 1 - value), tables[0]);
    const products = maps;
    for (const map of products) map.fill(0);
    const detail = new Float32Array(fineCount);
    for (const plane of planes) plane.fill(0);
    inPlay.fill(0);
    for (let i = 0; i < fineCount; i++) inPlay[index[i]] = 1 - skip[i];
    for (let c = 0; c < CHANNELS; c++) {
        [a, b].forEach((values, k) => {
            for (let i = 0; i < fineCount; i++) detail[i] = skip[i] ? 0 : values[i * CHANNELS + c] * (k ? gain[c] : 1);
            const table = summedArea(detail, tables[1]);
            for (let i = 0; i < fineCount; i++) {
                if (skip[i]) continue;
                const x = index[i] % FINE, y = Math.floor(index[i] / FINE);
                // Averages out noise with the small mean, and highlights and shades with the large one
                planes[k][index[i] * CHANNELS + c] = boxSum(table, x, y, 1) / boxSum(used, x, y, 1) -
                    boxSum(table, x, y, SHADE_REACH) / boxSum(used, x, y, SHADE_REACH);
            }
        });
        for (let i = 0; i < fineCount; i++) {
            const va = planes[0][index[i] * CHANNELS + c], vb = planes[1][index[i] * CHANNELS + c];
            products[0][i] += va * va;
            products[1][i] += va * vb;
            products[2][i] += vb * vb;
        }
    }
    const [aa, ab, bb] = products.map((map, k) => summedArea(map, tables[k + 1]));
    const differences = windows.filter(({ x, y, pixels }) => windowSum(used, x, y) > pixels * MIN_SEEN).map(({ x, y }) => ({
        x, y,
        ratio: windowDifference(windowSum(aa, x, y), windowSum(ab, x, y), windowSum(bb, x, y), windowSum(used, x, y), noise)
    })).sort((p, q) => q.ratio - p.ratio);
    let worst = 0;
    for (const { x, y, ratio } of differences) {
        if (ratio <= worst) break;
        worst = Math.max(worst, shiftedDifference(x, y, ratio, noise, worst));
    }
    return worst;
}

/** What differs in a window, from the sums of a * a, a * b and b * b over its pixels */
function windowDifference(aa, ab, bb, pixels, noise) {
    const expected = pixels * CHANNELS * noise * noise;
    // Highlights and shades change the contrast locally
    const gain = Math.max(0.7, Math.min(1.4, (ab + expected) / (bb + expected)));
    const residual = aa - 2 * gain * ab + gain * gain * bb;
    // Print never fits perfectly: edges are always a bit off
    return residual / (expected + (aa + bb) * EXPECTED_MISFIT + pixels);
}

/**
 * Smallest difference when the window is moved a little on the second cap: near the edge the print bends down the
 * side of the cap, so no single transform fits everywhere
 * @param {number} difference - Without moving it
 * @param {number} enough - Stop at this difference
 */
function shiftedDifference(x, y, difference, noise, enough) {
    const [a, b] = planes;
    for (const [right, down] of WINDOW_SHIFTS) {
        if (difference <= enough) break;
        const offset = down * FINE + right;
        let aa = 0, ab = 0, bb = 0, pixels = 0, all = 0;
        for (let row = y; row < y + WINDOW; row++) {
            for (let i = row * FINE + x; i < row * FINE + x + WINDOW; i++) {
                all += inPlay[i];
                if (!inPlay[i] || !inPlay[i + offset]) continue;
                pixels++;
                for (let p = i * CHANNELS, q = (i + offset) * CHANNELS, end = p + CHANNELS; p < end; p++, q++) {
                    aa += a[p] * a[p];
                    ab += a[p] * b[q];
                    bb += b[q] * b[q];
                }
            }
        }
        if (pixels > all * 0.75) difference = Math.min(difference, windowDifference(aa, ab, bb, pixels, noise));
    }
    return difference;
}

/** Lightness and color difference of the caps as a whole, about 1 per just noticeable step */
function colorDifference(a, b) {
    const [p, q] = [a.color, b.color].map(toLab);
    return { lightness: Math.abs(p[0] - q[0]), chroma: Math.hypot(p[1] - q[1], p[2] - q[2]) };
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

// Largest differences between two pictures of the same cap. Between photos, colors differ much more. A cap with
// hardly any print offers little to compare, so its color must fit better and nothing may look like print.
const LIMITS = {
    samePhoto: { chroma: 6, lightness: 14, ink: 1.35 },
    samePhotoPlain: { chroma: 3, lightness: 8, ink: 1.3 },
    otherPhoto: { chroma: 14, lightness: 20, ink: 1.6 },
    otherPhotoPlain: { chroma: 5, lightness: 10, ink: 1.3 }
};
// Largest difference in the print. Blur hides small print, so what is left of a difference counts more.
const PRINT_LIMIT = { sharp: 1.2, blurred: 0.6, plain: 0.5 };
// Edge widths up to which a cap counts as sharp, and from which as blurred
const SHARP_EDGE = 1.6;
const BLURRED_EDGE = 1.9;
// Difference in the print that is certainly another cap
const OTHER_PRINT = 4.4;
// Print contrast below which a cap counts as plain
const PLAIN_INK = 9;
// Caps with fewer pixels across than this can't be told apart with certainty
const MIN_SIDE = 32;
// How many times the limit is certainly another cap
const CERTAINLY_DIFFERENT = 4;

/**
 * Compare two caps
 * @param {Object} a - Result of describeCap
 * @param {Object} b - Result of describeCap
 * @param {Object} [options]
 * @param {boolean} [options.samePhoto] - Whether both come from the same photo, so that colors are comparable
 * @returns {{result: string, score: number}} result: SAME, UNSURE or DIFFERENT; score: 1 for identical images down to
 *   0, at least 0.5 for SAME and below 0.25 for DIFFERENT
 */
export function compareCaps(a, b, { samePhoto = false } = {}) {
    const plain = Math.min(a.ink, b.ink) < PLAIN_INK;
    const limits = LIMITS[(samePhoto ? 'samePhoto' : 'otherPhoto') + (plain ? 'Plain' : '')];
    const { chroma, lightness } = colorDifference(a, b);
    const ink = Math.log((Math.max(a.ink, b.ink) + 1) / (Math.min(a.ink, b.ink) + 1)) / Math.log(limits.ink);
    let difference = Math.max(chroma / limits.chroma, lightness / limits.lightness, ink);
    if (difference < CERTAINLY_DIFFERENT) {
        difference = Math.max(difference, rate(comparePrint(a, b), plain ? PRINT_LIMIT.plain : printLimit(a, b)));
    }
    if (Math.min(a.side, b.side) < MIN_SIDE) difference = Math.max(difference, 1.01);
    return {
        result: difference <= 1 ? SAME : difference <= CERTAINLY_DIFFERENT ? UNSURE : DIFFERENT,
        score: 1 / (1 + difference)
    };
}

/** How much the print of two pictures of the same cap may differ, by the less sharp one */
function printLimit(a, b) {
    const { sharp, blurred } = PRINT_LIMIT;
    const blur = (Math.max(a.edgeWidth, b.edgeWidth) - SHARP_EDGE) / (BLURRED_EDGE - SHARP_EDGE);
    return sharp + (blurred - sharp) * Math.max(0, Math.min(1, blur));
}

/** A difference in the print on the scale of compareCaps: 1 at the limit, CERTAINLY_DIFFERENT at OTHER_PRINT */
function rate(difference, limit) {
    if (difference <= limit) return difference / limit;
    return 1 + (CERTAINLY_DIFFERENT - 1) * (difference - limit) / (OTHER_PRINT - limit);
}

/** Lay two caps over each other and measure the difference in the print, see worstWindow */
function comparePrint(a, b) {
    const target = a.coarseStructure;
    const starts = likelyStarts(a, b).map(start => {
        const t = start.slice();
        return { t, start, error: refine(target, b.coarse, b.coarseSlopes, COARSE, t, 5, SIMILARITY) };
    }).sort((p, q) => p.error - q.error);
    // Several starts can lead to the same alignment
    const finalists = [];
    for (const start of starts) {
        const isNew = finalists.every(({ t }) => Math.hypot(t[0] - start.t[0], t[3] - start.t[3]) > 0.1);
        if (isNew && finalists.length < FINALISTS) finalists.push(start);
    }

    let best = null;
    for (const { t, start } of finalists) {
        refine(target, b.coarse, b.coarseSlopes, COARSE, t, 3, AFFINE);
        refine(structure(a, 0), b.blurred[0], b.fineSlopes, FINE, t, 2, AFFINE);
        if (!isPlausible(t)) t.splice(0, 6, ...start);
        const aligned = align(a, b, t);
        if (!best || aligned.misfit < best.misfit) best = aligned;
    }
    const { t } = best;
    const inverse = invert(t);
    const [first, second] = [isPrint(a, b, t) ? withPrint(a) : a, isPrint(b, a, inverse) ? withPrint(b) : b];
    return judge(first, second, first === a && second === b ? best : align(first, second, t));
}

/** The transform the other way round */
function invert([a, b, x, c, d, y]) {
    const det = a * d - b * c;
    return [d / det, -b / det, (b * y - d * x) / det, -c / det, a / det, (c * x - a * y) / det];
}

/** Whether what looks like a reflection on a cap is print: then the other cap, laid over it by t, is bright there too */
function isPrint(cap, other, t) {
    if (!cap.glare) return false;
    const { count, index, u, v } = discs[FINE];
    const pixel = new Float32Array(CHANNELS);
    let here = 0, there = 0, pixels = 0;
    for (let i = 0; i < count; i++) {
        if (!cap.glare[index[i]]) continue;
        sample(other.fine, FINE, FINE / 2 * (1 + t[0] * u[i] + t[1] * v[i] + t[2]) - 0.5,
            FINE / 2 * (1 + t[3] * u[i] + t[4] * v[i] + t[5]) - 0.5, pixel, 0);
        const p = index[i] * CHANNELS;
        here += Math.min(cap.fine[p], cap.fine[p + 1], cap.fine[p + 2]) - Math.min(...cap.color);
        there += Math.min(...pixel) - Math.min(...other.color);
        pixels++;
    }
    return there > here * 0.5;
}

/** The same cap, with the spot that looked like a reflection as print */
function withPrint(cap) {
    return cap.printed ??= { ...cap, blurred: [cap.fine], structure: undefined, glare: null };
}

/** Pixels of the disc that show the edge of the other cap, and those with a reflection on either cap */
function outOfPlay(a, b, t) {
    const { count, index, u, v } = discs[FINE];
    const edge = new Uint8Array(count);
    const glare = a.glare || b.glare ? new Uint8Array(count) : null;
    for (let i = 0; i < count; i++) {
        const x = t[0] * u[i] + t[1] * v[i] + t[2];
        const y = t[3] * u[i] + t[4] * v[i] + t[5];
        edge[i] = x * x + y * y > DISC * DISC ? 1 : 0;
        if (!glare) continue;
        const p = Math.floor((1 + y) * FINE / 2) * FINE + Math.floor((1 + x) * FINE / 2);
        glare[i] = edge[i] || a.glare?.[index[i]] || b.glare?.[p] ? 1 : 0;
    }
    return { edge, glare };
}

/** Cap b laid over the pixels of cap a, without lighting */
function lay(b, level, t) {
    return removeLighting(warp(blurred(b, level), FINE, t, new Float32Array(fineCount * CHANNELS)), FINE);
}

function align(a, b, t) {
    const { edge, glare } = outOfPlay(a, b, t);
    const laid = lay(b, 0, t);
    const noise = Math.hypot(BASE_NOISE, a.noise / 3, b.noise / 3);
    return { t, edge, glare, laid, noise, misfit: misfit(structure(a, 0), laid, noise, glare ?? edge) };
}

/**
 * Look at an alignment in detail
 * @returns {number} Difference in the worst window, see worstWindow
 */
function judge(a, b, { t, edge, glare, laid, noise }) {
    let pair = [structure(a, 0), laid];
    let smallest = misfit(...pair, noise, edge);
    // The blur that makes them most alike, on whichever is sharper
    for (let level = 1; level < EXTRA_BLUR.length; level++) {
        const options = [[structure(a, level), laid], [structure(a, 0), lay(b, level, t)]];
        const results = options.map(option => misfit(...option, noise, edge));
        const k = results[0] < results[1] ? 0 : 1;
        if (results[k] >= smallest) break;
        pair = options[k];
        smallest = results[k];
    }
    // In a photo taken at an angle, a cap is blurred more in one direction, which turns with the cap
    const [first, second] = pair;
    const options = [[first, matchBlur(first, second, glare ?? edge)], [matchBlur(second, first, glare ?? edge), second]];
    const results = options.map(option => misfit(...option, noise, edge));
    return worstWindow(...options[results[0] < results[1] ? 0 : 1], noise, glare ?? edge);
}

// The filter of matchBlur: pixel offsets it combines
const TAPS = [[0, 0]];
for (let y = -2; y <= 2; y++) {
    for (let x = -2; x <= 2; x++) if ((x || y) && Math.abs(x) + Math.abs(y) <= 2) TAPS.push([x, y]);
}
// Position in the disc's pixel list per tap and pixel; outside the disc, the pixel itself is used
const tapPixels = (() => {
    const { index } = discs[FINE];
    const place = new Int32Array(FINE * FINE).fill(-1);
    index.forEach((p, i) => { place[p] = i; });
    return TAPS.map(([x, y]) => Int32Array.from(index, (p, i) => place[p + y * FINE + x] < 0 ? i : place[p + y * FINE + x]));
})();

/**
 * Filter an image so that it is as sharp as another one in every direction. The filter spans only a few pixels:
 * enough for blur, but it can't turn one print into another.
 */
function matchBlur(target, values, skip) {
    const n = TAPS.length - 1; // The middle one follows from the others
    const gain = contrast(target, values);
    const m = new Float64Array(n * n);
    const rhs = new Float64Array(n);
    const tap = new Float64Array(n);
    let power = 0;
    for (let i = 0; i < fineCount; i += 2) {
        if (skip[i]) continue;
        for (let c = 0; c < CHANNELS; c++) {
            const value = values[i * CHANNELS + c];
            // Only differences to the neighbours: like blur, the filter keeps the level of an even area
            for (let k = 0; k < n; k++) tap[k] = values[tapPixels[k + 1][i] * CHANNELS + c] - value;
            const goal = target[i * CHANNELS + c] / gain[c] - value;
            power += value * value;
            for (let k = 0; k < n; k++) {
                rhs[k] += tap[k] * goal;
                for (let j = k; j < n; j++) m[k * n + j] += tap[k] * tap[j];
            }
        }
    }
    // Change as little as possible: without a clear gain the filter does nothing
    for (let k = 0; k < n; k++) {
        m[k * n + k] += power * FILTER_INERTIA + 1;
        for (let j = 0; j < k; j++) m[k * n + j] = m[j * n + k];
    }
    const weights = solve(m, rhs, n);
    if (!weights) return values;
    const middle = weights.reduce((rest, weight) => rest - weight, 1);
    const out = values.map(value => value * middle);
    for (let k = 0; k < n; k++) {
        for (let i = 0; i < fineCount; i++) {
            const from = tapPixels[k + 1][i] * CHANNELS;
            for (let c = 0; c < CHANNELS; c++) out[i * CHANNELS + c] += weights[k] * values[from + c];
        }
    }
    return out;
}
