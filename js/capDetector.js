// Finds bottle caps of unknown size in a photo with OpenCV

import {
    addConcentricEvidence, chooseCapRadius, edgeNormals, findCentres, findRingsAround, impliedCaps,
    keepConsistent, median, pyramidScales, removeOverlaps, scaleCircles
} from './capGeometry.js';

// Radius range (px) searched at each pyramid scale; a bit over a factor two so scales overlap
const MIN_RADIUS = 19;
const MAX_RADIUS = 42;
// Radius (px) at which the final search runs
const FINE_RADIUS = 30;
// Limits for the strength of a clear edge; the lower one still catches pale caps on a pale table
const MIN_STRONG = 30;
const MAX_STRONG = 120;

// Support the typical cap needs when the size had to be guessed
const MIN_TYPICAL_SUPPORT = 0.75;

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Detect caps in an image. All caps in one photo are assumed to be roughly equal in size.
 * @param {Object} cv - OpenCV.js
 * @param {ImageData} imageData - Downscaled photo (about 1600 px is plenty)
 * @param {Object} [options]
 * @param {number|null} [options.radius] - Known cap radius in px; estimated when omitted
 * @returns {Promise<Array<{x: number, y: number, radius: number, support: number}>>}
 */
export async function detectCaps(cv, imageData, { radius = null } = {}) {
    const source = cv.matFromImageData(imageData);
    const photo = new cv.Mat();
    try {
        cv.cvtColor(source, photo, cv.COLOR_RGBA2RGB);

        // Small photos are enlarged a bit: tiny rings are hard to tell from texture
        const maxScale = Math.max(1, Math.min(2, 1600 / Math.max(photo.cols, photo.rows)));
        let capRadius = radius;
        if (!capRadius) {
            const rings = [];
            for (const scale of pyramidScales(photo.cols, photo.rows, { start: maxScale })) {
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
        const convincing = radius || (caps.length > 0 && median(caps.map(cap => cap.support)) >= MIN_TYPICAL_SUPPORT);
        return convincing ? caps : [];
    } finally {
        source.delete();
        photo.delete();
    }
}

/**
 * Find supported rings at one scale, grouped by centre. Returns full-size coordinates.
 */
function findRings(cv, photo, scale, minRadius, maxRadius, minSupport) {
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

        const centres = findCentres(edges, minRadius, maxRadius, { minVotes: minRadius * 2 });
        return centres.map(({ x, y }) =>
            scaleCircles(findRingsAround(edges, x, y, { minRadius, maxRadius, minSupport }), 1 / scale));
    } finally {
        mats.forEach(mat => mat.delete());
        planes.delete();
    }
}
