import test from 'node:test';
import assert from 'node:assert/strict';
import {
    coarseDistance, compareCaps, describeCap, restoreCap, summarizeCap, SAME, UNSURE, DIFFERENT
} from '../js/capMatcher.js';
import { groupCaps, matchLibrary } from '../js/capGrouping.js';

const RED = [170, 40, 45], WHITE = [235, 230, 220], BLUE = [40, 60, 150];
const box = (x, y, w, h) => (u, v) => Math.abs(u - x) < w / 2 && Math.abs(v - y) < h / 2;
const ring = (radius, width) => (u, v) => Math.abs(Math.hypot(u, v) - radius) < width / 2;

// Designs: base color and shapes [test, color]; positions in cap radii
const letterT = [box(0, -0.2, 0.5, 0.12), box(0, 0.05, 0.12, 0.5)];
const letterE = [box(-0.15, 0, 0.12, 0.6), box(0.05, -0.24, 0.35, 0.12), box(0.05, 0, 0.3, 0.12), box(0.05, 0.24, 0.35, 0.12)];
const design = (base, shapes, ink = WHITE) => ({ base, shapes: shapes.map(shape => [shape, ink]) });
const capT = design(RED, [ring(0.65, 0.06), ...letterT]);
const capE = design(RED, [ring(0.65, 0.06), ...letterE]);
const plainRed = design(RED, []);

function random(seed) {
    return () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
    };
}

/** Photo of a cap: turned, off-centre, in other light, with noise, highlight and maybe a reflection */
function photo({ base, shapes }, {
    size = 128, turn = 0, x = 0, y = 0, scale = 1, gain = [1, 1, 1], noise = 4, seed = 1, reflection = false
} = {}) {
    const next = random(seed);
    const data = new Uint8ClampedArray(size * size * 4);
    const cos = Math.cos(turn), sin = Math.sin(turn);
    const points = 3;
    for (let row = 0; row < size; row++) {
        for (let col = 0; col < size; col++) {
            const sum = [0, 0, 0];
            for (let k = 0; k < points * points; k++) {
                const px = ((col + (k % points + 0.5) / points) * 2 / size - 1 - x) / scale;
                const py = ((row + (Math.floor(k / points) + 0.5) / points) * 2 / size - 1 - y) / scale;
                const u = px * cos + py * sin, v = py * cos - px * sin;
                let color = base;
                if (px * px + py * py > 1) color = [90, 90, 90];
                else for (const [shape, ink] of shapes) if (shape(u, v)) color = ink;
                for (let c = 0; c < 3; c++) sum[c] += color[c] / (points * points);
            }
            const px = col * 2 / size - 1, py = row * 2 / size - 1;
            const shine = 25 * Math.exp(-((px + 0.3) ** 2 + (py + 0.4) ** 2) * 3);
            const spot = reflection ? Math.max(0, Math.min(1, (0.2 - Math.hypot(px + 0.35, py - 0.4)) / 0.05)) : 0;
            const grain = (next() + next() + next() - 1.5) * noise;
            for (let c = 0; c < 3; c++) {
                data[(row * size + col) * 4 + c] = ((sum[c] + shine) * (1 - spot) + 250 * spot) * gain[c] + grain;
            }
            data[(row * size + col) * 4 + 3] = 255;
        }
    }
    return { data, width: size, height: size };
}

/** The same picture out of focus: each pixel becomes the mean of its surroundings, reach px across and down */
function outOfFocus({ data, width, height }, reach, down = reach) {
    const soft = new Uint8ClampedArray(data.length).fill(255);
    for (let i = 0; i < width * height; i++) {
        const x = i % width, y = Math.floor(i / width);
        const sum = [0, 0, 0];
        let count = 0;
        for (let row = Math.max(0, y - down); row <= Math.min(height - 1, y + down); row++) {
            for (let col = Math.max(0, x - reach); col <= Math.min(width - 1, x + reach); col++) {
                for (let c = 0; c < 3; c++) sum[c] += data[(row * width + col) * 4 + c];
                count++;
            }
        }
        for (let c = 0; c < 3; c++) soft[i * 4 + c] = sum[c] / count;
    }
    return { data: soft, width, height };
}

