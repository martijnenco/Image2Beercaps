// Groups the caps of a scan by design and finds each group in the library, by comparing the artwork

import { compareCaps, coarseDistance, rateDifference, restoreCap, SAME, UNSURE, DIFFERENT } from './capMatcher.js';

// Most similar library caps that are compared in detail
const CANDIDATES = 5;
// Pairs of pictures that are compared in detail to decide about two groups
const VIEWS = 5;
// Most similar caps that every cap is compared with
const NEIGHBOURS = 5;
// Largest difference (see compareCaps) that a single pair counts with, and an average that can't become good enough
const MAX_DIFFERENCE = 3;
const HOPELESS = 1.6;
// Average difference after two pairs that makes more of them needless
const CLEAR = 2.3;
// Most similar groups that every group is compared with
const NEAR_GROUPS = 10;
// Distance (see coarseDistance) from which caps have nothing in common
const FAR = 1;
// Pictures of a group that are compared with the library
const LIBRARY_VIEWS = 3;
// Library caps that are compared with all these pictures
const SECOND_LOOKS = 2;
// Longest time without a pause for the page, in ms
const MAX_BUSY = 12;

/** Let the page react. Unlike setTimeout, this is not slowed down in a background tab. */
function nextTask() {
    return new Promise(resolve => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
            port1.close();
            resolve();
        };
        port2.postMessage(null);
    });
}

/**
 * For long loops: returns a function to await often. It makes a pause when the last one is long enough ago.
 * @returns {function(): Promise<void>}
 */
export function createBreather() {
    let start = performance.now();
    return async () => {
        if (performance.now() - start < MAX_BUSY) return;
        await nextTask();
        start = performance.now();
    };
}

// Results of compareCaps by description, so that grouping more photos or asking for suggestions repeats nothing
const knownResults = { samePhoto: new WeakMap(), otherPhoto: new WeakMap() };

function compareOnce(a, b, samePhoto) {
    const results = knownResults[samePhoto ? 'samePhoto' : 'otherPhoto'];
    if (!results.has(a)) results.set(a, new WeakMap());
    const known = results.get(a);
    if (!known.has(b)) known.set(b, compareCaps(a, b, { samePhoto }));
    return known.get(b);
}

/** Measures groups of caps against each other. photos[i] is the photo of caps[i]. */
function createJudge(caps, photos, breathe) {
    const size = caps.length;
    const distances = new Float32Array(size * size).fill(-1);
    const distance = (i, j) => {
        const k = i < j ? i * size + j : j * size + i;
        if (distances[k] < 0) distances[k] = coarseDistance(caps[Math.min(i, j)], caps[Math.max(i, j)]);
        return distances[k];
    };

    /** The most similar pairs between two groups. Every cap is in few of them, so that one odd picture can't decide. */
    const views = (one, other) => {
        const pairs = one.flatMap(i => other.map(j => ({ i, j, distance: distance(i, j) }))).sort((p, q) => p.distance - q.distance);
        const uses = new Map();
        const chosen = [];
        for (const limit of [1, 2, VIEWS]) {
            for (const pair of pairs) {
                if (chosen.length >= VIEWS) return chosen;
                if (chosen.includes(pair) || (uses.get(pair.i) || 0) >= limit || (uses.get(pair.j) || 0) >= limit) continue;
                chosen.push(pair);
                for (const cap of [pair.i, pair.j]) uses.set(cap, (uses.get(cap) || 0) + 1);
            }
        }
        return chosen;
    };

    /** Average difference between two groups, on the scale of compareCaps: they belong together up to 1 */
    const difference = async (one, other) => {
        const pairs = views(one, other);
        let sum = 0;
        let count = 0;
        for (const { i, j } of pairs) {
            await breathe();
            const [first, second] = i < j ? [i, j] : [j, i];
            sum += Math.min(MAX_DIFFERENCE, compareOnce(caps[first], caps[second], photos[i] === photos[j]).difference);
            count++;
            // The rest can't change the decision any more
            if (sum > pairs.length * HOPELESS || (count > 1 && sum > count * CLEAR)) break;
        }
        return sum / count;
    };
    return { distance, difference };
}

