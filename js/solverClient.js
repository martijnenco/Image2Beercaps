// Runs solver jobs in a Web Worker, or directly if workers are unavailable

import { runJob } from './solverJobs.js';

let worker = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map(); // id -> { name, payload, onProgress, resolve, reject }

function runDirectly({ name, payload, onProgress, resolve, reject }) {
    // Start in a later task so that the page can repaint first
    setTimeout(() => runJob(name, payload, onProgress).then(resolve, reject), 0);
}

function handleMessage({ data: { id, progress, result, error } }) {
    const job = pending.get(id);
    if (!job) return;
    if (progress !== undefined) {
        job.onProgress(progress);
        return;
    }
    pending.delete(id);
    if (error !== undefined) {
        job.reject(new Error(error));
    } else {
        job.resolve(result);
    }
}

// Errors inside a job arrive as messages, so this means the worker itself is broken
function handleWorkerFailure(event) {
    if (workerFailed) return;
    console.warn('Solver worker unavailable, running on the main thread:', event?.message || event);
    workerFailed = true;
    worker?.terminate();
    worker = null;
    const jobs = [...pending.values()];
    pending.clear();
    jobs.forEach(runDirectly);
}

function getWorker() {
    if (worker || workerFailed) return worker;
    if (typeof Worker === 'undefined') {
        workerFailed = true;
        return null;
    }
    try {
        worker = new Worker(new URL('./solverWorker.js', import.meta.url), { type: 'module' });
        worker.onmessage = handleMessage;
        worker.onerror = handleWorkerFailure;
        worker.onmessageerror = handleWorkerFailure;
    } catch (error) {
        handleWorkerFailure(error);
    }
    return worker;
}

/**
 * Run a job from solverJobs.js without blocking the page
 * @param {string} name - Job name
 * @param {Object} payload - Job input, copied to the worker (must be structured-cloneable)
 * @param {Function} [onProgress] - Called with the finished fraction (0 to 1)
 * @returns {Promise<*>} Job result
 */
export function runSolverJob(name, payload, onProgress = () => {}) {
    return new Promise((resolve, reject) => {
        const job = { name, payload, onProgress, resolve, reject };
        const target = getWorker();
        if (!target) {
            runDirectly(job);
            return;
        }
        const id = nextId++;
        target.postMessage({ id, name, payload });
        pending.set(id, job);
    });
}
