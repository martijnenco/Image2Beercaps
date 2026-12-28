// Estimates how recognizable a mosaic is, compared with the original image and seen from a distance.
//
// Unlike pictureScore.js, which adds up errors, this can be compared between images: it is the share
// of the image's own shapes that is still there in the mosaic. An image without shapes has nothing
// that could survive, so it gets no score instead of a perfect one.
//
// Image and mosaic are drawn small, with a few pixels per cap, and blurred. What is compared are
// the differences to the surroundings (light/dark structure and outlines), not the tones themselves:
// those are adapted to the caps on purpose. The score then drops for images that depend on details
// too small for the caps, like small lettering or a crowd, and for blurry ones.
// All colors are OKLab, and lengths are in cap diameters.

import { cellCentre, mapToImage, mosaicSize, HEX_ROW_PITCH } from './geometry.js';
import { rgbToOklab } from './oklab.js';

const PIXELS_PER_CAP = 4;

// Blur (standard deviation) of the mosaic as seen from a distance. The image is blurred less,
// because outlines that the mosaic washes out are lost.
const MOSAIC_BLUR = 1;
const IMAGE_BLUR = 0.5;

// Blur that gives the surroundings
const SURROUNDINGS = 2;

// Images with less contrast (standard deviation of the blurred colors) have nothing to recognize
const MIN_CONTRAST = 0.012;
// With at least this much before blurring, the problem is not the contrast but how small everything is
const FINE_CONTRAST = 0.04;

// The mosaic is compared piece by piece (standard deviation of the pieces), so that mixed caps in an
// empty background don't count against a clear shape
const PIECE_SIZE = 1;

// Tiny details: anything narrower than this is lost if it is too close together, and the share of
// the image's contrast in it that lowers the score to 1/e
const TINY_DETAIL_SIZE = 1.5;
const TINY_DETAIL_LIMIT = 0.4;

// Shapes: lines and edges are averaged over this length along their direction. For large shapes
// almost all of their contrast is left, for small clutter little. At the lower share nothing can be
// recognized any more, from the upper one on it doesn't matter.
const LINE_LENGTH = 4;
const LINE_STEPS = 8;
const LINE_DIRECTIONS = 12;
const LINE_RANGE = [0.6, 0.85];

// Share of the image's contrast in its outlines from which on it counts as sharp. A blurry image
// is easy to copy, but there is not much to recognize; without any outlines this part of the score
// remains.
const SHARP_SHARE = 0.25;
// Sharpness is a matter of the whole image: in mosaics with more cells than this, the lengths for it
// grow with the mosaic
const SHARPNESS_CELLS = 850;
const BLURRY_FACTOR = 0.3;

// Blur of the image for looking at its lines and outlines
const LINE_BLUR = 0.35;

// Below this, the details are called too small
const MIN_DETAIL = 0.05;

// Cells without a cap
const EMPTY_COLOR = { r: 200, g: 200, b: 200 };

/** Lowest scores of the levels, best first */
const LEVELS = [
    { level: 'good', min: 0.7 },
    { level: 'fair', min: 0.35 },
    { level: 'poor', min: 0 }
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function dot(a, b) {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
    return sum / a.length;
}

function centred(values) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[i];
    const mean = sum / values.length;
    return values.map(value => value - mean);
}

/** Gaussian blur; near the border only the pixels inside count */
function blur(channel, width, height, sigma) {
    const reach = Math.ceil(3 * sigma);
    const kernel = Float64Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
    const pass = (source, length, lines, step, lineStep) => {
        const result = new Float64Array(source.length);
        for (let i = 0; i < length; i++) {
            const start = Math.max(0, i - reach);
            const end = Math.min(length - 1, i + reach);
            let weight = 0;
            for (let k = start; k <= end; k++) weight += kernel[k - i + reach];
            for (let line = 0; line < lines; line++) {
                let sum = 0;
                for (let k = start; k <= end; k++) sum += kernel[k - i + reach] * source[line * lineStep + k * step];
                result[line * lineStep + i * step] = sum / weight;
            }
        }
        return result;
    };
    return pass(pass(channel, width, height, 1, width), height, width, width, 1);
}