/**
 * Group caps that show the same design, by their artwork. In doubt they stay apart; see suggestMerges.
 * @param {Array<Object>} caps - Results of describeCap, clearest first
 * @param {Object} [options]
 * @param {Array<number>} [options.photos] - Photo of every cap; all from the same one when omitted
 * @param {AbortSignal} [options.signal] - Stops the work; the promise is then rejected with the signal's reason
 * @param {function(number): void} [options.onProgress] - Called now and then with the finished part, 0 to 1
 * @returns {Promise<Array<Array<number>>>} Indices into caps per group
 */
export async function groupCaps(caps, { photos = caps.map(() => 0), signal = null, onProgress = null } = {}) {
    const pause = createBreather();
    const breathe = async () => {
        await pause();
        signal?.throwIfAborted();
    };
    const judge = createJudge(caps, photos, breathe);
    const groupOf = caps.map((_, i) => [i]);

    // Most similar pairs first: large groups are complete before look-alikes are weighed against each other
    const pairs = [];
    for (let i = 0; i < caps.length; i++) {
        await breathe();
        const near = caps.map((_, j) => ({ i, j, distance: j === i ? Infinity : judge.distance(i, j) }))
            .filter(pair => pair.distance < FAR).sort((p, q) => p.distance - q.distance).slice(0, NEIGHBOURS);
        pairs.push(...near);
    }
    pairs.sort((p, q) => p.distance - q.distance);

    const apart = new Map(); // Size of the smaller group when two groups were last found to differ
    const nameOf = group => group[0];
    const tryMerge = async (one, other) => {
        const key = [nameOf(one), nameOf(other)].sort((p, q) => p - q).join();
        const size = Math.min(VIEWS, one.length * other.length);
        if ((apart.get(key) || 0) >= size) return false;
        if (await judge.difference(one, other) > 1) {
            apart.set(key, size);
            return false;
        }
        const merged = [...one, ...other].sort((p, q) => p - q);
        for (const i of merged) groupOf[i] = merged;
        return true;
    };
    for (const [k, { i, j }] of pairs.entries()) {
        if (groupOf[i] === groupOf[j]) continue;
        onProgress?.(k / pairs.length);
        await tryMerge(groupOf[i], groupOf[j]);
    }

    // Then whole groups, until nothing changes
    for (let changed = true; changed;) {
        changed = false;
        for (const { one, other } of await nearGroups([...new Set(groupOf)], judge, breathe)) {
            if (groupOf[one[0]] !== one || groupOf[other[0]] !== other) continue; // Merged meanwhile
            if (await tryMerge(one, other)) changed = true;
        }
    }
    onProgress?.(1);
    return [...new Set(groupOf)];
}

/** Pairs of groups that look most alike, closest first */
async function nearGroups(groups, judge, breathe) {
    const pairs = new Map();
    for (const one of groups) {
        const near = [];
        for (const other of groups) {
            if (other === one) continue;
            await breathe();
            near.push({ one, other, distance: Math.min(...one.flatMap(i => other.map(j => judge.distance(i, j)))) });
        }
        near.sort((p, q) => p.distance - q.distance);
        for (const pair of near.slice(0, NEAR_GROUPS)) if (pair.distance < FAR) pairs.set([one[0], pair.other[0]].sort((p, q) => p - q).join(), pair);
    }
    return [...pairs.values()].sort((p, q) => p.distance - q.distance);
}

/**
 * The cap that looks most like the others of its group, so not one with a reflection or in the shade
 * @param {Array<Object>} caps - Results of describeCap
 * @param {Array<number>} group - Indices into caps
 * @returns {number} Index into caps; the first one of the group when several are equally good
 */
