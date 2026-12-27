// Module Web Worker that runs solver jobs off the main thread (see solverClient.js)
//
// In:  { id, name, payload }
// Out: { id, progress } any number of times, then { id, result } or { id, error }

import { runJob } from './solverJobs.js';

self.onmessage = async ({ data: { id, name, payload } }) => {
    try {
        const result = await runJob(name, payload, progress => self.postMessage({ id, progress }));
        self.postMessage({ id, result });
    } catch (error) {
        self.postMessage({ id, error: error?.message || String(error) });
    }
};
