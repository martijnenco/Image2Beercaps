import test from 'node:test';
import assert from 'node:assert/strict';
import { buildColorCosts } from '../js/gridGenerator.js';
import { buildLegibilityCosts, createToneMap, prepareLegibility } from '../js/legibility.js';
import { normalizeMatchingMode } from '../js/matchingMode.js';
import { rgbToOklab } from '../js/oklab.js';
import { solveByType } from '../js/typeSolver.js';

const grey = v => ({ r: v, g: v, b: v });
const near = (actual, expected, tolerance = 1e-3) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not close to ${expected}`);
const range = values => Math.max(...values) - Math.min(...values);
const ramp = (n, from, to) => Array.from({ length: n }, (_, i) => from + (to - from) * i / (n - 1));

function solve(buildCosts, cells, caps) {
    return [...solveByType({
        costs: buildCosts(cells, caps),
        cellCount: cells.length,
        typeCount: caps.length,
        capacities: caps.map(c => c.quantity)
    })];
}

test('OKLab matches the published reference values', () => {
    const white = rgbToOklab(grey(255));
    near(white.L, 1);
    near(white.a, 0);
    near(white.b, 0);
    assert.deepEqual(Object.values(rgbToOklab(grey(0))).map(Math.abs), [0, 0, 0]);
    const red = rgbToOklab({ r: 255, g: 0, b: 0 });
    near(red.L, 0.628);
    near(red.a, 0.2249);
    near(red.b, 0.1258);
});

test('squeezes and stretches image tones to the range of the caps', () => {
    const squeezed = ramp(100, 0, 1).map(createToneMap(ramp(100, 0, 1), [0.4, 0.5, 0.6], [100, 100, 100]));
    near(Math.min(...squeezed), 0.4);
    near(Math.max(...squeezed), 0.6);

    const cells = ramp(100, 0.4, 0.6);
    const stretched = cells.map(createToneMap(cells, [0.1, 0.5, 0.9], [100, 100, 100]));
    assert.ok(range(stretched) > 0.5, `range ${range(stretched)}`);
});

test('never reverses tones', () => {
    const cells = [0.9, 0.1, 0.5, 0.51, 0.1, 0.7];
    for (const [caps, quantities] of [[[0.2, 0.8], [6, 6]], [[0.8, 0.79], [5, 1]], [[0.3], [6]], [[0.1, 0.9], [1, 2]]]) {
        const map = createToneMap(cells, caps, quantities);
        const targets = ramp(50, 0, 1).map(map);
        targets.forEach((t, i) => {
            assert.ok(Number.isFinite(t) && t >= Math.min(...caps) && t <= Math.max(...caps));
            assert.ok(i === 0 || t >= targets[i - 1]);
        });
    }
});

test('a single outlier cap hardly changes the mapping, a whole stack does', () => {
    const cells = ramp(200, 0, 1);
    const middleOf = blackCaps => createToneMap(cells, [0.05, 0.5, 0.9], [blackCaps, 200, 200])(0.25);
    near(middleOf(1), middleOf(0), 0.05);
    assert.ok(middleOf(0) - middleOf(50) > 0.2);
});

test('keeps noise in an almost uniform image small', () => {
    const cells = ramp(100, 0.60, 0.61);
    const targets = cells.map(createToneMap(cells, [0.1, 0.9], [100, 100]));
    assert.ok(range(targets) < 0.015, `range ${range(targets)}`);
    near(targets[50], 0.605, 0.005);
    const uniform = createToneMap([0.6, 0.6], [0.1, 0.9], [2, 2]);
    near(uniform(0.6), 0.6);
});

test('works without cells, without caps and with caps of one lightness', () => {
    assert.equal(createToneMap([], [0.5], [1])(0.3), 0.3);
    assert.equal(createToneMap([0.3], [0.5], [0])(0.3), 0.3);
    near(createToneMap([0.1, 0.9], [0.5], [2])(0.9), 0.5, 1e-9);
    assert.equal(buildLegibilityCosts([], []).length, 0);
});

test('keeps the original cell colors next to the mapped targets', () => {
    const cells = ramp(20, 0, 255).map(v => ({ color: grey(v) }));
    const { cellLab, capLab, targetLightness } = prepareLegibility(cells, [{ color: grey(100), quantity: '20' }]);
    near(cellLab[19].L, 1);
    near(targetLightness[19], capLab[0].L, 1e-9);
});

test('prefers the right lightness over the right hue', () => {
    const cells = [{ color: { r: 150, g: 30, b: 30 } }, { color: { r: 250, g: 160, b: 160 } }];
    const caps = [
        { color: { r: 40, g: 60, b: 120 }, quantity: 1 }, // dark blue
        { color: { r: 150, g: 230, b: 200 }, quantity: 1 }, // light green
        { color: { r: 215, g: 90, b: 90 }, quantity: 2 } // medium red
    ];
    assert.deepEqual(solve(buildColorCosts, cells, caps), [2, 2]);
    assert.deepEqual(solve(buildLegibilityCosts, cells, caps), [0, 1]);
});

test('dark tones do not all go to an abundant cap while other caps lie unused', () => {
    // A dim image: every tone is closest to the abundant dark red
    const cells = ramp(60, 30, 90).map(v => ({ color: { r: v + 40, g: v * 0.6, b: v * 0.6 } }));
    const caps = [
        { color: { r: 110, g: 35, b: 35 }, quantity: 60 },
        ...ramp(10, 10, 240).map(v => ({ color: grey(Math.round(v)), quantity: 4 }))
    ];
    const abundant = buildCosts => solve(buildCosts, cells, caps).filter(type => type === 0).length;
    assert.ok(abundant(buildLegibilityCosts) < abundant(buildColorCosts) * 0.75,
        `${abundant(buildLegibilityCosts)} vs ${abundant(buildColorCosts)}`);
});

test('unknown matching values fall back to the readable picture', () => {
    assert.equal(normalizeMatchingMode('closest'), 'closest');
    for (const value of [null, undefined, '', 'toString', 'old']) {
        assert.equal(normalizeMatchingMode(value), 'readable');
    }
});
