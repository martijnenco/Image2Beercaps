// Finds the camera angle of a photo and the outline of every cap by matching a model of the caps to the photo.
// All caps lie on one table and are equally large, so blurred or misleading edges of one cap hardly matter.

import { median } from './capGeometry.js';
import { capInPhoto, createTableCamera, outlineEllipse, outlinePoint, supportPoint, toEllipse } from './tableCamera.js';

const DIRECTIONS = 48;
const UX = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.cos((i / DIRECTIONS) * 2 * Math.PI));
const UY = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.sin((i / DIRECTIONS) * 2 * Math.PI));

// An edge belongs to an outline when it runs along it
const MIN_ALIGNMENT = 0.88;

// How far from the expected outline edges are searched, step by step, as a share of the cap radius
const COARSE_REACHES = [0.22, 0.2, 0.16, 0.13, 0.1, 0.08, 0.06, 0.05];
const FINE_REACHES = [0.1, 0.08, 0.06, 0.05];

// Unknowns shared by all caps, how far each may change per step, and how strongly it holds its value.
// The focal length barely shows in the outlines, so it only changes when findView tries another one.
const PARAMETERS = ['tiltX', 'tiltY', 'logFocal', 'logRadius'];
const MAX_CHANGE = [0.15, 0.15, 0.2, 0.08];
const STIFFNESS = [0, 0, 0.5, 0.5];
const LEVELNESS = 0.02;
const MAX_TILT = 1.05;
const MIN_LOG_FOCAL = Math.log(0.45);
const MAX_LOG_FOCAL = Math.log(4);
const NUDGE = 1e-3;

// Changes that findView tries in turn: tilt x, tilt y, size, focal length
const VARIATIONS = [
    [1, 0, 0, 0], [-1, 0, 0, 0], [0, 1, 0, 0], [0, -1, 0, 0], [0, 0, 1, 0], [0, 0, -1, 0],
    [0, 0, 0, 1], [0, 0, 0, -1], [0, 1, 1, 0], [0, -1, 1, 0], [0, -1, -1, 0]
];

/**
 * View of a typical phone camera (26 mm equivalent) for a tilt towards the far side of the table
 * @returns {{tiltX: number, tiltY: number, logFocal: number}} Radians, and focal length per long photo side
 */
export function typicalView(tiltX, tiltY) {
    return { tiltX, tiltY, logFocal: Math.log(26 / 36) };
}

/**
 * Camera for a view of a photo of the given size
 */
export function viewCamera(view, { width, height }) {
    return createTableCamera({
        tiltX: view.tiltX,
        tiltY: view.tiltY,
        focal: Math.exp(view.logFocal) * Math.max(width, height),
        centreX: width / 2,
        centreY: height / 2
    });
}

/**
 * The model of every cap for a fit; null for caps that would lie beyond the horizon
 * @param {{width: number, height: number}} photo
 * @param {{view: Object, positions: Array<{x: number, y: number}>}} fit
 */
export function capsOf(photo, { view, positions }) {
    const camera = viewCamera(view, photo);
    return positions.map(({ x, y }) => capInPhoto(camera, x, y, Math.exp(view.logRadius)));
}

/**
 * Strength of the edge at a photo position that runs along an outline with the normal (ux, uy), 0-1
 */
function edgeAt({ nx, ny, weight, width, height }, x, y, ux, uy) {
    const px = Math.floor(x + 0.5);
    const py = Math.floor(y + 0.5);
    if (px < 0 || py < 0 || px >= width || py >= height) return 0;
    const i = py * width + px;
    return Math.abs(nx[i] * ux + ny[i] * uy) >= MIN_ALIGNMENT ? weight[i] : 0;
}

/**
 * Strongest edge near an outline point, searched along the outline's normal
 * @returns {{offset: number, strength: number}|null}
 */
