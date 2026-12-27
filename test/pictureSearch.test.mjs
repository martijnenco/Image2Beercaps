import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMosaicOptimized } from '../js/gridGenerator.js';
import { buildLegibilityCosts, buildLegibilityPicture } from '../js/legibility.js';
import { rgbToOklab } from '../js/oklab.js';
import { createPictureScore } from '../js/pictureScore.js';
import { adaptTones, improvePicture, solvePicture } from '../js/pictureSearch.js';
import { solveByType } from '../js/typeSolver.js';

function createRandom(seed) {
    let state = seed;
    return () => (state = state * 16807 % 2147483647) / 2147483647;
}

/** Problem with random cell colors, caps and quantities */
function randomProblem({ cols, rows, layout, seed, quantities }) {
    const random = createRandom(seed);
    const color = () => ({ r: random() * 255, g: random() * 255, b: random() * 255 });
    const cells = Array.from({ length: cols * rows }, () => ({ color: color() }));
    const caps = quantities.map(quantity => ({ color: color(), quantity }));
    return problemFor(cells, caps, { width: cols, height: rows, layout });
}

function problemFor(cells, caps, dimensions) {
    return {
        costs: buildLegibilityCosts(cells, caps),
        cellCount: cells.length,
        typeCount: caps.length,
        capacities: caps.map(cap => cap.quantity),
        picture: buildLegibilityPicture(cells, caps, dimensions)
    };
}

function scoreOf(problem, assignment, extra = {}) {
    const score = createPictureScore({ ...problem.picture, costs: problem.costs, ...extra });
    score.setAssignment(assignment);
    return score.total();
}

const usage = (assignment, typeCount) =>
    Array.from({ length: typeCount }, (_, type) => assignment.filter(t => t === type).length);

for (const layout of ['square', 'hex']) {
    test(`changes of the score match a full recalculation (${layout})`, () => {
        const random = createRandom(5);
        const problem = randomProblem({ cols: 9, rows: 8, layout, seed: 11, quantities: [30, 20, 20, 9, 5] });
        const pick = n => Math.floor(random() * n);
        const importance = Float64Array.from({ length: 72 }, () => 0.2 + 2 * random());
        const score = createPictureScore({ ...problem.picture, costs: problem.costs, importance });
        const assignment = Array.from({ length: 72 }, () => pick(5));
        assignment[20] = -1; // a cell without a cap
        score.setAssignment(assignment);

        let expected = score.total();
        for (let n = 0; n < 1500; n++) {
            const i = pick(72);
            // Half of the partners are close, where the two cells influence each other
            const k = random() < 0.5 ? pick(72) : Math.min(71, i + pick(4) + 9 * pick(4));
            if (i === k || i === 20 || k === 20) continue;
            if (random() < 0.5) {
                expected += score.swapDelta(i, k);
                score.swap(i, k);
                [assignment[i], assignment[k]] = [assignment[k], assignment[i]];
            } else {
                const type = pick(5);
                expected += score.replaceDelta(i, type);
                score.replace(i, type);
                assignment[i] = type;
            }
            if (n % 10 === 0) {
                const full = scoreOf(problem, assignment, { importance });
                assert.ok(Math.abs(expected - full) < 1e-8, `move ${n}: ${expected} vs ${full}`);
                assert.ok(Math.abs(score.total() - full) < 1e-8);
            }
        }
        assert.deepEqual([...score.assignment], assignment);
    });
}

test('without the other terms the score is the sum of the costs', () => {
    const problem = randomProblem({ cols: 4, rows: 3, layout: 'hex', seed: 2, quantities: [6, 6, 6] });
    const assignment = solveByType(problem);
    const sum = assignment.reduce((total, type, i) => total + problem.costs[i * 3 + type], 0);
    const weights = { evenness: 0, neighbours: 0, outlines: 0 };
    assert.ok(Math.abs(scoreOf(problem, assignment, { weights }) - sum) < 1e-9);
    assert.ok(scoreOf(problem, assignment) > sum);
});

test('respects quantities, never gets worse and always gives the same result', () => {
    const cases = [
        { cols: 12, rows: 10, layout: 'hex', seed: 1, quantities: [100, 20, 15, 10, 5, 3, 1, 0, 40] },
        { cols: 12, rows: 10, layout: 'square', seed: 2, quantities: [60, 30, 20, 10] }, // no spare caps
        { cols: 12, rows: 10, layout: 'hex', seed: 3, quantities: [50, 30, 10] }, // too few caps
        { cols: 1, rows: 7, layout: 'hex', seed: 4, quantities: [3, 9] },
        { cols: 1, rows: 1, layout: 'square', seed: 5, quantities: [1, 1] },
        { cols: 3, rows: 3, layout: 'square', seed: 6, quantities: [9] },
        { cols: 3, rows: 3, layout: 'square', seed: 7, quantities: [0, 0] }
    ];
    for (const options of cases) {
        const problem = randomProblem(options);
        const adapted = adaptTones(problem); // the score that solvePicture improves
        const start = solveByType(adapted);
        const result = solvePicture(problem);
        const used = usage(result, problem.typeCount);
        used.forEach((count, type) => assert.ok(count <= problem.capacities[type]));
        const total = problem.capacities.reduce((sum, count) => sum + count, 0);
        assert.equal(result.filter(type => type >= 0).length, Math.min(total, problem.cellCount));
        assert.ok(scoreOf(adapted, result) <= scoreOf(adapted, start) + 1e-12);
        assert.deepEqual(solvePicture(problem), result);
    }
});

