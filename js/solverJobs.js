// Jobs that solverWorker.js can run. To add one, add an entry here:
// name: (payload, onProgress) => result
// Payload and result must be structured-cloneable; onProgress takes a fraction (0 to 1).

import { solvePicture } from './pictureSearch.js';
import { solveByType } from './typeSolver.js';
import { capFeatures, cellFeatures, angleTable, assignedAngles } from './orientation.js';

export const SOLVER_JOBS = {
    solveByType: (payload, onProgress) => solveByType({ ...payload, onProgress }),
    solvePicture: (payload, onProgress) => solvePicture({ ...payload, onProgress }),
    // Best angle of the cap in each cell
    assignedAngles: ({ target, gridDimensions, capImages, assignments, steps }) =>
        assignedAngles(cellFeatures(target, gridDimensions, steps), capFeatures(capImages, steps), assignments),
    // Best angle and structural error of every cap type in every cell
    angleTable: ({ target, gridDimensions, capImages, steps }, onProgress) =>
        angleTable(cellFeatures(target, gridDimensions, steps), capFeatures(capImages, steps), onProgress)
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
