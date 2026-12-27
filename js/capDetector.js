// Finds bottle caps of unknown size in a photo with OpenCV

import {
    addConcentricEvidence, chooseCapRadius, edgeNormals, findCentres, findRingsAround, impliedCaps,
    keepConsistent, median, pyramidScales, removeOverlaps, scaleCircles
} from './capGeometry.js';
import { capsOf, findView, rateOutlines, typicalView, viewCamera } from './capOutlines.js';
import { outlineEllipse, toEllipse } from './tableCamera.js';

// Radius range (px) searched at each pyramid scale; a bit over a factor two so scales overlap
const MIN_RADIUS = 19;
const MAX_RADIUS = 42;
// Radius (px) at which the final search runs
const FINE_RADIUS = 30;
// Limits for the strength of a clear edge; the lower one still catches pale caps on a pale table
const MIN_STRONG = 30;
const MAX_STRONG = 120;

// Support the typical cap needs at a first look, maybe from a wrong angle, when the size had to be guessed.
// Higher for tiny caps, which are easily mistaken for speckles.
const MIN_TYPICAL_SUPPORT = 0.65;
const MIN_TINY_SUPPORT = 0.75;
// What the caps need in the end (see areConvincing)
const MIN_CLEARNESS = 1.25;
const MIN_QUALITY = 0.008;
const MIN_SMALL_RATING = 1.2;

// Camera tilts to try first. People stand at the near side of the table, so its far side is up in the photo.
const LIKELY_TILTS = [[0, 0], [0, -0.5], [0, -0.8]];
// Cap radius (px) at which outlines are fitted
const OUTLINE_RADIUS = 40;
// Rating (see rateOutlines) below which something is not a cap
const MIN_RATING = 0.6;
// Limits for the photo seen from above: its size in px, and how far the table reaches in table units
const MAX_FLAT_SIDE = 1800;
const MAX_TABLE_DISTANCE = 3;

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Detect caps in an image. All caps in one photo are assumed to be roughly equal in size and to lie on a flat
 * table, which the camera may look at from an angle.
 * @param {Object} cv - OpenCV.js
 * @param {ImageData} imageData - Downscaled photo (about 1600 px is plenty)
 * @param {Object} [options]
 * @param {number|null} [options.radius] - Known cap radius in px; estimated when omitted
 * @returns {Promise<Array<{x: number, y: number, radius: number, support: number, rating: number, outline: Object,
 *   face: Object}>>}
 *   outline is the ellipse around the cap. face is the ellipse to cut out: centred on the raised top with the
 *   artwork and as wide as the rim. Both are {x, y, rx, ry, angle}; x, y and radius describe the outline as a circle.
 */
export async function detectCaps(cv, imageData, { radius = null } = {}) {
    const source = cv.matFromImageData(imageData);
    const photo = new cv.Mat();
    try {
        cv.cvtColor(source, photo, cv.COLOR_RGBA2RGB);

        const search = async (tilts, detail) => {
            const found = [];
            for (const [tiltX, tiltY] of tilts) {
                const result = await searchTable(cv, photo, typicalView(tiltX, tiltY), { photoRadius: radius, detail });
                if (result.circles.length > 0) found.push(result);
            }
            return found.sort((a, b) => b.evidence - a.evidence);
        };
        let found = await search(LIKELY_TILTS, 0.5);
        if (found.length === 0) found = await search([[0, 0]], 1);
        if (found.length === 0) return [];

        // The two most promising tilts are worth a closer look
        let best = null;
        for (const { circles } of found.slice(0, 2)) {
            await nextTask();
            const fit = straighten(cv, photo, circles);
            if (!best || fit.quality > best.quality) best = fit;
        }
        // With the camera angle known, all caps look round and equally large
        const again = best.view && await searchTable(cv, photo, best.view, { tableRadius: Math.exp(best.view.logRadius) });
        if (again && again.circles.length > 0) {
            await nextTask();
            const fit = straighten(cv, photo, again.circles, best.view);
            if (fit.quality > 0.9 * best.quality) best = fit;
        }
        return radius || areConvincing(best) ? best.caps : [];
    } finally {
        source.delete();
        photo.delete();
    }
}

/**
 * Whether there are caps at all: checked cloth and speckles also give round shapes, but vague or tiny ones
 */
function areConvincing({ caps, quality }) {
    if (caps.length === 0) return false;
    const rating = median(caps.map(cap => cap.rating));
    const clear = median(caps.map(cap => cap.support)) + rating / 2 >= MIN_CLEARNESS;
    return clear && (quality >= MIN_QUALITY || rating >= MIN_SMALL_RATING);
}