/** The part of the image that the mosaic covers, as OKLab channels */
function drawImage({ data, width: imageWidth, height: imageHeight }, { width: cols, height: rows, layout }, width, height) {
    const mapping = mapToImage({ cols, rows, layout }, imageWidth, imageHeight);
    const size = mapping.scale / PIXELS_PER_CAP;
    const range = (origin, i, limit) => {
        const start = clamp(Math.floor(origin + i * size), 0, limit - 1);
        return [start, clamp(Math.round(origin + (i + 1) * size), start + 1, limit)];
    };
    const channels = [0, 1, 2].map(() => new Float64Array(width * height));
    for (let y = 0; y < height; y++) {
        const [top, bottom] = range(mapping.originY, y, imageHeight);
        for (let x = 0; x < width; x++) {
            const [left, right] = range(mapping.originX, x, imageWidth);
            let r = 0, g = 0, b = 0;
            for (let v = top; v < bottom; v++) {
                for (let u = left; u < right; u++) {
                    const k = (v * imageWidth + u) * 4;
                    r += data[k];
                    g += data[k + 1];
                    b += data[k + 2];
                }
            }
            const count = (bottom - top) * (right - left);
            const lab = rgbToOklab({ r: r / count, g: g / count, b: b / count });
            channels[0][y * width + x] = lab.L;
            channels[1][y * width + x] = lab.a;
            channels[2][y * width + x] = lab.b;
        }
    }
    return channels;
}

/** The mosaic as OKLab channels: every pixel gets the color of the closest cap */
function drawMosaic(cellColors, { width: cols, height: rows, layout }, width, height) {
    const labs = cellColors.map(color => rgbToOklab(color ?? EMPTY_COLOR));
    const pitch = layout === 'hex' ? HEX_ROW_PITCH : 1;
    const channels = [0, 1, 2].map(() => new Float64Array(width * height));
    for (let py = 0; py < height; py++) {
        const y = (py + 0.5) / PIXELS_PER_CAP;
        const nearRow = Math.round((y - 0.5) / pitch);
        for (let px = 0; px < width; px++) {
            const x = (px + 0.5) / PIXELS_PER_CAP;
            let closest = Infinity;
            let cell = 0;
            for (let row = Math.max(0, nearRow - 1); row <= Math.min(rows - 1, nearRow + 1); row++) {
                const col = clamp(Math.round(x - cellCentre(row, 0, layout).x), 0, cols - 1);
                const centre = cellCentre(row, col, layout);
                const distance = Math.hypot(centre.x - x, centre.y - y);
                if (distance < closest) {
                    closest = distance;
                    cell = row * cols + col;
                }
            }
            const { L, a, b } = labs[cell];
            channels[0][py * width + px] = L;
            channels[1][py * width + px] = a;
            channels[2][py * width + px] = b;
        }
    }
    return channels;
}

/** Factors for the inputs whose weighted sum comes closest to the target (least squares) */
function fitFactors(inputs, target) {
    const size = inputs.length;
    // The small extra on the diagonal keeps channels without contrast from getting huge factors
    const rows = inputs.map((p, i) => [...inputs.map((q, k) => dot(p, q) + (i === k ? 1e-5 : 0)), dot(p, target)]);
    for (let i = 0; i < size; i++) {
        for (let k = i + 1; k < size; k++) {
            const factor = rows[k][i] / rows[i][i];
            for (let n = i; n <= size; n++) rows[k][n] -= factor * rows[i][n];
        }
    }
    const factors = new Array(size).fill(0);
    for (let i = size - 1; i >= 0; i--) {
        let rest = rows[i][size];
        for (let k = i + 1; k < size; k++) rest -= rows[i][k] * factors[k];
        factors[i] = rest / rows[i][i];
    }
    return factors;
}

