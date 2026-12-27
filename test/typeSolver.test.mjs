import test from 'node:test';
import assert from 'node:assert/strict';
import { solveByType } from '../js/typeSolver.js';

function rng(seed) {
    return () => {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

/** Check the constraints and return the total cost */
function check(problem, result) {
    const { costs, cellCount, typeCount, capacities } = problem;
    assert.ok(result instanceof Int32Array);
    assert.equal(result.length, cellCount);
    const used = new Array(typeCount).fill(0);
    let total = 0;
    let filled = 0;
    result.forEach((type, cell) => {
        if (type === -1) return;
        assert.ok(type >= 0 && type < typeCount);
        used[type]++;
        filled++;
        total += costs[cell * typeCount + type];
    });
    used.forEach((count, type) => assert.ok(count <= capacities[type], `type ${type} overused`));
    const available = Array.from(capacities).reduce((a, b) => a + b, 0);
    assert.equal(filled, Math.min(cellCount, available), 'fills as many cells as possible');
    return total;
}

function bruteForce({ costs, cellCount, typeCount, capacities }) {
    const left = Array.from(capacities);
    let skips = Math.max(0, cellCount - left.reduce((a, b) => a + b, 0));
    let best = Infinity;
    const visit = (cell, total) => {
        if (cell === cellCount) {
            best = Math.min(best, total);
            return;
        }
        if (skips > 0) {
            skips--;
            visit(cell + 1, total);
            skips++;
        }
        for (let j = 0; j < typeCount; j++) {
            if (left[j] === 0) continue;
            left[j]--;
            visit(cell + 1, total + costs[cell * typeCount + j]);
            left[j]++;
        }
    };
    visit(0, 0);
    return best;
}

/** Textbook Hungarian algorithm with one column per single cap, padded with zeros to a square */
function hungarian({ costs, cellCount, typeCount, capacities }) {
    const slots = Array.from(capacities).flatMap((count, j) => new Array(count).fill(j));
    const size = Math.max(cellCount, slots.length);
    const cost = (i, j) => (i < cellCount && j < slots.length ? costs[i * typeCount + slots[j]] : 0);
    const u = new Float64Array(size + 1);
    const v = new Float64Array(size + 1);
    const p = new Int32Array(size + 1);
    const way = new Int32Array(size + 1);
    for (let i = 1; i <= size; i++) {
        p[0] = i;
        let j0 = 0;
        const minv = new Float64Array(size + 1).fill(Infinity);
        const used = new Uint8Array(size + 1);
        do {
            used[j0] = 1;
            const i0 = p[j0];
            let delta = Infinity;
            let j1 = 0;
            for (let j = 1; j <= size; j++) {
                if (used[j]) continue;
                const cur = cost(i0 - 1, j - 1) - u[i0] - v[j];
                if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
                if (minv[j] < delta) { delta = minv[j]; j1 = j; }
            }
            for (let j = 0; j <= size; j++) {
                if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else { minv[j] -= delta; }
            }
            j0 = j1;
        } while (p[j0] !== 0);
        do { p[j0] = p[way[j0]]; j0 = way[j0]; } while (j0 !== 0);
    }
    let total = 0;
    for (let j = 1; j <= size; j++) total += cost(p[j] - 1, j - 1);
    return total;
}

const COST_KINDS = {
    real: r => r() * 100,
    negative: r => r() * 100 - 50,
    allNegative: r => -1 - r() * 100,
    ties: r => Math.floor(r() * 3),
    tiesAroundZero: r => Math.floor(r() * 3) - 1
};

function randomProblem(r, kind, cellCount, typeCount, capacities) {
    const costs = Float64Array.from({ length: cellCount * typeCount }, () => COST_KINDS[kind](r));
    return { costs, cellCount, typeCount, capacities };
}

/** Random capacities with the given sum; skewed puts most of them on one type */
function randomCapacities(r, typeCount, total, skewed) {
    const capacities = new Array(typeCount).fill(0);
    const main = Math.floor(r() * typeCount);
    for (let k = 0; k < total; k++) {
        capacities[skewed && r() < 0.8 ? main : Math.floor(r() * typeCount)]++;
    }
    return capacities;
}

test('matches brute force on small random problems', () => {
    const r = rng(1);
    for (const kind of Object.keys(COST_KINDS)) {
        for (let round = 0; round < 400; round++) {
            const cells = 1 + Math.floor(r() * 6);
            const types = 1 + Math.floor(r() * 4);
            const total = Math.floor(r() * (cells + 4)); // shortage, exact fit and spare caps
            const problem = randomProblem(r, kind, cells, types, randomCapacities(r, types, total, round % 2));
            const actual = check(problem, solveByType(problem));
            assert.ok(Math.abs(actual - bruteForce(problem)) < 1e-9, `${kind} ${JSON.stringify(problem)}`);
        }
    }
});

test('matches a per-cap Hungarian solver on medium problems', () => {
    const r = rng(2);
    for (const kind of Object.keys(COST_KINDS)) {
        for (const [cells, types, total] of [[80, 12, 80], [80, 12, 110], [80, 12, 60], [150, 25, 160]]) {
            for (const skewed of [false, true]) {
                const problem = randomProblem(r, kind, cells, types, randomCapacities(r, types, total, skewed));
                const actual = check(problem, solveByType(problem));
                assert.ok(Math.abs(actual - hungarian(problem)) < 1e-7, `${kind} ${cells}/${types}/${total}`);
            }
        }
    }
});

test('smooth costs with long chains of moves match the Hungarian solver', () => {
    // Cells and caps on a grey scale, with the wrong caps in stock: nearly every cap is contested
    const r = rng(3);
    for (const total of [200, 230, 170]) {
        const cellCount = 200;
        const typeCount = 30;
        const costs = new Float32Array(cellCount * typeCount);
        for (let i = 0; i < cellCount; i++) {
            for (let j = 0; j < typeCount; j++) costs[i * typeCount + j] = Math.abs(i / cellCount - (j / typeCount) ** 2) ** 1.5;
        }
        const problem = { costs, cellCount, typeCount, capacities: randomCapacities(r, typeCount, total, false) };
        assert.ok(Math.abs(check(problem, solveByType(problem)) - hungarian(problem)) < 1e-9);
    }
});

test('edge cases', () => {
    const solve = (costs, cellCount, typeCount, capacities) =>
        Array.from(solveByType({ costs, cellCount, typeCount, capacities }));
    assert.deepEqual(solve([], 0, 3, [1, 1, 1]), []);
    assert.deepEqual(solve([], 2, 0, []), [-1, -1]);
    assert.deepEqual(solve([1, 2, 3, 4], 2, 2, [0, 0]), [-1, -1]);
    assert.deepEqual(solve([0, 9, 0, 9], 2, 2, [0, 5]), [1, 1], 'a type without caps is never used');
    assert.deepEqual(solve([5, 1, 3], 3, 1, [2]), [-1, 0, 0], 'shortage leaves out the worst cell');
    assert.deepEqual(solve([7, 7, 7], 3, 1, [3]), [0, 0, 0]);
});

test('rejects invalid input', () => {
    const valid = { costs: [1, 2], cellCount: 1, typeCount: 2, capacities: [1, 1] };
    for (const bad of [{ costs: [1] }, { costs: [1, NaN] }, { costs: [1, Infinity] },
        { capacities: [1] }, { capacities: [1, -1] }, { capacities: [1, 0.5] }, { cellCount: -1 }]) {
        assert.throws(() => solveByType({ ...valid, ...bad }), RangeError);
    }
});

test('leaves its input alone and reports rising progress up to 1', () => {
    const r = rng(4);
    const problem = randomProblem(r, 'real', 500, 10, randomCapacities(r, 10, 520, false));
    const before = { costs: problem.costs.slice(), capacities: problem.capacities.slice() };
    const seen = [];
    solveByType({ ...problem, onProgress: fraction => seen.push(fraction) });
    assert.deepEqual(problem.costs, before.costs);
    assert.deepEqual(problem.capacities, before.capacities);
    assert.ok(seen.length > 10 && seen.length <= 101);
    assert.ok(seen.every((x, k) => x > (seen[k - 1] ?? 0)));
    assert.equal(seen.at(-1), 1);
});

test('3000 cells, 100 types and a skewed library finish quickly', () => {
    const r = rng(5);
    const problem = randomProblem(r, 'real', 3000, 100, randomCapacities(r, 100, 3100, true));
    const start = performance.now();
    check(problem, solveByType(problem));
    const ms = performance.now() - start;
    assert.ok(ms < 5000, `took ${ms.toFixed(0)} ms`); // normally well below 0.2 s
});