function nearestEdge(edges, point, ux, uy, reach) {
    const strengthAt = offset => edgeAt(edges, point.x + offset * ux, point.y + offset * uy, ux, uy);
    const steps = Math.ceil(reach);
    let best = null;
    let bestValue = 0;
    for (let offset = -steps; offset <= steps; offset++) {
        const strength = strengthAt(offset);
        const value = strength * (1 - 0.6 * (offset / (steps + 1)) ** 2);
        if (value > bestValue) {
            bestValue = value;
            best = { offset, strength };
        }
    }
    if (!best) return null;
    const before = strengthAt(best.offset - 1);
    const after = strengthAt(best.offset + 1);
    return { offset: best.offset + (after - before) / (before + best.strength + after), strength: best.strength };
}

/**
 * Improve a view and the cap positions so that the outlines follow the edges (Gauss-Newton)
 * @param {Object} edges - From edgeNormals
 * @param {{tiltX: number, tiltY: number, logFocal: number, logRadius: number}} view - logRadius is the
 *   logarithm of the cap radius in table units
 * @param {Array<{x: number, y: number}>} positions - Middle of the caps' rims in px
 * @param {Object} [options]
 * @param {number[]} [options.reaches] - One step per entry
 * @param {boolean} [options.keepView] - Only move the caps
 * @returns {{view: Object, positions: Array<{x: number, y: number}>}}
 */
export function fitOutlines(edges, view, positions, { reaches = COARSE_REACHES, keepView = false } = {}) {
    view = { ...view };
    positions = positions.map(({ x, y }) => ({ x, y }));

    for (const reach of reaches) {
        const caps = capsOf(edges, { view, positions });
        const nudged = PARAMETERS.map(name => capsOf(edges, { view: { ...view, [name]: view[name] + NUDGE }, positions }));

        // Normal equations for the shared unknowns; the position of every cap is eliminated on the way
        const matrix = PARAMETERS.map(() => new Float64Array(4));
        const vector = new Float64Array(4);
        const blocks = caps.map((cap, index) => {
            const others = nudged.map(list => list[index]);
            if (!cap || others.includes(null)) return null;
            const block = capEquations(edges, cap, others, reach, matrix, vector);
            const reduced = block.shared[0].map((_, p) => multiply(block.inverse, block.shared[0][p], block.shared[1][p]));
            for (let p = 0; p < 4; p++) {
                for (let q = 0; q < 4; q++) {
                    matrix[p][q] -= block.shared[0][p] * reduced[q][0] + block.shared[1][p] * reduced[q][1];
                }
                vector[p] -= reduced[p][0] * block.vector[0] + reduced[p][1] * block.vector[1];
            }
            return block;
        });

        // Few caps say little about the tilt; then a level camera is the best guess
        for (const p of [0, 1]) {
            matrix[p][p] += LEVELNESS;
            vector[p] -= LEVELNESS * view[PARAMETERS[p]];
        }
        STIFFNESS.forEach((value, p) => { matrix[p][p] += value; });

        const change = keepView ? [0, 0, 0, 0] : solve(matrix, vector).map((value, p) => clamp(value, MAX_CHANGE[p]));
        PARAMETERS.forEach((name, p) => { view[name] += change[p]; });
        const tooSteep = Math.hypot(view.tiltX, view.tiltY) / MAX_TILT;
        if (tooSteep > 1) {
            view.tiltX /= tooSteep;
            view.tiltY /= tooSteep;
        }
        view.logFocal = Math.min(MAX_LOG_FOCAL, Math.max(MIN_LOG_FOCAL, view.logFocal));

        blocks.forEach((block, i) => {
            if (!block) return;
            const rest = [0, 1].map(k => change.reduce((sum, value, p) => sum - value * block.shared[k][p], block.vector[k]));
            const [dx, dy] = multiply(block.inverse, ...rest);
            positions[i].x += clamp(dx, 0.15 * block.size);
            positions[i].y += clamp(dy, 0.15 * block.size);
        });
    }
    return { view, positions };
}

