import test from 'node:test';
import assert from 'node:assert/strict';
import { cellCentre } from '../js/geometry.js';
import { runJob } from '../js/solverJobs.js';
import { capFeatures, cellFeatures, bestAngle, angleTable, assignedAngles, centreSquare } from '../js/orientation.js';

const RAD = Math.PI / 180;
const ONE_CELL = { width: 1, height: 1, layout: 'square' };

/** Image from a function of position; -1 to 1 spans the image, y points down */
function makeImage(size, colorAt, height = size) {
    const data = new Uint8ClampedArray(size * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < size; x++) {
            const sum = [0, 0, 0];
            for (const dx of [0.25, 0.75]) {
                for (const dy of [0.25, 0.75]) {
                    const color = colorAt((x + dx) / size * 2 - 1, (y + dy) / height * 2 - 1);
                    for (let c = 0; c < 3; c++) sum[c] += color[c] / 4;
                }
            }
            data.set([...sum, 255], (y * size + x) * 4);
        }
    }
    return { data, width: size, height };
}

/** Light towards the given screen direction (degrees clockwise from the right), dark opposite */
const half = (direction, light = [230, 230, 230], dark = [20, 20, 20]) => (x, y) =>
    x * Math.cos(direction * RAD) + y * Math.sin(direction * RAD) > 0 ? light : dark;

/** Best angle of one cap over one whole image */
const angleOf = (cap, target, steps) =>
    bestAngle(cellFeatures(target, ONE_CELL, steps), 0, capFeatures([cap], steps), 0).angle;