const describe = (cap, options) => describeCap(photo(cap, options));
const samePhoto = { samePhoto: true };

test('the same design is recognised at any angle, off-centre and in other light', () => {
    const stored = describe(capT);
    for (const turn of [0, 0.7, 1.9, Math.PI, 4.4, 5.8]) {
        const again = describe(capT, { turn, x: 0.04, y: -0.03, scale: 0.97, gain: [0.95, 0.9, 0.88], noise: 10, seed: 7 });
        assert.equal(compareCaps(again, stored).result, SAME, `turned by ${turn}`);
        assert.equal(compareCaps(stored, again).result, SAME, `turned by ${turn}, other way round`);
    }
});

test('an old 64 px image matches a sharp one', () => {
    assert.equal(compareCaps(describe(capT, { size: 192, turn: 2 }), describe(capT, { size: 64 })).result, SAME);
});

test('a reflection does not hide that two caps are the same', () => {
    assert.equal(compareCaps(describe(capT, { turn: 1, reflection: true }), describe(capT), samePhoto).result, SAME);
    assert.notEqual(compareCaps(describe(capE, { turn: 1, reflection: true }), describe(capT), samePhoto).result, SAME);
});

test('equal colors with other print are never the same', () => {
    for (const turn of [0, 1.2, 3.3]) {
        assert.notEqual(compareCaps(describe(capE, { turn }), describe(capT), samePhoto).result, SAME);
    }
    // Same print in another color
    const variant = design(BLUE, [ring(0.65, 0.06), ...letterT]);
    assert.equal(compareCaps(describe(variant, { turn: 0.5 }), describe(capT)).result, DIFFERENT);
});

test('a small extra, like a first name, does not make another design', () => {
    const star = (u, v) => Math.hypot(u, v) < 0.75 * (0.55 + 0.45 * Math.cos(5 * Math.atan2(v, u)));
    const plain = design(RED, [star]);
    const named = design(RED, [star]);
    named.shapes.push(...[-0.15, -0.05, 0.05, 0.15].map(x => [box(x, 0, 0.05, 0.12), [30, 30, 30]]));
    assert.equal(compareCaps(describe(named, { turn: 0.5 }), describe(plain), samePhoto).result, SAME);
});

test('caps of one brand that differ in one half are not the same', () => {
    const SILVER = [150, 135, 110], INK = [30, 40, 75], CREAM = [215, 200, 170], DARK = [75, 68, 58];
    const letters = (y, width, height) => [-0.42, -0.21, 0, 0.21, 0.42].map((x, i) => box(x * width, y, 0.07 + 0.03 * (i % 2), height));
    const half = (color, ink, text) => ({
        base: SILVER,
        shapes: [
            [box(0, -0.38, 0.8, 0.66), INK], [box(0, -0.38, 0.7, 0.56), RED], [ring(0.8, 0.06), INK],
            ...[0, 1, 2, 3].map(k => [box(0, 0.14 * k - 0.58, 0.15 + 0.2 * (k % 2), 0.06), CREAM]),
            [(u, v) => v > 0.15 && Math.hypot(u, v) < 0.77, color], ...text.map(shape => [shape, ink])
        ]
    });
    const dark = half(DARK, CREAM, [...letters(0.33, 1.1, 0.12), ...letters(0.57, 0.8, 0.12)]);
    const light = half(CREAM, INK, [...letters(0.39, 0.7, 0.18), ...letters(0.65, 1, 0.06)]);
    const other = { turn: 0.8, gain: [1.05, 0.9, 0.7], seed: 5 };
    assert.equal(compareCaps(describe(dark), describe(dark, other)).result, SAME);
    assert.equal(compareCaps(describe(light), describe(light, other)).result, SAME);
    assert.notEqual(compareCaps(describe(dark), describe(light, other)).result, SAME);
});

