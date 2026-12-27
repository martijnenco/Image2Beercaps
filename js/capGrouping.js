// Groups the caps of a scan by design and finds each group in the library, by comparing the artwork

import { compareCaps, coarseDistance, restoreCap, SAME, UNSURE, DIFFERENT } from './capMatcher.js';

// Only the most similar groups or library caps are compared in detail
const CANDIDATES = 5;
// Pictures per group that are compared in detail
const VIEWS = 3;
// Library caps that are compared with all these pictures if the first one doesn't settle it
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

/**
 * Group caps of one photo that show the same design. In doubt they stay apart.
 * @param {Array<Object>} caps - Results of describeCap, clearest first
 * @returns {Promise<Array<Array<number>>>} Indices into caps per group
 */
export async function groupCaps(caps) {
    const breathe = createBreather();
    const known = new Map();
    const compare = async (i, j) => {
        const key = Math.min(i, j) * caps.length + Math.max(i, j);
        if (!known.has(key)) {
            await breathe();
            known.set(key, compareCaps(caps[Math.min(i, j)], caps[Math.max(i, j)], { samePhoto: true }));
        }
        return known.get(key);
    };

    /** Whether two groups belong together: some pictures agree and none of the compared ones contradict */
    const isSame = async (one, other) => {
        const pairs = one.flatMap(i => other.map(j => ({ i, j, distance: coarseDistance(caps[i], caps[j]) })))
            .sort((p, q) => p.distance - q.distance).slice(0, VIEWS);
        let agree = false;
        for (const { i, j } of pairs) {
            const { result } = await compare(i, j);
            if (result === DIFFERENT) return false;
            if (result === SAME) agree = true;
        }
        return agree;
    };

    let groups = caps.map((_, i) => [i]);
    for (let merged = true; merged;) {
        merged = false;
        const next = [];
        for (const group of groups) {
            const near = [];
            for (const other of next) {
                await breathe();
                const distance = Math.min(...group.flatMap(i => other.map(j => coarseDistance(caps[i], caps[j]))));
                near.push({ other, distance });
            }
            near.sort((p, q) => p.distance - q.distance);
            let home = null;
            for (const { other } of near.slice(0, CANDIDATES)) {
                if (await isSame(other, group)) {
                    home = other;
                    break;
                }
            }
            if (home) {
                home.push(...group);
                merged = true;
            } else {
                next.push([...group]);
            }
        }
        groups = next;
    }
    return groups;
}

/**
 * Find each group in the library
 * @param {Array<Array<Object>>} groups - Results of describeCap per group, clearest first
 * @param {Array<{id: string, summary: Object}>} library - Library caps with their result of summarizeCap
 * @returns {Promise<Array<{id: string, result: string, score: number}|null>>} Per group the library cap that is the
 *   same (result SAME) or may be the same (UNSURE); null if there is none
 */
export async function matchLibrary(groups, library) {
    const breathe = createBreather();
    const matches = [];
    for (const group of groups) {
        const views = group.slice(0, VIEWS);
        const near = [];
        for (const { id, summary } of library) {
            await breathe();
            near.push({ id, summary, distance: Math.min(...views.map(view => coarseDistance(view, summary))) });
        }
        near.sort((p, q) => p.distance - q.distance);

        let found = [];
        for (const { id, summary } of near.slice(0, CANDIDATES)) {
            await breathe();
            const cap = restoreCap(summary);
            found.push({ id, cap, ...compareCaps(views[0], cap) });
        }
        found.sort((p, q) => q.score - p.score);
        // Another picture of the group may show it better
        for (const candidate of found.slice(0, SECOND_LOOKS)) {
            for (const view of views.slice(1)) {
                if (found[0].result === SAME) break;
                await breathe();
                const compared = compareCaps(view, candidate.cap);
                if (compared.score > candidate.score) Object.assign(candidate, compared);
            }
        }
        found = found.filter(({ result }) => result !== DIFFERENT).sort((p, q) => q.score - p.score);

        const [first, second] = found;
        let result = first?.result;
        // Two library caps fit: only fine if they are the same cap, entered twice
        if (second?.result === SAME && compareCaps(first.cap, second.cap).result !== SAME) result = UNSURE;
        matches.push(first ? { id: first.id, result, score: first.score } : null);
    }
    return matches;
}