export function mostTypical(caps, group) {
    const distances = group.map(i => group.reduce((sum, j) => sum + (i === j ? 0 : coarseDistance(caps[i], caps[j])), 0));
    return group[distances.indexOf(Math.min(...distances))];
}

/**
 * Groups that may show the same design although groupCaps kept them apart, to ask the user about
 * @param {Array<Object|Array<Object>>} groups - Per group the result of summarizeCap (or describeCap) for one cap, or
 *   better a list with several
 * @returns {Promise<Array<{a: number, b: number, score: number}>>} Indices into groups, a < b, most likely first; score
 *   is on the scale of compareCaps
 */
export async function suggestMerges(groups) {
    const breathe = createBreather();
    const caps = [];
    const members = [];
    for (const group of groups) {
        await breathe();
        members.push([group].flat().map(cap => caps.push(cap.fine ? cap : restoreCap(cap)) - 1));
    }
    const judge = createJudge(caps, caps.map((_, i) => i), breathe);
    const suggestions = [];
    for (const { one, other } of await nearGroups(members, judge, breathe)) {
        const { result, score } = rateDifference(await judge.difference(one, other));
        if (result === DIFFERENT) continue;
        const [a, b] = [members.indexOf(one), members.indexOf(other)].sort((p, q) => p - q);
        suggestions.push({ a, b, score });
    }
    return suggestions.sort((p, q) => q.score - p.score);
}

/** The pictures of the most similar library caps, at most two per cap. near is sorted by distance. */
function nearest(near) {
    const pictures = new Map();
    return near.filter(({ id }) => {
        const count = pictures.get(id) ?? 0;
        if (count === 2 || (!count && pictures.size === CANDIDATES)) return false;
        pictures.set(id, count + 1);
        return true;
    });
}

/**
 * Find each group in the library
 * @param {Array<Array<Object>>} groups - Results of describeCap per group, clearest first
 * @param {Array<{id: string, summary: Object}>} library - Library caps with their result of summarizeCap.
 *   A cap with several pictures is in it once for each
 * @returns {Promise<Array<{id: string, result: string, score: number}|null>>} Per group the library cap that is the
 *   same (result SAME) or may be the same (UNSURE); null if there is none
 */
export async function matchLibrary(groups, library) {
    const breathe = createBreather();
    const matches = [];
    for (const group of groups) {
        const views = group.slice(0, LIBRARY_VIEWS);
        const near = [];
        for (const { id, summary } of library) {
            await breathe();
            near.push({ id, summary, distance: Math.min(...views.map(view => coarseDistance(view, summary))) });
        }
        near.sort((p, q) => p.distance - q.distance);

        let found = [];
        for (const { id, summary } of nearest(near)) {
            await breathe();
            const cap = restoreCap(summary);
            found.push({ id, cap, difference: compareCaps(views[0], cap).difference });
        }
        found.sort((p, q) => p.difference - q.difference);
        found = found.filter(({ id }, i) => found.findIndex(other => other.id === id) === i); // Best picture per cap
        // One picture can be misleading, so the others of the group have a say too
        for (const candidate of found.slice(0, SECOND_LOOKS)) {
            const differences = [candidate.difference];
            for (const view of views.slice(1)) {
                await breathe();
                differences.push(compareCaps(view, candidate.cap).difference);
            }
            candidate.difference = differences.reduce((sum, value) => sum + Math.min(MAX_DIFFERENCE, value), 0) / differences.length;
        }
        found = found.map(({ id, cap, difference }) => ({ id, cap, ...rateDifference(difference) }))
            .filter(({ result }) => result !== DIFFERENT).sort((p, q) => q.score - p.score);

        const [first, second] = found;
        let result = first?.result;
        // Two library caps fit: only fine if they are the same cap, entered twice
        if (second?.result === SAME && compareCaps(first.cap, second.cap).result !== SAME) result = UNSURE;
        matches.push(first ? { id: first.id, result, score: first.score } : null);
    }
    return matches;
}
