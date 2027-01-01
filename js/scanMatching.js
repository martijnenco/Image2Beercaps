// Finds the groups of a scan in the library

import { describeCap, summarizeCap, SAME, UNSURE } from './capMatcher.js';
import { createBreather, matchLibrary } from './capGrouping.js';
import { BEERCAP_MAX_SIZE } from './colorUtils.js';

// Prepared library images from the last scan: image data URL -> result of summarizeCap, null if it can't be read
let prepared = new Map();

async function summarizeImage(imageData) {
    try {
        const img = new Image();
        img.src = imageData;
        await img.decode();
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        const size = Math.min(side, BEERCAP_MAX_SIZE);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
        return summarizeCap(describeCap(ctx.getImageData(0, 0, size, size)));
    } catch (error) {
        console.warn('Library image could not be compared:', error);
        return null;
    }
}

/**
 * Find the groups of a scan in the library
 * @param {Array<{id: string, descriptions: Array}>} clusters - Groups with results of describeCap, best first
 * @param {Array<{id: string, imageData: string}>} beercaps - The library
 * @returns {Promise<Map<string, {capId: string, sure: boolean}>>} By cluster id; new caps are left out
 */
export async function findInLibrary(clusters, beercaps) {
    const breathe = createBreather();
    const next = new Map();
    for (const { imageData } of beercaps) {
        if (!imageData || next.has(imageData)) continue;
        await breathe();
        next.set(imageData, prepared.get(imageData) ?? await summarizeImage(imageData));
    }
    prepared = next;

    const library = beercaps.map(({ id, imageData }) => ({ id, summary: next.get(imageData) })).filter(cap => cap.summary);
    const matches = await matchLibrary(clusters.map(cluster => cluster.descriptions), library);
    const found = new Map();
    matches.forEach((match, i) => {
        if (match?.result === SAME || match?.result === UNSURE) {
            found.set(clusters[i].id, { capId: match.id, sure: match.result === SAME });
        }
    });
    return found;
}

/**
 * Where the caps of a group go
 * @param {{target: string|null}} group - From the scan session
 * @param {{capId: string, sure: boolean}|null|undefined} match - From findInLibrary
 * @param {Array<{id: string}>} beercaps - The library
 * @returns {{cap: Object|null, isNew: boolean}} cap: the library cap that is or may be the same; isNew: whether the
 *   group becomes a new cap anyway
 */
export function destinationOf({ target }, match, beercaps) {
    const chosen = target && target !== 'new' ? target : match?.capId;
    const cap = beercaps.find(({ id }) => id === chosen) ?? null;
    return { cap, isNew: !cap || (target ? target === 'new' : !match.sure) };
}
