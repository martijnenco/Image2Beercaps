import test from 'node:test';
import assert from 'node:assert/strict';
import { findCapCentre } from '../js/capCentre.js';
import { compareCaps, describeCap, restoreCap, summarizeCap, SAME } from '../js/capMatcher.js';
import { groupCaps, matchLibrary, mostTypical, suggestMerges } from '../js/capGrouping.js';

// Synthetic caps with the difficulties of photos taken at home: dim warm light, shadows, reflections, shiny metal,
// raised print, noise, and crops that are not centred.

const RED = [190, 35, 40], WHITE = [235, 230, 225], GREEN = [90, 150, 40], BLACK = [25, 25, 25], BROWN = [140, 85, 50];
const box = (x, y, w, h) => (u, v) => Math.abs(u - x) < w / 2 && Math.abs(v - y) < h / 2;
const disc = (x, y, r) => (u, v) => Math.hypot(u - x, v - y) < r;
const ring = (radius, width) => (u, v) => Math.abs(Math.hypot(u, v) - radius) < width / 2;
/** Letters along the lower edge */
const text = (radius, letters) => (u, v) => {
    const along = (Math.atan2(v, u) + 2 * Math.PI) % (2 * Math.PI) - Math.PI / 2;
    if (Math.abs(Math.hypot(u, v) - radius) > 0.09 || Math.abs(along) > letters * 0.11) return false;
    const place = (along / 0.22 % 1 + 1) % 1;
    return place > 0.25 && (place < 0.55 || Math.abs(Math.hypot(u, v) - radius) < 0.025);
};

const shield = [[box(0, -0.05, 0.7, 0.75), RED], [disc(-0.05, -0.15, 0.22), WHITE], [box(0.05, 0.05, 0.4, 0.14), WHITE],
    [box(0, 0.24, 0.6, 0.2), BROWN], [box(0, 0.2, 0.6, 0.03), BLACK]];
const lizard = [[ring(0.35, 0.16), GREEN], [box(0.25, -0.35, 0.5, 0.25), GREEN], [disc(0.35, -0.38, 0.07), WHITE],
    [disc(0, 0.05, 0.12), GREEN], [box(-0.45, 0.2, 0.12, 0.4), GREEN]];
const word = [[text(0.55, 6), WHITE], [box(0, -0.3, 0.8, 0.16), WHITE], [box(-0.15, 0.02, 0.4, 0.1), WHITE]];
const DESIGNS = {
    shield: { base: WHITE, rim: WHITE, shapes: shield },
    // The same picture, but with text around it and a red rim
    free: { base: WHITE, rim: RED, shapes: [...shield, [text(0.72, 6), RED]] },
    lizard: { base: [150, 150, 150], rim: [150, 150, 150], metal: true, shapes: lizard },
    word: { base: [30, 70, 40], rim: [30, 70, 40], shapes: word }
};

function random(seed) {
    return () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

/** A crop from a photo of a cap on a pale table. The random picture depends on the seed. */
function snap(name, seed, { size = 128, glare = seed % 3 === 0, shift = 0.07 } = {}) {
    const { base, rim, shapes, metal = false } = DESIGNS[name];
    const next = random(seed * 7919 + 13);
    for (let i = 0; i < 5; i++) next();
    const turn = next() * 2 * Math.PI, cos = Math.cos(turn), sin = Math.sin(turn);
    const x = (next() - 0.5) * 2 * shift, y = (next() - 0.5) * 2 * shift;
    const light = 0.35 + 0.3 * next(); // Dim
    const side = next() * 2 * Math.PI; // Where the light comes from
    const shine = metal ? 0.6 + 1.1 * next() : 1; // Metal mirrors the lamp, or the dark room
    const [glareX, glareY] = [next() * 0.6 - 0.3, -0.35];
    const paint = (u, v) => shapes.findLast(([shape]) => shape(u, v));
    const data = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let i = 0; i < size * size; i++) {
        const sum = [0, 0, 0];
        for (const [a, b] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
            const px = ((i % size + a) * 2 / size - 1) * 1.02 - x, py = ((Math.floor(i / size) + b) * 2 / size - 1) * 1.02 - y;
            const distance = Math.hypot(px, py);
            const u = px * cos + py * sin, v = py * cos - px * sin;
            const uphill = px * Math.cos(side) + py * Math.sin(side);
            let color = [215, 205, 200], factor = uphill < -0.4 ? 0.55 : 1; // Table with the cap's shadow
            if (distance < 0.97 + 0.03 * Math.cos(21 * Math.atan2(v, u))) {
                const print = distance < 0.84 && paint(u, v);
                color = print ? print[1] : distance < 0.84 ? base : rim;
                factor = 1 + 0.3 * uphill;
                if (!print) factor *= shine;
                if (distance >= 0.84) factor *= 1 + 0.5 * uphill;
                // Raised print: one side of its edges is bright, the other dark
                else factor *= 1 + 0.25 * (Boolean(paint(u + 0.03 * Math.cos(side - turn), v + 0.03 * Math.sin(side - turn))) - Boolean(print));
            }
            const spot = glare ? Math.max(0, 1 - Math.hypot(px - glareX, (py - glareY) * 2.2) / 0.2) : 0;
            for (let c = 0; c < 3; c++) sum[c] += (color[c] * factor * light * [1, 0.84, 0.7][c] + 260 * spot) / 4;
        }
        const grain = (next() + next() - 1) * 9;
        for (let c = 0; c < 3; c++) data[i * 4 + c] = sum[c] + grain + (next() - 0.5) * 8;
    }
    return { data, width: size, height: size };
}