/**
 * Compare one cap's outline with the edges around it. Adds to the shared equations and returns the cap's own.
 * @param {Object[]} nudged - The same cap after a small change of each shared unknown
 */
function capEquations(edges, cap, nudged, reach, matrix, vector) {
    const [a, b, c, d] = cap.rim.matrix;
    const size = Math.sqrt(Math.abs(a * d - b * c));
    const own = [1e-6, 0, 1e-6];
    const block = { size, vector: [0, 0], shared: [[0, 0, 0, 0], [0, 0, 0, 0]] };
    for (let i = 0; i < DIRECTIONS; i++) {
        const ux = UX[i];
        const uy = UY[i];
        const point = outlinePoint(cap, ux, uy);
        const edge = nearestEdge(edges, point, ux, uy, Math.max(1.5, reach * size));
        if (!edge) continue;
        const weight = edge.strength / (size * size); // Distances count relative to the size of the cap
        const row = nudged.map(other => (outlinePoint(other, ux, uy).distance - point.distance) / NUDGE);
        for (let p = 0; p < 4; p++) {
            for (let q = 0; q < 4; q++) matrix[p][q] += weight * row[p] * row[q];
            vector[p] += weight * row[p] * edge.offset;
            block.shared[0][p] += weight * ux * row[p];
            block.shared[1][p] += weight * uy * row[p];
        }
        own[0] += weight * ux * ux;
        own[1] += weight * ux * uy;
        own[2] += weight * uy * uy;
        block.vector[0] += weight * ux * edge.offset;
        block.vector[1] += weight * uy * edge.offset;
    }
    const determinant = own[0] * own[2] - own[1] * own[1];
    block.inverse = [own[2] / determinant, -own[1] / determinant, own[0] / determinant];
    return block;
}

/**
 * How much of a cap's outline lies on clear edges, 0-1
 */
export function outlineScore(edges, cap) {
    let sum = 0;
    for (let i = 0; i < DIRECTIONS; i++) {
        const { x, y } = outlinePoint(cap, UX[i], UY[i]);
        let strength = 0;
        for (let offset = -1; offset <= 1; offset++) {
            strength = Math.max(strength, edgeAt(edges, x + offset * UX[i], y + offset * UY[i], UX[i], UY[i]));
        }
        if (strength > 0) sum += 0.5 + 0.5 * strength;
    }
    return sum / DIRECTIONS;
}

// Distances from a cap's middle, relative to its outline, at which colours are compared
const TABLE_RINGS = [1.25, 1.4, 1.55];
const OUTER_RINGS = [1.05, 1.1];
const INNER_RINGS = [0.93, 0.87];
const COLOUR_TOLERANCE = 14;
const MIN_TABLE_SAMPLES = 10;

/**
 * How well an outline separates a cap from the table: 1 when everything just outside looks like the table
 * around it and nothing just inside does. This tells the rim from a printed ring or the edge of a shadow.
 * @param {{pixels: Uint8Array, width: number, height: number}} photo - pixels are RGB
 * @param {Object} cap - From capInPhoto
 * @param {Array<Object>} outlines - Outline ellipses of all caps, whose area is not table
 */
