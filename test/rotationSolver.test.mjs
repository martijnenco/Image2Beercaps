import test from 'node:test';
import assert from 'node:assert/strict';
import { buildColorCosts, generateMosaicOptimized } from '../js/gridGenerator.js';
import { sampleCellColors } from '../js/imageSampling.js';
import { buildLegibilityCosts, buildLegibilityPicture } from '../js/legibility.js';
import { capFeatures, cellFeatures, bestAngle } from '../js/orientation.js';
import { rgbToOklab } from '../js/oklab.js';
import { rotationTable, jointCosts, STRUCTURE_WEIGHT } from '../js/rotationSolver.js';
import { runJob } from '../js/solverJobs.js';

/** Image of cells side by side, each from a function of position (-1 to 1, y down) */
function makeImage(cells, size = 40) {
    const width = cells.length * size;
    const data = new Uint8ClampedArray(width * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < width; x++) {
            const color = cells[Math.floor(x / size)]((x % size + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
            data.set([...color, 255], (y * width + x) * 4);
        }
    }
    return { data, width, height: size };
}

const plain = level => () => [level, level, level];
/** Light towards the given direction (degrees clockwise from the right), dark opposite */
const half = (direction, light, dark) => (x, y) =>
    x * Math.cos(direction * Math.PI / 180) + y * Math.sin(direction * Math.PI / 180) > 0
        ? [light, light, light] : [dark, dark, dark];
const grey = level => ({ r: level, g: level, b: level });

const lightness = level => rgbToOklab(grey(level)).L;

/** Channels in which the artwork is compared, scaled like RGB */
const KIND_COLORS = {
    distance: null,
    oklab: color => {
        const { L, a, b } = rgbToOklab(color);
        return [L, a * Math.sqrt(0.1), b * Math.sqrt(0.1)].map(v => v * 255 * Math.sqrt(3));
    }
};

/** Square image turned clockwise around its centre */
function turnImage({ data, width: size }, degrees) {
    const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
    return makeImage([(x, y) => {
        const at = v => Math.max(0, Math.min(size - 1, Math.floor((v + 1) / 2 * size)));
        const i = (at(y * cos - x * sin) * size + at(x * cos + y * sin)) * 4;
        return data.slice(i, i + 3);
    }], size * 2);
}

function random(seed) {
    return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

const MODES = {
    distance: { buildCosts: buildColorCosts },
    oklab: { buildCosts: buildLegibilityCosts, buildPicture: buildLegibilityPicture }
};

function makeProblem(kind, target, caps, capacities, usePicture = true) {
    const gridDimensions = { width: target.width / target.height, height: 1, layout: 'square' };
    const cells = sampleCellColors(target, gridDimensions);
    const beercaps = caps.map(({ color }, j) => ({ color, quantity: capacities[j] }));
    const { buildCosts, buildPicture } = MODES[kind];
    return {
        costs: buildCosts(cells, beercaps),
        cellCount: cells.length,
        typeCount: caps.length,
        capacities,
        ...(buildPicture && usePicture && { picture: buildPicture(cells, beercaps, gridDimensions) }),
        rotation: { target, gridDimensions, capImages: caps.map(cap => cap.image), kind }
    };
}

for (const kind of ['distance', 'oklab']) {
    test(`a half-dark cap goes to the edge although its color fits elsewhere (${kind})`, async () => {
        // By color alone the half-dark cap belongs in the plain cell, and the plain cap on the edge
        const target = makeImage([plain(128), half(90, 226, 40)]);
        const caps = [
            { image: makeImage([half(0, 220, 36)], 64), color: grey(128) },
            { image: makeImage([plain(134)], 64), color: grey(134) }
        ];
        const { rotation, ...problem } = makeProblem(kind, target, caps, [1, 1]);
        const withoutRotation = await runJob(problem.picture ? 'solvePicture' : 'solveByType', problem, () => {});
        assert.deepEqual(Array.from(withoutRotation), [0, 1]);

        const progress = [];
        const { assignment, angles } = await runJob('solveWithRotation', structuredClone({ ...problem, rotation }), x => progress.push(x));
        assert.deepEqual(Array.from(assignment), [1, 0]);
        assert.deepEqual(Array.from(angles), [0, 90]);
        assert.ok(progress.every((x, k) => k === 0 || x >= progress[k - 1]));
        assert.equal(progress.at(-1), 1);
    });

    test(`equals brute force over assignments and angles (${kind})`, async () => {
        const next = random(kind === 'oklab' ? 21 : 22);
        const steps = 8;
        let moved = 0;
        for (let round = 0; round < 12; round++) {
            const art = () => half(Math.floor(next() * steps) * 360 / steps, 130 + 120 * next(), 120 * next());
            const target = makeImage(Array.from({ length: 4 }, art));
            const caps = Array.from({ length: 3 }, () => {
                const image = makeImage([art()], 64);
                return { image, color: sampleCellColors(image, { width: 1, height: 1, layout: 'square' })[0].color };
            });
            const capacities = [2, 1, 2];
            const problem = makeProblem(kind, target, caps, capacities, false);
            problem.rotation.steps = steps;

            // Error at every angle, from caps that are drawn turned and may not turn further
            const cells = cellFeatures(target, problem.rotation.gridDimensions, 1, KIND_COLORS[kind]);
            const errorAt = (cell, type, step) => {
                const turned = capFeatures([turnImage(caps[type].image, step * 360 / steps)], 1, KIND_COLORS[kind]);
                return bestAngle(cells, cell, turned, 0).error;
            };
            const cellCosts = Array.from({ length: 4 }, (_, cell) => caps.map((_, type) => {
                const cost = problem.costs[cell * 3 + type];
                return Array.from({ length: steps }, (_, step) => {
                    const error = STRUCTURE_WEIGHT * errorAt(cell, type, step);
                    return kind === 'oklab' ? cost + error / (3 * 255 ** 2) : Math.sqrt(cost ** 2 + 3 * error);
                });
            }));
            let best = Infinity;
            for (let code = 0; code < 81; code++) {
                const types = [0, 1, 2, 3].map(cell => Math.floor(code / 3 ** cell) % 3);
                if (capacities.some((count, type) => types.filter(t => t === type).length > count)) continue;
                best = Math.min(best, types.reduce((sum, type, cell) => sum + Math.min(...cellCosts[cell][type]), 0));
            }

            const { assignment, angles } = await runJob('solveWithRotation', problem, () => {});
            const found = assignment.reduce((sum, type, cell) => sum + cellCosts[cell][type][angles[cell] * steps / 360], 0);
            assert.ok(Math.abs(found - best) <= 0.02 * best, `round ${round}: ${found}, best ${best}`);
            const { rotation, ...plainProblem } = problem;
            if ((await runJob('solveByType', plainProblem, () => {})).some((type, cell) => type !== assignment[cell])) moved++;
        }
        assert.ok(moved > 0, 'artwork should change some assignments');
    });

    test(`artwork is measured in the unit of the costs (${kind})`, () => {
        // A cap with halves that are lighter and darker than the plain cell by the same amount is
        // as far off as a plain cap that differs by that amount everywhere
        const target = makeImage([plain(128)]);
        const grid = { width: 1, height: 1, layout: 'square' };
        const { errors } = rotationTable({ target, gridDimensions: grid, capImages: [makeImage([half(0, 148, 108)], 64)], kind });
        const [joint] = jointCosts([0], errors, kind, 1);
        const cells = [{ color: grey(128) }];
        const expected = kind === 'distance'
            ? buildColorCosts(cells, [{ color: grey(148) }])[0]
            : [148, 108].reduce((sum, level) => sum + (lightness(level) - lightness(128)) ** 2 / 2, 0);
        assert.ok(Math.abs(joint / expected - 1) < 0.1, `${joint}, expected ${expected}`);
    });
}

test('cells without a cap have angle 0', async () => {
    const target = makeImage([half(90, 220, 30), half(180, 220, 30)]);
    const image = makeImage([half(0, 220, 30)], 64);
    const problem = makeProblem('distance', target, [{ image, color: grey(125) }], [1]);
    const { assignment, angles } = await runJob('solveWithRotation', problem, () => {});
    assert.deepEqual(Array.from(assignment).sort(), [-1, 0]);
    assignment.forEach((type, cell) => assert.equal(angles[cell], type < 0 ? 0 : [90, 180][cell]));
});

test('rotation off only looks at colors, never at cap images', async t => {
    const target = makeImage([plain(128), half(90, 226, 40)]);
    globalThis.document = {
        createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => target }) })
    };
    t.after(() => { delete globalThis.document; });
    // There is no Image class here, so loading cap images would fail
    const caps = [128, 134].map((level, id) => ({ id, name: '', color: grey(level), quantity: 1, imageData: 'data:x' }));
    for (const kind of ['distance', 'oklab']) {
        const options = { ...MODES[kind], costKind: kind };
        const { grid } = await generateMosaicOptimized(target, caps, { width: 2, height: 1, layout: 'square' }, null, options);
        assert.deepEqual(grid[0].map(cell => [cell.beercapId, cell.angle]), [[0, 0], [1, 0]]);
    }
});

test('6000 cells and 100 types take a few seconds at most', async () => {
    const next = random(4);
    const target = makeImage([(x, y) => [128 + 100 * Math.sin(9 * x), 128 + 100 * Math.cos(7 * y), 128]], 800);
    const capImages = Array.from({ length: 100 }, () => makeImage([half(360 * next(), 255 * next(), 255 * next())], 64));
    const gridDimensions = { width: 80, height: 75, layout: 'square' };
    const beercaps = capImages.map(() => ({ color: grey(255 * next()) }));
    const start = performance.now();
    await runJob('solveWithRotation', {
        costs: buildColorCosts(sampleCellColors(target, gridDimensions), beercaps),
        cellCount: 6000,
        typeCount: 100,
        capacities: capImages.map(() => 65),
        rotation: { target, gridDimensions, capImages, kind: 'distance' }
    }, () => {});
    assert.ok(performance.now() - start < 12000);
});