test('never returns a mosaic worse than a good start', () => {
    const problem = randomProblem({ cols: 12, rows: 10, layout: 'hex', seed: 1, quantities: [80, 40, 30, 20] });
    const picture = { ...problem.picture, costs: problem.costs };
    const good = improvePicture({ picture, capacities: problem.capacities, assignment: solveByType(problem) });
    // Short searches rarely find a mosaic as good as this one again
    for (let seed = 1; seed <= 8; seed++) {
        const again = improvePicture({
            picture, capacities: problem.capacities, assignment: good.assignment, seed, moves: 5000
        });
        assert.ok(again.score <= good.score + 1e-9);
        assert.ok(Math.abs(again.score - scoreOf(problem, again.assignment)) < 1e-9);
    }
    assert.ok(good.score < good.startScore);
    assert.ok(Math.abs(good.score - scoreOf(problem, good.assignment)) < 1e-9);
});

// Dark letter on a light background. There are far more mid-tone red caps than any others.
const LETTER = [
    '................',
    '................',
    '....########....',
    '....########....',
    '....##....##....',
    '....##....##....',
    '....########....',
    '....########....',
    '....##..##......',
    '....##...##.....',
    '....##....##....',
    '....##.....##...',
    '................',
    '................'
];
const DARK = { r: 30, g: 40, b: 90 };
const LIGHT = { r: 245, g: 235, b: 205 };
const letterCells = LETTER.flatMap(row => [...row].map(c => ({ color: c === '#' ? DARK : LIGHT })));
const letterCaps = [
    { color: { r: 175, g: 35, b: 40 }, quantity: 200 },
    ...[20, 60, 100, 140, 180, 220, 240].map(v => ({ color: { r: v, g: v, b: v }, quantity: 14 }))
];
const letterSize = { width: 16, height: 14, layout: 'square' };

/** Lightness difference (light minus dark side) of the caps in each touching light/dark cell pair */
function outlineContrasts(assignment) {
    const lightness = Array.from(assignment, type => rgbToOklab(letterCaps[type].color).L);
    const isDark = i => letterCells[i].color === DARK;
    const contrasts = [];
    letterCells.forEach((_, i) => {
        for (const k of [i % 16 < 15 ? i + 1 : -1, i + 16]) {
            if (k < 0 || k >= letterCells.length || isDark(i) === isDark(k)) continue;
            contrasts.push(isDark(i) ? lightness[k] - lightness[i] : lightness[i] - lightness[k]);
        }
    });
    return contrasts;
}

test('keeps the outline of a letter that cell-by-cell matching loses', () => {
    const problem = problemFor(letterCells, letterCaps, letterSize);
    // A fifth of the contrast in the image, with the right side lighter
    const visible = assignment => {
        const contrasts = outlineContrasts(assignment);
        return contrasts.filter(contrast => contrast > 0.12).length / contrasts.length;
    };
    const before = visible(solveByType(problem));
    const after = visible(solvePicture(problem));
    assert.ok(before < 0.7, `before ${before}`);
    assert.ok(after > 0.95, `after ${after}`);
});

test('the outlines term puts contrast where the image has edges', () => {
    const problem = problemFor(letterCells, letterCaps, letterSize);
    const contrast = weights => {
        const contrasts = outlineContrasts(solvePicture({ ...problem, picture: { ...problem.picture, weights } }));
        return contrasts.reduce((sum, value) => sum + value, 0) / contrasts.length;
    };
    const without = contrast({ outlines: 0 });
    assert.ok(contrast({}) > without + 0.03, `${contrast({})} vs ${without}`);
});

test('spreads caps evenly over a flat area instead of in bands', () => {
    const cells = Array.from({ length: 144 }, () => ({ color: { r: 128, g: 128, b: 128 } }));
    const caps = [60, 200].map(v => ({ color: { r: v, g: v, b: v }, quantity: 72 }));
    const problem = problemFor(cells, caps, { width: 12, height: 12, layout: 'hex' });
    // Caps of the first type in each 4 x 4 block; 8 would be perfectly even
    const spread = assignment => {
        const counts = new Array(9).fill(0);
        assignment.forEach((type, i) => {
            if (type === 0) counts[Math.floor(i / 48) * 3 + Math.floor(i % 12 / 4)]++;
        });
        return Math.max(...counts) - Math.min(...counts);
    };
    assert.ok(spread(solveByType(problem)) >= 12);
    assert.ok(spread(solvePicture(problem)) <= 5, `${spread(solvePicture(problem))}`);
});

test('generateMosaicOptimized improves the picture only if asked to', async t => {
    const data = new Uint8ClampedArray(160 * 140 * 4);
    for (let y = 0; y < 140; y++) {
        for (let x = 0; x < 160; x++) {
            const { r, g, b } = LETTER[Math.floor(y / 10)][Math.floor(x / 10)] === '#' ? DARK : LIGHT;
            data.set([r, g, b, 255], (y * 160 + x) * 4);
        }
    }
    const image = { width: 160, height: 140, data };
    globalThis.document = {
        createElement: () => ({ getContext: () => ({ drawImage: () => {}, getImageData: () => image }) })
    };
    t.after(() => { delete globalThis.document; });
    const caps = letterCaps.map((cap, id) => ({ ...cap, id, name: String(id) }));
    const run = async options =>
        (await generateMosaicOptimized(image, caps, letterSize, null, options)).grid.flat().map(cell => cell.beercapId);

    const problem = problemFor(letterCells, caps, letterSize);
    const options = { buildCosts: buildLegibilityCosts };
    assert.deepEqual(await run(options), [...solveByType(problem)]);
    assert.deepEqual(await run({ ...options, buildPicture: buildLegibilityPicture }), [...solvePicture(problem)]);
});
