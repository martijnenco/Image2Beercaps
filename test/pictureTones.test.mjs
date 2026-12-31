import test from 'node:test';
import assert from 'node:assert/strict';
import { findColorTones } from '../js/colorTones.js';
import { FOCUS_WEIGHT, focusImportance } from '../js/focusArea.js';
import { buildLegibilityCosts, buildLegibilityPicture } from '../js/legibility.js';
import { normalizeViewingDistance, withPictureSettings } from '../js/matchingMode.js';
import { rgbToOklab } from '../js/oklab.js';
import { adaptTones, solvePicture } from '../js/pictureSearch.js';
import { fitTones, makeMonotone } from '../js/toneFit.js';

const SIZE = 16;
const dimensions = { width: SIZE, height: SIZE, layout: 'hex' };
const grid = value => Array.from({ length: SIZE * SIZE }, (_, i) => value(i % SIZE, Math.floor(i / SIZE)));
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const grey = v => ({ r: v, g: v, b: v });

const isDisc = grid((x, y) => Math.hypot(x - 7.5, y - 7.5) < 4.5);
// Red and green with (almost) the same OKLab lightness
const RED = { r: 208, g: 88, b: 80 };
const GREEN = { r: 90, g: 150, b: 75 };
const discCells = isDisc.map(inside => ({ color: inside ? RED : GREEN }));
// One very common cap and a few of many others
const caps = [
    { color: { r: 20, g: 95, b: 55 }, quantity: 150 },
    ...[20, 60, 100, 140, 180, 220, 245].map(v => ({ color: grey(v), quantity: 20 }))
];

async function solve(cells, distance = 'away', focus = null) {
    return solvePicture({
        costs: buildLegibilityCosts(cells, caps, dimensions),
        cellCount: cells.length,
        typeCount: caps.length,
        capacities: caps.map(cap => cap.quantity),
        picture: await withPictureSettings(buildLegibilityPicture, distance, focus)(cells, caps, dimensions)
    });
}
const lightnessOf = assignment => Array.from(assignment, type => rgbToOklab(caps[type].color).L);

test('a shape that differs only in hue becomes visible in light and dark', async () => {
    assert.ok(Math.abs(rgbToOklab(RED).L - rgbToOklab(GREEN).L) < 0.02);
    const shown = lightnessOf(await solve(discCells));
    const inside = mean(shown.filter((_, i) => isDisc[i]));
    const outside = mean(shown.filter((_, i) => !isDisc[i]));
    assert.ok(Math.abs(inside - outside) > 0.2, `${inside} vs ${outside}`);
});

test('color shifts keep light and dark, and leave images with enough contrast alone', () => {
    // Red disc, on green that is clearly lighter or darker in places
    const mixed = grid((x, y) => {
        const { L, a, b } = rgbToOklab(isDisc[y * SIZE + x] ? RED : GREEN);
        return { L: L + (y < 3 ? 0.15 : 0), a, b };
    });
    for (const tones of findColorTones(mixed, dimensions)) {
        for (let y = 2, x = 0; x < SIZE; x++) assert.ok(tones[y * SIZE + x] > tones[(y + 1) * SIZE + x]);
    }
    const darkDisc = isDisc.map(inside => rgbToOklab(inside ? grey(30) : { r: 230, g: 200, b: 180 }));
    assert.deepEqual(findColorTones(darkDisc, dimensions), [Float64Array.from(darkDisc, lab => lab.L)]);
});

test('color shifts add no edges to a smooth change of hue', () => {
    const smooth = grid(x => ({ L: 0.6, a: 0.1 * Math.cos(x / 5), b: 0.1 * Math.sin(x / 5) }));
    const options = findColorTones(smooth, dimensions);
    for (const tones of options) {
        const steps = Array.from({ length: SIZE - 1 }, (_, x) => Math.abs(tones[x + 1] - tones[x]));
        assert.ok(Math.max(...steps) <= 0.021, `${Math.max(...steps)}`); // hue changes by 0.02 per cell
    }
});

test('makeMonotone finds the closest non-decreasing values', () => {
    assert.deepEqual(makeMonotone([1, 3, 2, 4], [1, 1, 1, 1]), [1, 2.5, 2.5, 4]);
    assert.deepEqual(makeMonotone([3, 0], [1, 2]), [1, 1]);
});

test('fitted tones follow the caps without losing contrast', () => {
    const flat = new Float64Array(20).fill(0.5);
    fitTones(flat, new Float64Array(20).fill(0.8)).forEach(tone => assert.ok(Math.abs(tone - 0.8) < 1e-12));

    const tones = Float64Array.from({ length: 100 }, (_, i) => (i * 37 % 100) / 100);
    const shown = tones.map((tone, i) => i % 9 === 0 ? NaN : tone < 0.5 ? 0.3 : 0.35 + 0.1 * Math.sin(i));
    const fitted = fitTones(tones, shown);
    const order = [...tones.keys()].sort((i, k) => tones[i] - tones[k]);
    for (let n = 1; n < 100; n++) {
        const [i, k] = [order[n - 1], order[n]];
        assert.ok(fitted[k] - fitted[i] >= tones[k] - tones[i] - 1e-12);
    }
    assert.deepEqual(fitTones(tones, new Float64Array(100).fill(NaN)), tones);
});

