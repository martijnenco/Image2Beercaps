// Jobs that solverWorker.js can run. To add one, add an entry here:
// name: (payload, onProgress) => result
// Payload and result must be structured-cloneable; onProgress takes a fraction (0 to 1).

import { solvePicture } from './pictureSearch.js';
import { rateMosaic } from './recognizability.js';
import { solveByType } from './typeSolver.js';
import { solveWithRotation } from './rotationSolver.js';

export const SOLVER_JOBS = {
    solveByType: (payload, onProgress) => solveByType({ ...payload, onProgress }),
    solvePicture: (payload, onProgress) => solvePicture({ ...payload, onProgress }),
    // Also finds the angle of each cap
    solveWithRotation: (payload, onProgress) => solveWithRotation({ ...payload, onProgress }),
    // Not a solver, but it also takes long enough to block the page
    rateMosaic: payload => rateMosaic(payload)
};

/**
 * Run a job in the current thread
 * @param {string} name - Key of SOLVER_JOBS
 * @param {Object} payload - Job input
 * @param {Function} onProgress - Called with the finished fraction (0 to 1)
 * @returns {Promise<*>} Job result
 */
export async function runJob(name, payload, onProgress) {
    if (!Object.hasOwn(SOLVER_JOBS, name)) throw new Error(`Unknown solver job: ${name}`);
    return SOLVER_JOBS[name](payload, onProgress);
}
