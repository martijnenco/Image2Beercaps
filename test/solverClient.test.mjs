import test from 'node:test';
import assert from 'node:assert/strict';

const problem = { costs: Float64Array.of(1, 5, 2, 9), cellCount: 2, typeCount: 2, capacities: [1, 1] };
let copy = 0;

/** Fresh client module (it keeps its worker) that sees the given Worker class */
async function loadClient(WorkerClass) {
    globalThis.Worker = WorkerClass;
    return import(`../js/solverClient.js?copy=${copy++}`);
}

test.afterEach(() => {
    delete globalThis.Worker;
    delete globalThis.self;
});

test('runs jobs directly without worker support', async () => {
    const { runSolverJob } = await loadClient(undefined);
    const seen = [];
    const result = await runSolverJob('solveByType', problem, x => seen.push(x));
    assert.deepEqual(Array.from(result), [1, 0]);
    assert.equal(seen.at(-1), 1);
    await assert.rejects(runSolverJob('nope', {}), /Unknown solver job/);
});

test('talks to solverWorker.js: parallel jobs, progress and errors', async () => {
    let created = 0;
    let handled = 0;
    class LoopbackWorker {
        constructor(url, options) {
            created++;
            assert.match(String(url), /js\/solverWorker\.js$/);
            assert.equal(options.type, 'module');
            globalThis.self = { postMessage: data => { const c = structuredClone(data); queueMicrotask(() => this.onmessage({ data: c })); } };
            this.ready = import(`../js/solverWorker.js?copy=${copy++}`);
        }
        postMessage(data) {
            const c = structuredClone(data);
            this.ready.then(() => { handled++; globalThis.self.onmessage({ data: c }); });
        }
    }
    const { runSolverJob } = await loadClient(LoopbackWorker);
    const seen = [];
    const [a, b, bad] = await Promise.allSettled([
        runSolverJob('solveByType', problem, x => seen.push(x)),
        runSolverJob('solveByType', { ...problem, capacities: [2, 0] }),
        runSolverJob('solveByType', { ...problem, capacities: [1] })
    ]);
    assert.deepEqual(Array.from(a.value), [1, 0]);
    assert.deepEqual(Array.from(b.value), [0, 0]);
    assert.match(bad.reason.message, /capacities/);
    assert.equal(seen.at(-1), 1);
    assert.equal(created, 1);
    assert.equal(handled, 3);
});

for (const [name, WorkerClass] of [
    ['cannot be created', class { constructor() { throw new Error('blocked'); } }],
    ['fails to load', class {
        postMessage() { setTimeout(() => this.onerror({ message: 'load failed' }), 0); }
        terminate() {}
    }]
]) {
    test(`falls back to a direct call when the worker ${name}`, async t => {
        t.mock.method(console, 'warn', () => {});
        const { runSolverJob } = await loadClient(WorkerClass);
        const results = await Promise.all([runSolverJob('solveByType', problem), runSolverJob('solveByType', problem)]);
        for (const result of results) assert.deepEqual(Array.from(result), [1, 0]);
        assert.deepEqual(Array.from(await runSolverJob('solveByType', problem)), [1, 0]);
        assert.equal(console.warn.mock.callCount(), 1);
    });
}