const describe = (name, seed, options) => describeCap(snap(name, seed, options));
const names = Object.keys(DESIGNS);
// Every design in 8 pictures, mixed, from 4 photos
const kinds = Array.from({ length: 32 }, (_, i) => names[(i * 5 + (i >> 2)) % 4]);
const caps = kinds.map((name, i) => describe(name, i + 1));
const photos = kinds.map((_, i) => i % 4);
const pairKey = group => group.map(i => kinds[i]);

test('caps from dim photos are grouped by design within one photo and across photos', async () => {
    for (const options of [undefined, { photos }]) {
        const groups = await groupCaps(caps, options);
        assert.deepEqual(groups.map(group => new Set(pairKey(group)).size), groups.map(() => 1), 'no group mixes designs');
        assert.equal(groups.length, 4);
        assert.deepEqual(groups.flat().sort((p, q) => p - q), caps.map((_, i) => i));
    }
});

test('new photos join the groups of earlier ones by a few of their pictures', async () => {
    const first = await groupCaps(caps.slice(0, 20), { photos: photos.slice(0, 20) });
    const list = [...first.flatMap(group => group.slice(0, 3)), ...kinds.map((_, i) => i).slice(20)];
    // Kept as summaries in between
    const groups = await groupCaps(list.map(i => restoreCap(summarizeCap(caps[i]))), { photos: list.map(i => photos[i]) });
    assert.equal(groups.length, 4);
    for (const group of groups) assert.equal(new Set(group.map(k => kinds[list[k]])).size, 1);
});

test('the same picture with other text around it or another rim is another cap', () => {
    for (const seed of [1, 2, 4, 5, 7]) {
        const { result } = compareCaps(describe('free', seed), describe('shield', seed + 20));
        assert.notEqual(result, SAME, `seed ${seed}`);
        assert.equal(compareCaps(describe('free', seed), describe('free', seed + 20)).result, SAME, `seed ${seed}`);
    }
});

test('a cap stored from one photo is found again in another one', async () => {
    const library = names.map((name, i) => ({ id: name, summary: summarizeCap(describe(name, 50 + i, { size: 200, glare: false })) }));
    const groups = names.map(name => [0, 1, 2].map(k => describe(name, 60 + k)));
    const matches = await matchLibrary(groups, library);
    assert.deepEqual(matches.map(match => [match.id, match.result]), names.map(name => [name, SAME]));

    // A cap with several pictures, one of them of something else: any of them is enough
    const several = [...library, { id: 'word', summary: library[2].summary }].map(cap => cap.id === 'lizard' ? { ...cap, id: 'word' } : cap);
    const [match] = await matchLibrary([groups[names.indexOf('word')]], several);
    assert.deepEqual([match.id, match.result], ['word', SAME]);

    const [missing] = await matchLibrary([groups[1]], library.filter(({ id }) => id !== 'free'));
    assert.notEqual(missing?.result, SAME);
});

test('suggestMerges offers groups of the same design, likeliest first', async () => {
    const of = name => caps.filter((_, i) => kinds[i] === name).map(summarizeCap);
    // The word cap was split by mistake
    const groups = [of('lizard'), of('word').slice(0, 3), of('shield'), of('word').slice(3)];
    const [first, ...others] = await suggestMerges(groups);
    assert.deepEqual([first.a, first.b], [1, 3]);
    assert.ok(others.every(({ score }) => score < first.score));
    // One picture per group is enough
    const single = await suggestMerges(groups.map(([cap]) => cap));
    assert.deepEqual([single[0].a, single[0].b], [1, 3]);
    assert.deepEqual(await suggestMerges([]), []);
});

test('grouping reports its progress and can be stopped', async () => {
    const steps = [];
    await groupCaps(caps.slice(0, 12), { onProgress: part => steps.push(part) });
    assert.equal(steps.at(-1), 1);
    assert.deepEqual(steps, [...steps].sort((p, q) => p - q));

    const stop = new AbortController();
    const fresh = caps.map(cap => restoreCap(summarizeCap(cap)));
    await assert.rejects(groupCaps(fresh, { signal: stop.signal, onProgress: () => stop.abort() }), { name: 'AbortError' });
});

test('the picture of a group is a typical one', () => {
    const group = [describe('word', 3), describe('word', 1), describe('word', 2), describe('word', 4)];
    const odd = [describe('lizard', 1), ...group];
    assert.notEqual(mostTypical(odd, [0, 1, 2, 3, 4]), 0);
    assert.equal(mostTypical(odd, [2]), 2);
});

test('findCapCentre finds the face in an off-centre crop', () => {
    const size = 96;
    for (const [x, y] of [[0, 0], [0.12, -0.08], [-0.1, 0.15]]) {
        const image = new Float32Array(size * size * 3);
        for (let i = 0; i < size * size; i++) {
            const u = (i % size + 0.5) * 2 / size - 1 - x, v = (Math.floor(i / size) + 0.5) * 2 / size - 1 - y;
            image.fill(Math.hypot(u, v) < 0.84 ? 90 : 40, i * 3, i * 3 + 3);
        }
        const [cx, cy] = findCapCentre(image, size);
        assert.ok(Math.hypot(cx - x, cy - y) < 0.04, `${cx}, ${cy} instead of ${x}, ${y}`);
    }
});