test('adapting the tones only changes the lightness part of the costs', () => {
    const cells = grid(x => ({ color: grey(x * 16) }));
    const costs = buildLegibilityCosts(cells, caps, dimensions);
    const extra = costs.map((_, n) => n % 7 / 100); // e.g. costs for rotated artwork
    const picture = buildLegibilityPicture(cells, caps, dimensions);
    const adapted = adaptTones({
        costs: costs.map((cost, n) => cost + extra[n]),
        cellCount: cells.length,
        typeCount: caps.length,
        capacities: caps.map(cap => cap.quantity),
        picture
    });
    assert.notDeepEqual(adapted.picture.targets, picture.targets);
    costs.forEach((cost, n) => {
        const i = Math.floor(n / caps.length) * 3;
        const cap = picture.capColors[n % caps.length * 3];
        const color = cost - (picture.targets[i] - cap) ** 2;
        const expected = color + (adapted.picture.targets[i] - cap) ** 2 + extra[n];
        assert.ok(Math.abs(adapted.costs[n] - expected) < 1e-12);
    });
});

test('close up gives calmer areas than from a distance', async () => {
    const roughness = async distance => {
        const shown = lightnessOf(await solve(discCells, distance));
        const steps = [];
        for (let i = 0; i + 1 < shown.length; i++) {
            if (i % SIZE < SIZE - 1 && isDisc[i] === isDisc[i + 1]) steps.push(Math.abs(shown[i + 1] - shown[i]));
        }
        return mean(steps);
    };
    assert.ok(await roughness('close') < 0.7 * await roughness('away'));
    assert.equal(normalizeViewingDistance('close'), 'close');
    for (const junk of [null, 'junk', 'toString']) assert.equal(normalizeViewingDistance(junk), 'away');
});

test('the important area maps to the cells under it', () => {
    // 4 x 2 square cells, exactly filling a 400 x 200 image
    const size = { width: 4, height: 2, layout: 'square' };
    const isMarked = weights => [...weights].map(weight => weight > (1 + FOCUS_WEIGHT) / 2);
    const right = focusImportance({ left: 0.5, top: 0, right: 1, bottom: 1 }, size, 400, 200);
    assert.deepEqual(isMarked(right), [false, false, true, true, false, false, true, true]);
    // Centred on a wider image: the grid only covers the middle 400 of 800 pixels
    const wide = focusImportance({ left: 0, top: 0, right: 0.5, bottom: 1 }, size, 800, 200);
    assert.deepEqual(isMarked(wide), [true, true, false, false, true, true, false, false]);
});

test('the important area fades out without a step', () => {
    const size = { width: 40, height: 40, layout: 'square' };
    const importance = box => focusImportance(box, size, 400, 400);
    const across = (weights, row) => [...weights.slice(row * 40, (row + 1) * 40)];
    const largestStep = values => Math.max(...values.slice(1).map((value, i) => Math.abs(value - values[i])));

    const middle = importance({ left: 0.3, top: 0.3, right: 0.7, bottom: 0.7 });
    const row = across(middle, 20);
    assert.ok(largestStep(row) < 0.1 * FOCUS_WEIGHT, `${largestStep(row)}`);
    assert.ok(row[20] > 2.5 && row[0] < 1.2, `${row[20]} and ${row[0]}`);
    for (let x = 1; x <= 19; x++) assert.ok(row[x] > row[x - 1]);

    // Thinner than a cap
    const line = importance({ left: 0, top: 0.5, right: 1, bottom: 0.51 });
    const down = Array.from({ length: 40 }, (_, y) => line[y * 40]);
    assert.ok(Math.max(...down) > 1.3 && largestStep(down) < 0.1 * FOCUS_WEIGHT, `${down}`);

    // Nothing to fade to beyond the border of the image
    const half = across(importance({ left: 0, top: 0, right: 0.5, bottom: 1 }), 0);
    assert.ok(half[0] > 0.9 * FOCUS_WEIGHT);
    for (let x = 1; x < 40; x++) assert.ok(half[x] < half[x - 1]);
    const all = importance({ left: 0, top: 0, right: 1, bottom: 1 });
    assert.ok(all.every(weight => weight === FOCUS_WEIGHT));
});

test('the important area gets the better caps, the rest stays recognizable', async () => {
    // The same stripes left and right; not enough suitable caps for both
    const cells = grid((x, y) => ({ color: grey(60 + 150 * (0.5 + 0.5 * Math.sin(y * 0.8))) }));
    const isLeft = i => i % SIZE < SIZE / 2;
    const focus = { box: { left: 0, top: 0, right: 0.5, bottom: 1 }, imageWidth: 100, imageHeight: 88 };
    const common = caps.findIndex(cap => cap.quantity === 150);
    const commonLeft = assignment => assignment.filter((type, i) => type === common && isLeft(i)).length;
    const plain = await solve(cells);
    const focused = await solve(cells, 'away', focus);
    assert.ok(commonLeft(focused) < 0.85 * commonLeft(plain), `${commonLeft(focused)} vs ${commonLeft(plain)}`);

    const shown = lightnessOf(focused);
    const right = [...shown.keys()].filter(i => !isLeft(i));
    const lightRows = right.filter(i => cells[i].color.r > 160).map(i => shown[i]);
    const darkRows = right.filter(i => cells[i].color.r < 110).map(i => shown[i]);
    assert.ok(mean(lightRows) - mean(darkRows) > 0.1);
});
