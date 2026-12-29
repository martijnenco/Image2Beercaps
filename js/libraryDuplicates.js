// Looks for caps that are in the library more than once, by comparing their artwork. No DOM access.

import { compareCaps, coarseDistance, restoreCap, SAME, UNSURE, DIFFERENT } from './capMatcher.js';
import { createBreather } from './capGrouping.js';
import { capIds, isMarkedNotSame } from './capMerging.js';

// Each picture is compared in detail with this many of the most similar ones
const CANDIDATES = 5;
// Pictures that are kept ready for comparing, about 0.5 MB each
const MAX_READY = 60;

const pairKey = (a, b) => JSON.stringify(a < b ? [a, b] : [b, a]);

/**
 * Compare the pictures of a library with each other
 * @param {Array<{id: string, capId: string, summary: Object}>} pictures - id: the original cap the picture belongs to,
 *   capId: its library entry, summary: result of summarizeCap. Pictures of one entry are not compared.
 * @param {Map<string, Object>} results - Results of earlier calls; new ones are added. For groupDuplicates.
 * @param {Object} [options]
 * @param {function(number): void} [options.onProgress] - Gets the finished part, 0 to 1
 * @param {function(): boolean} [options.isCancelled]
 * @returns {Promise<void>}
 */
export async function comparePictures(pictures, results, { onProgress = () => {}, isCancelled = () => false } = {}) {
    const breathe = createBreather();
    const pairs = new Map();
    for (const picture of pictures) {
        const near = [];
        for (const other of pictures) {
            if (other.capId === picture.capId) continue;
            await breathe();
            if (isCancelled()) return;
            near.push({ other, distance: coarseDistance(picture.summary, other.summary) });
        }
        near.sort((p, q) => p.distance - q.distance);
        near.slice(0, CANDIDATES).forEach(({ other }) => {
            const key = pairKey(picture.id, other.id);
            if (!results.has(key)) pairs.set(key, [picture, other]);
        });
    }

    const ready = new Map();
    const prepare = ({ id, summary }) => {
        const cap = ready.get(id) ?? restoreCap(summary);
        ready.delete(id);
        ready.set(id, cap); // Last used is last
        if (ready.size > MAX_READY) ready.delete(ready.keys().next().value);
        return cap;
    };
    let done = 0;
    for (const [key, [one, other]] of pairs) {
        await breathe();
        if (isCancelled()) return;
        const { result, score } = compareCaps(prepare(one), prepare(other));
        results.set(key, { ids: [one.id, other.id], result, score });
        onProgress(++done / pairs.size);
    }
}

/**
 * Likely duplicates in the library as it is now. Leaves out what the user marked as not the same.
 * @param {Array<Object>} caps - The library
 * @param {Map<string, Object>} results - From comparePictures
 * @returns {Array<{ids: Array<string>, sure: boolean}>} Groups of equal caps first, then pairs that may be equal.
 *   No cap is in more than one of them, so that each can be merged without changing the others.
 */
export function groupDuplicates(caps, results) {
    const entries = new Map(caps.flatMap(cap => capIds(cap).map(id => [id, cap])));
    const pairs = new Map(); // The best result between two entries
    for (const { ids, result, score } of results.values()) {
        const [one, other] = ids.map(id => entries.get(id));
        if (!one || !other || one === other) continue;
        const key = pairKey(one.id, other.id);
        if (!(pairs.get(key)?.score >= score)) pairs.set(key, { one, other, result, score });
    }
    const order = new Map(caps.map((cap, i) => [cap, i]));
    const inOrder = (group) => [...group].sort((a, b) => order.get(a) - order.get(b)).map(cap => cap.id);
    const byScore = [...pairs.values()].sort((p, q) => q.score - p.score);
    const contradicts = (one, other) => isMarkedNotSame(one, other)
        || pairs.get(pairKey(one.id, other.id))?.result === DIFFERENT;

    const groupOf = new Map();
    for (const { one, other, result } of byScore) {
        if (result !== SAME) continue;
        const a = groupOf.get(one) ?? [one];
        const b = groupOf.get(other) ?? [other];
        if (a === b || a.some(p => b.some(q => contradicts(p, q)))) continue;
        const group = [...a, ...b];
        group.forEach(cap => groupOf.set(cap, group));
    }
    const duplicates = [...new Set(groupOf.values())].map(group => ({ ids: inOrder(group), sure: true }));

    const used = new Set(groupOf.keys());
    for (const { one, other, result } of byScore) {
        if (result !== UNSURE || used.has(one) || used.has(other) || isMarkedNotSame(one, other)) continue;
        used.add(one).add(other);
        duplicates.push({ ids: inOrder([one, other]), sure: false });
    }
    return duplicates;
}