/**
 * How much two channels have in common (0 to 1): squared correlation of each small piece, weighted
 * by how much there is to see in the first one
 */
function commonStructure(a, b, width, height) {
    const pieces = (p, q) => blur(p.map((value, i) => value * q[i]), width, height, PIECE_SIZE * PIXELS_PER_CAP);
    const inBoth = pieces(a, b);
    const inFirst = pieces(a, a);
    const inSecond = pieces(b, b);
    let common = 0;
    let all = 0;
    for (let i = 0; i < inBoth.length; i++) {
        all += inFirst[i];
        if (inBoth[i] > 0) common += inBoth[i] ** 2 / (inSecond[i] + 1e-9);
    }
    return all > 1e-9 ? Math.min(1, common / all) : 0;
}

/** How much of the image's structure the mosaic shows (0 to 1) */
function survivingStructure(image, [target], width, height) {
    // From a distance, caps show shapes by lightness. Shapes that differ from their surroundings only in color
    // may have been made lighter or darker (see colorTones.js): any direction counts, as long as it
    // is the same everywhere. But light and dark must not be swapped.
    let factors = fitFactors(image, target);
    if (factors[0] < 0) factors = [0, ...fitFactors(image.slice(1), target)];
    const shown = target.map((_, i) => factors[0] * image[0][i] + factors[1] * image[1][i] + factors[2] * image[2][i]);
    return commonStructure(shown, target, width, height);
}

const subtract = (a, b) => a.map((channel, n) => channel.map((value, i) => value - b[n][i]));
const energy = channels => channels.reduce((sum, channel) => sum + dot(channel, channel), 0);

/** Smallest (or largest) value around each pixel */
function erode(channel, width, height, radius, largest) {
    const offsets = [];
    for (let y = -radius; y <= radius; y++) {
        for (let x = -radius; x <= radius; x++) {
            if (x * x + y * y <= radius * radius) offsets.push([x, y]);
        }
    }
    const result = new Float64Array(channel.length);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let best = channel[y * width + x];
            for (const [dx, dy] of offsets) {
                const px = x + dx;
                const py = y + dy;
                if (px < 0 || py < 0 || px >= width || py >= height) continue;
                const value = channel[py * width + px];
                if (largest ? value > best : value < best) best = value;
            }
            result[y * width + x] = best;
        }
    }
    return result;
}

/**
 * Share of the image's contrast in details that the caps can't show. Where both the dark parts and
 * the light gaps between them are narrow, as in small lettering, neither survives. A single thin line
 * doesn't count: a row of caps can show it.
 */
function tinyDetailShare(image, width, height) {
    const radius = TINY_DETAIL_SIZE * PIXELS_PER_CAP / 2;
    // Squared change when narrow parts are filled up
    const change = light => {
        const sum = new Float64Array(width * height);
        for (const channel of image) {
            const filled = erode(erode(channel, width, height, radius, light), width, height, radius, !light);
            filled.forEach((value, i) => { sum[i] += (value - channel[i]) ** 2; });
        }
        return blur(sum, width, height, 2 * PIXELS_PER_CAP);
    };
    const darkGaps = change(true);
    const lightGaps = change(false);
    const lost = darkGaps.reduce((sum, value, i) => sum + Math.min(value, lightGaps[i]), 0) / darkGaps.length;
    return lost / energy(image.map(centred));
}