/**
 * Turn detected circles into straightened caps and drop those that turn out not to be caps
 * @param {Object|null} [known] - Camera view to start from
 * @returns {{view: Object|null, caps: Array, quality: number}} view is null when plain circles fit better;
 *   quality is the share of the photo covered by caps, weighted by how well they fit
 */
function straighten(cv, photo, circles, known = null) {
    const scale = Math.min(2, OUTLINE_RADIUS / median(circles.map(circle => circle.radius)));
    const edges = findEdges(cv, photo, scale, true);
    const small = scaleCircles(circles, scale);
    const area = edges.width * edges.height;

    const judge = (caps, view) => {
        const ratings = rateOutlines(edges, caps);
        const limit = Math.max(MIN_RATING, 0.5 * median(ratings));
        const kept = [];
        let quality = 0;
        caps.forEach((cap, i) => {
            if (!cap || ratings[i] < limit) return;
            const outline = outlineEllipse(cap);
            quality += (ratings[i] - MIN_RATING) * outline.rx * outline.ry / area;
            kept.push({
                x: outline.x, y: outline.y, radius: Math.sqrt(outline.rx * outline.ry),
                support: circles[i].support, rating: ratings[i], outline, face: toEllipse(cap.face)
            });
        });
        return { view, caps: scaleCircles(kept, 1 / scale), quality };
    };

    const plain = judge(small.map(({ x, y, radius }) => {
        const circle = { x, y, matrix: [radius, 0, 0, radius] };
        return { rim: circle, top: circle, face: circle };
    }), null);
    const fit = findView(edges, small, known);
    const tilted = fit && judge(capsOf(edges, fit), fit.view);
    // Seen from above both fit about equally well, but only the fitted view knows where the raised tops are
    return tilted && tilted.quality >= 0.85 * plain.quality ? tilted : plain;
}

/**
 * Search caps in the photo as it would look from straight above
 * @param {Object} view - Assumed camera view
 * @param {Object} options
 * @param {number|null} [options.photoRadius] - Known cap radius in photo px
 * @param {number|null} [options.tableRadius] - Known cap radius in table units
 * @param {number} [options.detail] - Scale of the first search; small caps need 1
 * @returns {Promise<{circles: Array, evidence: number}>} Circles in photo px; evidence tells how much of the
 *   photo they explain
 */
async function searchTable(cv, photo, view, { photoRadius = null, tableRadius = null, detail = 1 }) {
    const size = { width: photo.cols, height: photo.rows };
    const camera = viewCamera(view, size);
    const flat = flatten(cv, photo, camera);
    try {
        const radius = tableRadius ? tableRadius * flat.scale : photoRadius && photoRadius * flat.scale / camera.focal;
        const circles = [];
        let evidence = 0;
        for (const circle of await findCircles(cv, flat.image, radius, detail)) {
            const { x, y, matrix: [a, b, c, d] } =
                camera.toPhoto((circle.x + flat.left) / flat.scale, (circle.y + flat.top) / flat.scale);
            if (x < 0 || y < 0 || x > size.width || y > size.height) continue;
            const inPhoto = Math.sqrt(a * d - b * c) * circle.radius / flat.scale;
            evidence += Math.max(0, circle.support - 0.55) * inPhoto * inPhoto;
            circles.push({ x, y, radius: inPhoto, support: circle.support });
        }
        return { circles, evidence };
    } finally {
        if (flat.image !== photo) flat.image.delete();
    }
}

/**
 * Warp a photo so that the table is seen from straight above
 * @returns {{image: Object, scale: number, left: number, top: number}} scale in px per table unit
 */
function flatten(cv, photo, camera) {
    const { cols: width, rows: height } = photo;
    if (camera.level) return { image: photo, scale: camera.focal, left: -width / 2, top: -height / 2 };

    const seen = [];
    for (let i = 0; i <= 10; i++) {
        for (let j = 0; j <= 10; j++) {
            const point = camera.toTable(width * i / 10, height * j / 10);
            if (point && Math.hypot(point.x, point.y) < MAX_TABLE_DISTANCE) seen.push(point);
        }
    }
    const [minX, maxX] = [Math.min, Math.max].map(pick => pick(...seen.map(point => point.x)));
    const [minY, maxY] = [Math.min, Math.max].map(pick => pick(...seen.map(point => point.y)));
    const scale = Math.min(camera.focal, MAX_FLAT_SIDE / Math.max(maxX - minX, maxY - minY));
    const left = minX * scale;
    const top = minY * scale;

    const h = camera.homography;
    const matrix = cv.matFromArray(3, 3, cv.CV_64F, [0, 3, 6].flatMap(row =>
        [h[row] / scale, h[row + 1] / scale, h[row + 2] + (h[row] * left + h[row + 1] * top) / scale]));
    const image = new cv.Mat();
    const size = new cv.Size(Math.round((maxX - minX) * scale), Math.round((maxY - minY) * scale));
    cv.warpPerspective(photo, image, matrix, size, cv.INTER_LINEAR | cv.WARP_INVERSE_MAP, cv.BORDER_REPLICATE);
    matrix.delete();
    return { image, scale, left, top };
}