/** Repeatable random numbers */
function random(seed) {
    return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

/** Smooth random artwork as a function of position */
function smoothArt(next) {
    const waves = Array.from({ length: 3 }, () => Array.from({ length: 4 }, () =>
        [15 + 10 * next(), 3 * (next() - 0.5), 3 * (next() - 0.5), 7 * next()]));
    return (x, y) => waves.map(channel => channel.reduce((sum, [size, fx, fy, phase]) =>
        sum + size * Math.sin(fx * x + fy * y + phase), 128));
}

test('a half-dark cap is turned clockwise to follow edges in every direction', () => {
    for (const stored of [0, 90, 195]) {
        const cap = makeImage(64, half(stored));
        for (let direction = 0; direction < 360; direction += 15) {
            const target = makeImage(40, half(direction));
            assert.equal(angleOf(cap, target), (direction - stored + 360) % 360, `${stored} -> ${direction}`);
        }
    }
});

test('the number of steps limits the angles', () => {
    const cap = makeImage(64, half(0));
    const target = makeImage(40, half(100));
    assert.equal(angleOf(cap, target, 4), 90);
    assert.equal(angleOf(cap, target, 8), 90);
    assert.equal(angleOf(cap, target, 12), 90);
    assert.equal(angleOf(cap, target, 36), 100);
    assert.equal(angleOf(cap, target, 1), 0);
    assert.throws(() => capFeatures([cap], 0), /steps/);
    assert.throws(() => bestAngle(cellFeatures(target, ONE_CELL, 8), 0, capFeatures([cap], 12), 0), /same number/);
});

test('edges between colors of the same lightness count too', () => {
    const cap = makeImage(64, half(0, [220, 60, 60], [40, 150, 60]));
    assert.equal(angleOf(cap, makeImage(40, half(135, [200, 70, 70], [50, 130, 70]))), 135);
});

test('turning without a real gain is left out', () => {
    const edge = makeImage(40, half(75));
    const flat = makeImage(40, () => [90, 120, 60]);
    const noise = random(3);
    const caps = {
        plain: makeImage(64, () => [200, 40, 40]),
        'slightly noisy': makeImage(64, () => [200, 40, 40].map(v => v + 16 * (noise() - 0.5))),
        ring: makeImage(64, (x, y) => Math.hypot(x, y) > 0.7 ? [20, 20, 20] : [240, 240, 240]),
        dot: makeImage(64, (x, y) => Math.hypot(x, y) < 0.4 ? [200, 0, 0] : [240, 240, 240])
    };
    for (const [name, cap] of Object.entries(caps)) assert.equal(angleOf(cap, edge), 0, name);
    assert.equal(angleOf(makeImage(64, half(0)), flat), 0, 'flat cell');
    assert.equal(angleOf(makeImage(64, half(0)), makeImage(40, half(0))), 0, 'already right');

    // A stripe looks the same after half a turn: take the smaller turn
    const stripe = direction => (x, y) =>
        Math.abs(x * Math.sin(direction * RAD) - y * Math.cos(direction * RAD)) < 0.3 ? [240, 240, 240] : [20, 20, 20];
    assert.equal(angleOf(makeImage(64, stripe(0)), makeImage(64, stripe(45))), 45);
    assert.equal(angleOf(makeImage(64, stripe(0)), makeImage(64, stripe(135))), 315);
});

for (const layout of ['square', 'hex']) {
    test(`the table equals a direct comparison of turned caps (${layout})`, () => {
        const next = random(11);
        const grid = { width: 3, height: 2, layout };
        const radius = 30;
        const width = layout === 'hex' ? 210 : 180;
        const height = layout === 'hex' ? 112 : 120;
        const pictureArt = smoothArt(next);
        // Units of the art: one cap radius
        const toArt = (x, y) => pictureArt((x + 1) * width / 2 / radius - 3, (y + 1) * height / 2 / radius - 2);
        const picture = makeImage(width, toArt, height);
        const arts = Array.from({ length: 4 }, () => smoothArt(next));
        const images = arts.map((art, i) => makeImage([48, 64, 96, 150][i], art));

        // Error of a turned cap from many points spread evenly over the disc
        const points = Array.from({ length: 1500 }, (_, i) => {
            const distance = Math.sqrt((i + 0.5) / 1500);
            return [distance * Math.cos(i * 2.399963), distance * Math.sin(i * 2.399963)];
        });
        const directError = (cell, art, angle) => {
            const centre = cellCentre(Math.floor(cell / 3), cell % 3, layout);
            const cos = Math.cos(angle * RAD), sin = Math.sin(angle * RAD);
            const sums = [0, 0, 0];
            let squares = 0;
            for (const [x, y] of points) {
                const a = pictureArt(2 * centre.x + x - 3, 2 * centre.y + y - 2);
                const b = art(x * cos + y * sin, y * cos - x * sin);
                for (let c = 0; c < 3; c++) {
                    sums[c] += a[c] - b[c];
                    squares += (a[c] - b[c]) ** 2;
                }
            }
            return squares / points.length - sums.reduce((sum, v) => sum + (v / points.length) ** 2, 0);
        };

        for (const steps of [1, 5, 8, 24, 32]) {
            const cells = cellFeatures(picture, grid, steps);
            const caps = capFeatures(images, steps);
            const { angles, errors } = angleTable(cells, caps);
            assert.equal(angles.length, 24);
            let turned = 0;
            angles.forEach((angle, k) => {
                const cell = Math.floor(k / 4);
                const all = Array.from({ length: steps }, (_, i) => directError(cell, arts[k % 4], i * 360 / steps));
                const near = (a, b) => Math.abs(a - b) <= 0.02 * all[0] + 5;
                const step = Math.round(angle * steps / 360);
                assert.ok(near(errors[k], all[step]), `error ${errors[k]}, expected ${all[step]} (steps ${steps})`);
                const least = Math.min(...all);
                if (step) {
                    turned++;
                    assert.ok(near(errors[k], least), `error ${errors[k]}, best possible ${least}`);
                } else {
                    assert.ok(all[0] - least <= Math.max(48, 0.03 * all[0]) + 0.02 * all[0] + 5);
                }
            });
            assert.ok(steps === 1 ? turned === 0 : turned >= 12, `${turned} turned with ${steps} steps`);
        }
    });
}

test('table, single lookups, assigned caps and worker jobs agree', async () => {
    const next = random(5);
    const target = makeImage(120, smoothArt(next));
    const capImages = Array.from({ length: 5 }, () => makeImage(64, smoothArt(next)));
    const gridDimensions = { width: 4, height: 4, layout: 'square', offset: { x: 0.2, y: -0.1 } };
    const cells = cellFeatures(target, gridDimensions, 16);
    const caps = capFeatures(capImages, 16);
    const progress = [];
    const table = angleTable(cells, caps, x => progress.push(x));
    assert.equal(progress.at(-1), 1);
    for (let cell = 0; cell < 16; cell++) {
        for (let cap = 0; cap < 5; cap++) {
            const { angle, error } = bestAngle(cells, cell, caps, cap);
            assert.equal(table.angles[cell * 5 + cap], angle);
            assert.equal(table.errors[cell * 5 + cap], Math.fround(error));
        }
    }

    const assignments = Int32Array.from({ length: 16 }, (_, cell) => cell === 3 ? -1 : cell * 3 % 5);
    const expected = Array.from(assignments, (cap, cell) => cap < 0 ? 0 : table.angles[cell * 5 + cap]);
    assert.ok(new Set(expected).size > 3);
    assert.deepEqual(Array.from(assignedAngles(cells, caps, assignments)), expected);

    const payload = structuredClone({ target, gridDimensions, capImages, steps: 16 });
    assert.deepEqual(Array.from(await runJob('assignedAngles', { ...payload, assignments })), expected);
    assert.deepEqual(await runJob('angleTable', payload, () => {}), table);
});

test('cap images are cropped to their centre', () => {
    assert.deepEqual(centreSquare(100, 60), { x: 20, y: 0, size: 60 });
    assert.deepEqual(centreSquare(64, 64), { x: 0, y: 0, size: 64 });
    assert.deepEqual(centreSquare(30, 50), { x: 0, y: 10, size: 30 });
});

test('3000 cells and 100 types take a few seconds at most', () => {
    const next = random(9);
    const target = makeImage(1000, smoothArt(next));
    const capImages = Array.from({ length: 100 }, () => makeImage(64, smoothArt(next)));
    const start = performance.now();
    angleTable(cellFeatures(target, { width: 60, height: 50, layout: 'square' }), capFeatures(capImages));
    assert.ok(performance.now() - start < 10000);
});