test('a blurred cap matches its own design, but no other one', () => {
    const soft = describeCap(outOfFocus(photo(capT, { turn: 1.3, seed: 3 }), 3));
    assert.equal(compareCaps(soft, describe(capT)).result, SAME);
    assert.notEqual(compareCaps(soft, describe(capE)).result, SAME);
    const uneven = describeCap(outOfFocus(photo(capT, { turn: 2.4, seed: 3 }), 1, 3));
    assert.equal(compareCaps(uneven, describeCap(outOfFocus(photo(capT, { seed: 2 }), 1, 3)), samePhoto).result, SAME);
});

test('a crop that is not centred on the print still matches', () => {
    // As cut from a photo taken at an angle: the print of both caps is off to the same side
    const inner = base => design(RED, [ring(0.55, 0.06), ...base]);
    const one = describe(inner(letterT), { y: -0.13 });
    for (const turn of [0.8, 2, Math.PI, 4.5]) {
        assert.equal(compareCaps(describe(inner(letterT), { turn, y: -0.13, seed: 5 }), one, samePhoto).result, SAME, `turned by ${turn}`);
        assert.notEqual(compareCaps(describe(inner(letterE), { turn, y: -0.13, seed: 5 }), one, samePhoto).result, SAME);
    }
});

test('plain caps are told apart by color, and from faint print', () => {
    const plain = describe(plainRed);
    assert.equal(compareCaps(describe(plainRed, { turn: 2, seed: 5 }), plain, samePhoto).result, SAME);
    assert.equal(compareCaps(describe(design(BLUE, [])), plain).result, DIFFERENT);
    assert.notEqual(compareCaps(describe(design([170, 75, 45], [])), plain, samePhoto).result, SAME);
    const faint = design(RED, letterE, [190, 65, 70]);
    assert.notEqual(compareCaps(describe(faint), plain, samePhoto).result, SAME);
});

test('caps of a few pixels are never called the same', () => {
    const tiny = describe(capT, { size: 24 });
    assert.equal(compareCaps(tiny, tiny, samePhoto).result, UNSURE);
});

test('a summary keeps what is needed to compare', () => {
    const cap = describe(capT, { turn: 1 });
    const other = describe(capE);
    const summary = summarizeCap(cap);
    assert.equal(coarseDistance(summary, other), coarseDistance(cap, other));
    assert.equal(restoreCap(summary).side, 128);
    assert.equal(compareCaps(restoreCap(summary), describe(capT)).result, SAME);
});

test('groupCaps puts equal designs together and keeps look-alikes apart', async () => {
    const designs = [capT, capE, plainRed];
    const kinds = [0, 1, 0, 2, 1, 0, 2, 1, 2, 0];
    const caps = kinds.map((kind, i) => describe(designs[kind], { turn: i * 1.7, seed: i + 1, x: 0.02 * (i % 3) }));
    const groups = await groupCaps(caps);
    assert.deepEqual(groups.map(group => group.map(i => kinds[i])).sort(), [[0, 0, 0, 0], [1, 1, 1], [2, 2, 2]]);
    assert.deepEqual(groups.map(group => group[0]), [0, 1, 3], 'the clearest cap comes first');
    assert.deepEqual(await groupCaps([]), []);
});

test('matchLibrary goes by artwork, not by average color', async () => {
    const entry = (id, cap, options) => ({ id, summary: summarizeCap(describe(cap, options)) });
    const dim = { gain: [0.9, 0.9, 0.86], seed: 9 };
    const library = [entry('plain', plainRed, dim), entry('E', capE, dim), entry('blue', design(BLUE, letterT), dim)];
    const scanned = [describe(capT, { turn: 1 }), describe(capT, { turn: 2, seed: 3 })];

    const [missing, present] = await matchLibrary([scanned, [describe(capE, { turn: 4 })]], library);
    assert.notEqual(missing?.result, SAME);
    assert.equal(present.id, 'E');
    assert.equal(present.result, SAME);

    const [found] = await matchLibrary([scanned], [...library, entry('T', capT, dim)]);
    assert.deepEqual([found.id, found.result], ['T', SAME]);
    // Entered twice: still the same cap
    const [twice] = await matchLibrary([scanned], [...library, entry('T', capT, dim), entry('T2', capT, { seed: 4 })]);
    assert.equal(twice.result, SAME);
    assert.deepEqual(await matchLibrary([scanned], []), [null]);
});