/**
 * Find equally large circles
 * @param {number|null} radius - Known radius in px; estimated when null
 * @param {number} detail - Scale of the search for the radius
 */
async function findCircles(cv, photo, radius, detail) {
    // Small photos are enlarged a bit: tiny rings are hard to tell from texture
    const maxScale = Math.max(1, Math.min(2, 1600 / Math.max(photo.cols, photo.rows)));
    let capRadius = radius;
    if (!capRadius) {
        const rings = [];
        for (const scale of pyramidScales(photo.cols, photo.rows, { start: maxScale * detail })) {
            await nextTask(); // Let the page breathe between the slow steps
            rings.push(...findRings(cv, photo, scale, MIN_RADIUS, MAX_RADIUS, 0.5).flat());
        }
        capRadius = chooseCapRadius(rings);
        if (!capRadius) return [];
    }

    await nextTask();
    const scale = Math.min(maxScale, FINE_RADIUS / capRadius);
    const expected = capRadius * scale;
    // Start well inside the rim: printed rings share its centre
    const groups = findRings(cv, photo, scale, expected * 0.5, expected * 1.25, 0.35);
    const rings = groups.flatMap(addConcentricEvidence).filter(ring => ring.radius >= capRadius * 0.8);
    const exactRadius = chooseCapRadius(rings);
    if (!exactRadius) return [];
    const sameSize = rings.filter(ring => Math.abs(ring.radius / exactRadius - 1) <= 0.1);
    sameSize.push(...groups.flatMap(group => impliedCaps(group, exactRadius)));
    const caps = keepConsistent(removeOverlaps(sameSize));
    // Speckles and stains make faint rings only; real caps are mostly clear
    const needed = detail < 1 ? MIN_TYPICAL_SUPPORT : MIN_TINY_SUPPORT;
    const convincing = radius || (caps.length > 0 && median(caps.map(cap => cap.support)) >= needed);
    return convincing ? caps : [];
}

/**
 * Find supported rings at one scale, grouped by centre. Returns full-size coordinates.
 */
function findRings(cv, photo, scale, minRadius, maxRadius, minSupport) {
    const edges = findEdges(cv, photo, scale);
    const centres = findCentres(edges, minRadius, maxRadius, { minVotes: minRadius * 2 });
    return centres.map(({ x, y }) =>
        scaleCircles(findRingsAround(edges, x, y, { minRadius, maxRadius, minSupport }), 1 / scale));
}

/**
 * Edge directions and strengths of the photo at another scale, on request with the scaled RGB pixels
 */
function findEdges(cv, photo, scale, withPixels = false) {
    const small = new cv.Mat();
    const planes = new cv.MatVector();
    const mats = [small];
    try {
        const size = new cv.Size(Math.round(photo.cols * scale), Math.round(photo.rows * scale));
        cv.resize(photo, small, size, 0, 0, scale < 1 ? cv.INTER_AREA : cv.INTER_LINEAR);
        cv.GaussianBlur(small, small, new cv.Size(5, 5), 1.2, 1.2);
        cv.split(small, planes);

        const channels = [0, 1, 2].map(i => {
            const plane = planes.get(i);
            const dx = new cv.Mat();
            const dy = new cv.Mat();
            mats.push(plane, dx, dy);
            cv.Sobel(plane, dx, cv.CV_16S, 1, 0);
            cv.Sobel(plane, dy, cv.CV_16S, 0, 1);
            return [dx, dy];
        // Take the views last: they go stale when OpenCV's memory grows
        }).map(([dx, dy]) => ({ gx: dx.data16S, gy: dy.data16S }));
        const edges = edgeNormals(channels, small.cols, small.rows, { minStrong: MIN_STRONG, maxStrong: MAX_STRONG });
        return withPixels ? { ...edges, pixels: small.data.slice() } : edges;
    } finally {
        mats.forEach(mat => mat.delete());
        planes.delete();
    }
}