/** Share of the contrast of lines and edges that is left after averaging along their direction */
function lineShare(outlines, width, height) {
    const strongest = new Float64Array(width * height);
    for (let n = 0; n < LINE_DIRECTIONS; n++) {
        const angle = Math.PI * n / LINE_DIRECTIONS;
        const steps = Array.from({ length: LINE_STEPS + 1 }, (_, k) => {
            const distance = (k / LINE_STEPS - 0.5) * LINE_LENGTH * PIXELS_PER_CAP;
            return [Math.round(distance * Math.cos(angle)), Math.round(distance * Math.sin(angle))];
        });
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                let sum = 0;
                for (const channel of outlines) {
                    let line = 0;
                    for (const [dx, dy] of steps) {
                        const px = x + dx;
                        const py = y + dy;
                        if (px >= 0 && py >= 0 && px < width && py < height) line += channel[py * width + px];
                    }
                    sum += (line / steps.length) ** 2;
                }
                if (sum > strongest[y * width + x]) strongest[y * width + x] = sum;
            }
        }
    }
    return strongest.reduce((sum, value) => sum + value, 0) / strongest.length / (energy(outlines) + 1e-7);
}

/**
 * Rate how much of an image can be recognized in its mosaic from a distance
 * @param {Object} input
 * @param {ImageData} input.imageData - Original image {data, width, height}. A small copy is enough,
 *     but it should have several pixels per cap
 * @param {Object} input.gridDimensions - Grid dimensions {width, height, layout}
 * @param {Array<Object|null>} input.cellColors - Color {r, g, b} of the cap in each cell, row by row
 * @returns {{score: number, problem: string|null}} Score from 0 to 1. problem is 'contrast' if the
 *     image has hardly any contrast, 'detail' if it consists of details too small for the caps (both
 *     with score 0), else null
 */
export function rateMosaic({ imageData, gridDimensions, cellColors }) {
    const size = mosaicSize(gridDimensions.width, gridDimensions.height, gridDimensions.layout);
    const width = Math.round(size.width * PIXELS_PER_CAP);
    const height = Math.round(size.height * PIXELS_PER_CAP);
    const blurAll = (channels, sigma) => channels.map(channel => blur(channel, width, height, sigma * PIXELS_PER_CAP));

    const image = drawImage(imageData, gridDimensions, width, height);
    const softImage = blurAll(image, IMAGE_BLUR);
    if (Math.sqrt(energy(softImage.map(centred))) < MIN_CONTRAST) {
        const anyContrast = Math.sqrt(energy(image.map(centred))) >= FINE_CONTRAST;
        return { score: 0, problem: anyContrast ? 'detail' : 'contrast' };
    }

    const lines = blurAll(image, LINE_BLUR);
    const [none, enough] = LINE_RANGE;
    const detail = Math.exp(-((tinyDetailShare(image, width, height) / TINY_DETAIL_LIMIT) ** 2)) *
        clamp((lineShare(subtract(lines, blurAll(image, SURROUNDINGS)), width, height) - none) / (enough - none), 0, 1);
    if (detail < MIN_DETAIL) return { score: 0, problem: 'detail' };

    const scale = Math.max(1, Math.sqrt(gridDimensions.width * gridDimensions.height / SHARPNESS_CELLS));
    const sharp = blurAll(image, LINE_BLUR * scale);
    const outlineShare = Math.sqrt(energy(subtract(sharp, blurAll(image, scale))) / energy(sharp.map(centred)));
    const sharpness = BLURRY_FACTOR + (1 - BLURRY_FACTOR) * Math.min(1, outlineShare / SHARP_SHARE);

    const softMosaic = blurAll(drawMosaic(cellColors, gridDimensions, width, height), MOSAIC_BLUR);
    const structureOf = channels => subtract(channels, blurAll(channels, SURROUNDINGS)).map(centred);
    const structure = survivingStructure(structureOf(softImage), structureOf(softMosaic), width, height);
    return { score: structure * detail * sharpness, problem: null };
}

/**
 * Rough level for a score, since small differences mean nothing
 * @param {number} score - Score from rateMosaic
 * @returns {string} 'good', 'fair' or 'poor'
 */
export function levelOf(score) {
    return LEVELS.find(({ min }) => score >= min).level;
}
