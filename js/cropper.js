// Circle crop maths for manually added beercaps (no DOM access)
//
// A crop is a circle { cx, cy, r } in photo pixels that always lies fully inside the photo.

/** Deepest zoom: smallest circle radius as a fraction of the largest one */
const MIN_RADIUS_FRACTION = 1 / 20;
const MIN_RADIUS_PIXELS = 8;

/** Directions checked around a candidate circle when guessing where the cap is */
const GUESS_ANGLES = 32;
/** Color step (0-255 per channel, summed) that counts as an edge / as a full-strength edge */
const EDGE_MIN = 45;
const EDGE_FULL = 180;
/** Share of directions that must show an edge before the guess is trusted */
const EDGE_COVERAGE = 0.75;

/**
 * Range of circle radii allowed for a photo
 * @param {number} width - Photo width
 * @param {number} height - Photo height
 * @returns {{min: number, max: number}} Smallest and largest radius
 */
export function radiusLimits(width, height) {
    const max = Math.min(width, height) / 2;
    return { min: Math.min(max, Math.max(MIN_RADIUS_PIXELS, max * MIN_RADIUS_FRACTION)), max };
}

/**
 * Fit a circle into the photo: limit its radius, then shift it inside the edges
 * @param {{cx: number, cy: number, r: number}} circle - Wanted circle
 * @param {number} width - Photo width
 * @param {number} height - Photo height
 * @returns {{cx: number, cy: number, r: number}} Nearest allowed circle
 */
export function clampCircle(circle, width, height) {
    const { min, max } = radiusLimits(width, height);
    const r = Math.min(max, Math.max(min, circle.r));
    return {
        cx: Math.min(width - r, Math.max(r, circle.cx)),
        cy: Math.min(height - r, Math.max(r, circle.cy)),
        r
    };
}

/**
 * Largest circle in the middle of the photo
 * @param {number} width - Photo width
 * @param {number} height - Photo height
 * @returns {{cx: number, cy: number, r: number}} Centered circle
 */
export function centredCircle(width, height) {
    return { cx: width / 2, cy: height / 2, r: Math.min(width, height) / 2 };
}

/**
 * Convert a radius to a zoom position (0 = whole photo, 1 = closest).
 * Logarithmic, so equal steps feel equally large.
 * @param {number} r - Circle radius
 * @param {number} width - Photo width
 * @param {number} height - Photo height
 * @returns {number} Zoom position from 0 to 1
 */
export function radiusToZoom(r, width, height) {
    const { min, max } = radiusLimits(width, height);
    return max > min ? Math.log(max / r) / Math.log(max / min) : 0;
}

/**
 * Convert a zoom position back to a radius
 * @param {number} zoom - Zoom position from 0 to 1
 * @param {number} width - Photo width
 * @param {number} height - Photo height
 * @returns {number} Circle radius
 */
export function zoomToRadius(zoom, width, height) {
    const { min, max } = radiusLimits(width, height);
    return max * Math.pow(min / max, zoom);
}

/**
 * Guess where the cap is: the circle whose rim differs most from what surrounds it.
 * Works on a small copy of the photo (about 160 px is enough).
 * @param {{data: Uint8ClampedArray, width: number, height: number}} image - RGBA pixels
 * @returns {{cx: number, cy: number, r: number}|null} Circle in image pixels, or null if none is clear
 */
export function guessCapCircle({ data, width, height }) {
    const directions = Array.from({ length: GUESS_ANGLES }, (_, k) => {
        const angle = (k / GUESS_ANGLES) * 2 * Math.PI;
        return [Math.cos(angle), Math.sin(angle)];
    });

    // Rim strength of a circle, comparing pixels `gap` inside and outside it
    const score = (cx, cy, r, gap) => {
        let edges = 0;
        let strength = 0;
        for (const [dx, dy] of directions) {
            const ox = Math.floor(cx + dx * (r + gap));
            const oy = Math.floor(cy + dy * (r + gap));
            if (ox < 0 || oy < 0 || ox >= width || oy >= height) continue;
            const o = (oy * width + ox) * 4;
            const i = (Math.floor(cy + dy * (r - gap)) * width + Math.floor(cx + dx * (r - gap))) * 4;
            const step = Math.abs(data[o] - data[i]) +
                Math.abs(data[o + 1] - data[i + 1]) +
                Math.abs(data[o + 2] - data[i + 2]);
            if (step >= EDGE_MIN) edges++;
            strength += Math.min(step, EDGE_FULL);
        }
        if (edges < EDGE_COVERAGE * GUESS_ANGLES) return 0;
        return strength;
    };

    const maxR = Math.min(width, height) / 2;
    let coarse = null;
    let bestScore = 0;
    for (let r = Math.max(4, maxR * 0.2); r <= maxR; r *= 1.08) {
        const stride = Math.max(1, r * 0.08);
        const gap = Math.max(1.5, r * 0.1);
        for (let cy = r; cy <= height - r; cy += stride) {
            for (let cx = r; cx <= width - r; cx += stride) {
                // Favor larger circles, so a printed ring does not win over the cap's own rim
                const s = score(cx, cy, r, gap) * r;
                if (s > bestScore) {
                    bestScore = s;
                    coarse = { cx, cy, r };
                }
            }
        }
    }
    if (!coarse) return null;

    // Refine with a tighter rim. Several neighbors score almost the same, so average them.
    const reach = Math.max(2, coarse.r * 0.12);
    const step = Math.max(0.5, reach / 10);
    const found = [];
    for (let r = Math.max(4, coarse.r - reach); r <= Math.min(maxR, coarse.r + reach); r += step) {
        for (let cy = Math.max(r, coarse.cy - reach); cy <= Math.min(height - r, coarse.cy + reach); cy += step) {
            for (let cx = Math.max(r, coarse.cx - reach); cx <= Math.min(width - r, coarse.cx + reach); cx += step) {
                found.push({ cx, cy, r, score: score(cx, cy, r, 1.5) });
            }
        }
    }
    const top = found.reduce((max, c) => Math.max(max, c.score), 0);
    if (!top) return coarse;
    const near = found.filter(c => c.score >= top * 0.98);
    const mean = (key) => near.reduce((sum, c) => sum + c[key], 0) / near.length;
    return { cx: mean('cx'), cy: mean('cy'), r: mean('r') };
}
