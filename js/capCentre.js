// Finds the middle of the round face in a cap image. The rim that a crop is made from is often off by a tenth of the
// radius (shadows, raised caps seen at an angle, neighbours), too much to compare the outer part of the artwork.

const CHANNELS = 3;
const DIRECTIONS = 48;
// Edges this strong count half
const HALF_EDGE = 15;
// An edge belongs to a circle when it runs along it
const MIN_ALIGNMENT = 0.88;
// Circles that are looked for, in radii of the image: the edge of the face, and rings in the print
const FIRST_RADIUS = 0.35;
const OUTER_RADIUS = 0.73;
const LAST_RADIUS = 0.95;
const RADIUS_STEP = 0.021;
const RINGS = Math.round((LAST_RADIUS - FIRST_RADIUS) / RADIUS_STEP);
const OUTER_RING = Math.round((OUTER_RADIUS - FIRST_RADIUS) / RADIUS_STEP);
// How far the middle may be off, first search step, and how strongly it is held back
const REACH = 0.24;
const STEP = 0.04;
const PULL = 0.15;

const COS = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.cos(2 * Math.PI * i / DIRECTIONS));
const SIN = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.sin(2 * Math.PI * i / DIRECTIONS));

/** Direction and strength of the edges in a square image with 3 channels */
function findEdges(image, size) {
    const nx = new Float32Array(size * size);
    const ny = new Float32Array(size * size);
    const weight = new Float32Array(size * size);
    const line = size * CHANNELS;
    for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
            const i = y * size + x;
            let xx = 0, xy = 0, yy = 0;
            for (let p = i * CHANNELS, end = p + CHANNELS; p < end; p++) {
                const dx = (image[p + CHANNELS] - image[p - CHANNELS]) / 2;
                const dy = (image[p + line] - image[p - line]) / 2;
                xx += dx * dx;
                xy += dx * dy;
                yy += dy * dy;
            }
            const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
            const strength = Math.sqrt(xx + yy);
            nx[i] = Math.cos(angle);
            ny[i] = Math.sin(angle);
            weight[i] = strength / (strength + HALF_EDGE);
        }
    }
    return { nx, ny, weight, size };
}

/** Sum of the largest values of a list */
function sumOfLargest(values, from, to, count) {
    return values.slice(from, to).sort().slice(-count).reduce((sum, value) => sum + value, 0);
}

/** How clear the circles around a point are */
function rateCentre({ nx, ny, weight, size }, cx, cy, profile, smooth) {
    profile.fill(0);
    for (let a = 0; a < DIRECTIONS; a++) {
        for (let ring = 0; ring < RINGS; ring++) {
            const radius = FIRST_RADIUS + ring * RADIUS_STEP;
            const x = Math.floor(size / 2 * (1 + cx + radius * COS[a]));
            const y = Math.floor(size / 2 * (1 + cy + radius * SIN[a]));
            if (x < 1 || y < 1 || x > size - 2 || y > size - 2) continue;
            const i = y * size + x;
            if (Math.abs(nx[i] * COS[a] + ny[i] * SIN[a]) > MIN_ALIGNMENT) profile[ring] += weight[i] / DIRECTIONS;
        }
    }
    for (let ring = 0; ring < RINGS; ring++) {
        smooth[ring] = profile[ring] + ((profile[ring - 1] || 0) + (profile[ring + 1] || 0)) / 2;
    }
    return sumOfLargest(smooth, OUTER_RING, RINGS, 3) + sumOfLargest(smooth, 0, OUTER_RING, 2) - PULL * (cx * cx + cy * cy);
}

/**
 * Find the middle of a cap's face by the circles around it
 * @param {Float32Array} image - Square, 3 channels per pixel
 * @param {number} size - Width and height in px
 * @returns {[number, number]} x and y from the middle of the image, in parts of half its size
 */
export function findCapCentre(image, size) {
    const edges = findEdges(image, size);
    const profile = new Float32Array(RINGS);
    const smooth = new Float32Array(RINGS);
    let best = { x: 0, y: 0, rating: rateCentre(edges, 0, 0, profile, smooth) };
    const look = (x, y) => {
        const rating = rateCentre(edges, x, y, profile, smooth);
        if (rating > best.rating) best = { x, y, rating };
    };
    for (let y = -REACH; y <= REACH + 1e-6; y += STEP) for (let x = -REACH; x <= REACH + 1e-6; x += STEP) look(x, y);
    for (const step of [STEP / 2, STEP / 4]) {
        const { x, y } = best;
        for (const dy of [-step, 0, step]) for (const dx of [-step, 0, step]) if (dx || dy) look(x + dx, y + dy);
    }
    return [best.x, best.y];
}
