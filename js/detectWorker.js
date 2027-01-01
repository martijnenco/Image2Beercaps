// Finds caps outside the page's thread, see detectCircles in scanner.js. A classic worker, because OpenCV.js needs
// importScripts.

importScripts('/js/vendor/opencv.js');

const cvReady = new Promise(resolve => {
    if (cv.Mat) resolve();
    else cv.onRuntimeInitialized = () => resolve();
});
const ready = Promise.all([import('./capDetector.js'), cvReady]);
// As an error of the worker itself, so that the page goes on without it
ready.catch(error => setTimeout(() => { throw error; }));

onmessage = async ({ data: { pixels, radius } }) => {
    const [{ detectCaps }] = await ready;
    try {
        postMessage({ caps: await detectCaps(cv, pixels, { radius }) });
    } catch (error) {
        postMessage({ error: error?.message ?? `OpenCV error ${error}` });
    }
};