export function tableContrast({ pixels, width, height }, cap, outlines) {
    const middle = outlineEllipse(cap);
    const points = [];
    for (let i = 0; i < DIRECTIONS; i += 2) points.push(outlinePoint(cap, UX[i], UY[i]));

    const samples = (rings, tableOnly) => rings.flatMap(ring => points.flatMap(point => {
        const x = Math.round(middle.x + (point.x - middle.x) * ring);
        const y = Math.round(middle.y + (point.y - middle.y) * ring);
        if (x < 0 || y < 0 || x >= width || y >= height) return [];
        if (tableOnly && outlines.some(other => isInside(other, x, y, 1.15))) return [];
        return [(y * width + x) * 3];
    }));
    const table = samples(TABLE_RINGS, true);
    if (table.length < MIN_TABLE_SAMPLES) return 0;

    const likeness = i => {
        let sum = 0;
        for (const j of table) {
            const r = pixels[i] - pixels[j];
            const g = pixels[i + 1] - pixels[j + 1];
            const b = pixels[i + 2] - pixels[j + 2];
            const distance = (r * r + g * g + b * b) / (2 * COLOUR_TOLERANCE * COLOUR_TOLERANCE);
            if (distance < 6) sum += Math.exp(-distance);
        }
        return sum;
    };
    const typical = median(table.map(likeness));
    const tableShare = rings => {
        const found = samples(rings, false);
        return found.reduce((sum, i) => sum + Math.min(1, likeness(i) / typical), 0) / Math.max(1, found.length);
    };
    return tableShare(OUTER_RINGS) - tableShare(INNER_RINGS);
}

function isInside({ x, y, rx, ry, angle }, px, py, scale) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const along = ((px - x) * cos + (py - y) * sin) / (rx * scale);
    const across = ((py - y) * cos - (px - x) * sin) / (ry * scale);
    return along * along + across * across < 1;
}

// Sizes of printed rings that are looked for, relative to the cap
const PRINT_SIZES = Array.from({ length: 13 }, (_, i) => 0.4 + 0.04 * i);

/**
 * How clear the best printed ring around the middle of a cap's face is, 0-1.
 * Little else shows how far the raised top is shifted against the rim.
 */
export function printScore(edges, { face }) {
    let best = 0;
    for (const size of PRINT_SIZES) {
        const ring = { ...face, matrix: face.matrix.map(value => value * size) };
        let sum = 0;
        for (let i = 0; i < DIRECTIONS; i++) {
            const { x, y } = supportPoint(ring, UX[i], UY[i]);
            sum += edgeAt(edges, x, y, UX[i], UY[i]);
        }
        best = Math.max(best, sum);
    }
    return best / DIRECTIONS;
}

/**
 * How well every cap's outline fits, 0-2: on clear edges, and between cap and table.
 * True caps are mostly above 0.8, false ones below 0.6.
 */
export function rateOutlines(photo, caps) {
    const outlines = caps.filter(Boolean).map(outlineEllipse);
    return caps.map(cap => cap ? outlineScore(photo, cap) + tableContrast(photo, cap, outlines) : 0);
}

/**
 * Find the view and the cap positions that explain the photo best
 * @param {Object} photo - Result of edgeNormals plus the RGB pixels
 * @param {Array<{x: number, y: number, radius: number, support: number}>} circles - Detected caps in px
 * @param {Object|null} [known] - View to start from; many tilts are tried without it
 * @returns {{view: Object, positions: Array<{x: number, y: number}>}|null}
 */
export function findView(photo, circles, known = null) {
    // A few clear caps are enough to find the view
    const sample = [...circles].sort((a, b) => b.support - a.support).slice(0, 16);
    const rate = fit => {
        const caps = capsOf(photo, fit);
        const ratings = rateOutlines(photo, caps);
        const total = caps.reduce((sum, cap, i) => sum + (cap ? ratings[i] + printScore(photo, cap) : 0), 0);
        return { ...fit, rating: total / caps.length };
    };
    /** Sets the cap size so that the caps stay as large in the photo as they are */
    const withSize = (view, sizes, factor) => {
        const ratios = capsOf(photo, { view: { ...view, logRadius: 0 }, positions: sample })
            .map((cap, i) => cap && sizes[i] ? sizes[i] / toEllipse(cap.rim).rx : 0)
            .filter(Boolean);
        return ratios.length ? { ...view, logRadius: Math.log(median(ratios) * factor) } : null;
    };

    const views = [known || typicalView(0, 0)];
    if (!known) {
        for (const tilt of [0.26, 0.52, 0.78]) {
            views.push(typicalView(0, -tilt), typicalView(0, tilt), typicalView(tilt, 0), typicalView(-tilt, 0));
        }
    }
    const starts = views
        .flatMap(view => [0.92, 1.02, 1.12].map(factor => withSize(view, sample.map(circle => circle.radius), factor)))
        .filter(Boolean)
        .map(view => rate(fitOutlines(photo, view, sample)))
        .sort((a, b) => b.rating - a.rating);
    if (starts.length === 0) return null;

    const refined = starts.slice(0, 2).map(start => {
        let best = start;
        for (const step of [0.14, 0.09, 0.05]) {
            const { view, positions } = best;
            const sizes = capsOf(photo, best).map(cap => cap && toEllipse(cap.rim).rx);
            for (const [x, y, size, focal] of VARIATIONS) {
                const varied = withSize({
                    tiltX: view.tiltX + x * step,
                    tiltY: view.tiltY + y * step,
                    logFocal: view.logFocal + 3 * focal * step
                }, sizes, 1 + 0.6 * size * step);
                if (!varied) continue;
                const fit = rate(fitOutlines(photo, varied, positions, { reaches: FINE_REACHES }));
                if (fit.rating > best.rating) best = fit;
            }
        }
        return best;
    }).sort((a, b) => b.rating - a.rating);

    const fit = fitOutlines(photo, refined[0].view, circles, { reaches: [0.15, 0.12, ...FINE_REACHES] });
    return fitOutlines(photo, fit.view, moveStrays(photo, fit), { reaches: [0.06, 0.05], keepView: true });
}

/**
 * Move caps whose outline got stuck on wrong edges, if it fits much better a bit to the side
 */
function moveStrays(photo, fit) {
    const camera = viewCamera(fit.view, photo);
    const radius = Math.exp(fit.view.logRadius);
    const outlines = capsOf(photo, fit).filter(Boolean).map(outlineEllipse);
    const at = (x, y) => {
        const cap = capInPhoto(camera, x, y, radius);
        const rating = cap ? outlineScore(photo, cap) + tableContrast(photo, cap, outlines) + printScore(photo, cap) : 0;
        return { x, y, cap, rating };
    };
    return fit.positions.map(position => {
        let best = at(position.x, position.y);
        if (!best.cap) return position;
        const size = toEllipse(best.cap.rim).rx;
        for (const step of [0.14 * size, 0.07 * size]) {
            const from = best;
            for (let i = 0; i < DIRECTIONS; i += DIRECTIONS / 8) {
                const next = at(from.x + step * UX[i], from.y + step * UY[i]);
                if (next.rating > best.rating + 0.05) best = next;
            }
        }
        return { x: best.x, y: best.y };
    });
}

function clamp(value, limit) {
    return Math.max(-limit, Math.min(limit, value));
}

/** Product of a symmetric 2x2 matrix [xx, xy, yy] and a vector */
function multiply([a, b, d], x, y) {
    return [a * x + b * y, b * x + d * y];
}

/** Solve a small system of linear equations by elimination */
function solve(matrix, vector) {
    const rows = matrix.map((row, i) => [...row, vector[i]]);
    const n = rows.length;
    for (let i = 0; i < n; i++) {
        let pivot = i;
        for (let k = i + 1; k < n; k++) if (Math.abs(rows[k][i]) > Math.abs(rows[pivot][i])) pivot = k;
        [rows[i], rows[pivot]] = [rows[pivot], rows[i]];
        if (Math.abs(rows[i][i]) < 1e-12) return new Array(n).fill(0);
        for (let k = 0; k < n; k++) {
            if (k === i) continue;
            const factor = rows[k][i] / rows[i][i];
            for (let j = i; j <= n; j++) rows[k][j] -= factor * rows[i][j];
        }
    }
    return rows.map((row, i) => row[n] / row[i]);
}
