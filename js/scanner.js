// Beercap Scanner - camera, and finding and cutting out the caps in a photo using OpenCV.js

import { capImageSize } from './colorUtils.js';

import { detectCaps } from './capDetector.js';
import { fitWithin, scaleCircles } from './capGeometry.js';
import { straightenTransform } from './tableCamera.js';

/** Side of the square cap images cut from a scan, in px */
export const CAP_CROP_SIZE = 64;

// Long side of the copy on which caps are detected
const DETECTION_SIDE = 1600;

let worker = null;
let workerFailed = false;

let opencvReady = false;
let opencvLoadPromise = null;

/**
 * Load OpenCV.js for circle detection
 * Hosted locally to work with COEP headers
 */
export async function loadOpenCV() {
    if (opencvReady) return true;
    if (opencvLoadPromise) return opencvLoadPromise;
    
    opencvLoadPromise = new Promise((resolve, reject) => {
        // Check if already loaded
        if (typeof cv !== 'undefined' && cv.Mat) {
            opencvReady = true;
            console.log('✓ OpenCV.js ready');
            resolve(true);
            return;
        }
        
        // Load OpenCV.js from local vendor folder (same-origin works with COEP)
        const script = document.createElement('script');
        script.src = '/js/vendor/opencv.js';
        script.async = true;
        
        script.onload = () => {
            // OpenCV.js uses a callback when WASM is ready
            if (typeof cv !== 'undefined') {
                if (cv.Mat) {
                    // Already initialized
                    opencvReady = true;
                    console.log('✓ OpenCV.js ready');
                    resolve(true);
                } else {
                    cv['onRuntimeInitialized'] = () => {
                        opencvReady = true;
                        console.log('✓ OpenCV.js loaded and ready');
                        resolve(true);
                    };
                }
            } else {
                reject(new Error('OpenCV.js loaded but cv is undefined'));
            }
        };
        
        script.onerror = () => {
            reject(new Error('Failed to load OpenCV.js from /js/vendor/opencv.js'));
        };
        
        document.head.appendChild(script);
    });
    
    return opencvLoadPromise;
}

/**
 * Start camera stream
 */
export async function startCamera(videoElement) {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: 'environment', // Prefer rear camera on mobile
                width: { ideal: 1280 },
                height: { ideal: 720 }
            }
        });
        videoElement.srcObject = stream;
        await videoElement.play();
        return stream;
    } catch (error) {
        console.error('Camera access failed:', error);
        throw error;
    }
}

/**
 * Stop camera stream
 */
export function stopCamera(videoElement) {
    if (videoElement.srcObject) {
        const tracks = videoElement.srcObject.getTracks();
        tracks.forEach(track => track.stop());
        videoElement.srcObject = null;
    }
}

/**
 * Capture frame from video element
 */
export function captureFrame(videoElement) {
    const canvas = document.createElement('canvas');
    canvas.width = videoElement.videoWidth;
    canvas.height = videoElement.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(videoElement, 0, 0);
    return canvas;
}

/**
 * Draw an image, canvas or video frame on a new canvas within the given limits.
 * Photos come out upright: browsers apply the EXIF orientation when drawing an image element.
 */
export function drawScaled(source, width, height, limits) {
    const size = fitWithin(width, height, limits);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, size.width, size.height);
    return canvas;
}

/** Detect caps in a worker, so that the page stays usable. Rejects with workerFailed set if there can be no worker. */
function detectInWorker(pixels, radius) {
    return new Promise((resolve, reject) => {
        worker ??= new Worker('/js/detectWorker.js');
        worker.onmessage = ({ data: { caps, error } }) => error ? reject(new Error(error)) : resolve(caps);
        worker.onerror = (event) => {
            event.preventDefault();
            workerFailed = true;
            stopDetector();
            reject(new Error(event.message || 'The worker did not start'));
        };
        worker.postMessage({ pixels, radius });
    });
}

/** Free the memory used for detecting. A detection that is still running never finishes. */
export function stopDetector() {
    worker?.terminate();
    worker = null;
}

/**
 * Detect caps of any size on a downscaled copy of the photo. Only one detection may run at a time.
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {number|null} [capRadius] - Cap radius in source px; estimated from the photo when omitted
 * @returns {Promise<Array<{x: number, y: number, radius: number, confidence: number, outline: Object, face: Object}>>}
 *   In source px. outline and face are ellipses: around the cap, and around the part to cut out (see detectCaps)
 */
export async function detectCircles(sourceCanvas, capRadius = null) {
    const { width, height } = sourceCanvas;
    const small = drawScaled(sourceCanvas, width, height, { maxSide: DETECTION_SIDE });
    const scale = small.width / width;
    const pixels = small.getContext('2d').getImageData(0, 0, small.width, small.height);
    const radius = capRadius && capRadius * scale;

    let found = null;
    if (!workerFailed) {
        try {
            found = await detectInWorker(pixels, radius);
        } catch (error) {
            if (!workerFailed) throw error;
            console.warn('Detecting caps without a worker:', error);
        }
    }
    if (!found) {
        await loadOpenCV();
        found = await detectCaps(cv, pixels, { radius });
    }
    return scaleCircles(found, 1 / scale)
        .map(({ x, y, radius, support, outline, face }) => ({ x, y, radius, confidence: support, outline, face }));
}

/**
 * Extract beercap image from detected circle. Caps photographed at an angle become round again.
 */
export function extractCapImage(sourceCanvas, circle, size = CAP_CROP_SIZE) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    
    const face = circle.face || { x: circle.x, y: circle.y, rx: circle.radius, ry: circle.radius, angle: 0 };
    ctx.setTransform(...straightenTransform(face, size));
    
    // Draw only the part around the cap: the corners of the square lie outside the ellipse
    const reach = face.rx * 1.5;
    const left = Math.max(0, Math.floor(face.x - reach));
    const top = Math.max(0, Math.floor(face.y - reach));
    const width = Math.min(sourceCanvas.width, Math.ceil(face.x + reach)) - left;
    const height = Math.min(sourceCanvas.height, Math.ceil(face.y + reach)) - top;
    ctx.drawImage(sourceCanvas, left, top, width, height, left, top, width, height);
    
    return canvas;
}

/** Side of a cap's image that keeps the detail of the photo */
export function cropSize({ radius, face }) {
    return capImageSize(2 * (face ? face.rx : radius));
}

/**
 * Compute detailed color histogram with spatial regions for better cap differentiation
 */
export function computeColorHistogram(canvas, bins = 16) {
    const ctx = canvas.getContext('2d');
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { data, width, height } = imageData;
    
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(centerX, centerY);
    
    // Create histogram bins for H, S, V channels (better for color differentiation)
    const histH = new Array(bins).fill(0);
    const histS = new Array(bins).fill(0);
    const histV = new Array(bins).fill(0);
    
    // Also track spatial color distribution (center vs edge)
    const histCenterH = new Array(bins).fill(0);
    const histEdgeH = new Array(bins).fill(0);
    
    const binSize = 256 / bins;
    let totalWeight = 0;
    let centerWeight = 0;
    let edgeWeight = 0;
    
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const dist = Math.sqrt((x - centerX) ** 2 + (y - centerY) ** 2);
            
            // Only sample within circular region
            if (dist > radius) continue;
            
            const idx = (y * width + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            
            // Convert RGB to HSV for better color matching
            const hsv = rgbToHsv(r, g, b);
            
            const weight = 1;
            totalWeight += weight;
            
            histH[Math.min(bins - 1, Math.floor(hsv.h / binSize))] += weight;
            histS[Math.min(bins - 1, Math.floor(hsv.s / binSize))] += weight;
            histV[Math.min(bins - 1, Math.floor(hsv.v / binSize))] += weight;
            
            // Track spatial distribution
            const isCenter = dist < radius * 0.5;
            if (isCenter) {
                histCenterH[Math.min(bins - 1, Math.floor(hsv.h / binSize))] += 1;
                centerWeight += 1;
            } else {
                histEdgeH[Math.min(bins - 1, Math.floor(hsv.h / binSize))] += 1;
                edgeWeight += 1;
            }
        }
    }
    
    // Normalize all histograms
    const normalizeHist = (hist, total) => hist.map(v => total > 0 ? v / total : 0);
    
    const histogram = [
        ...normalizeHist(histH, totalWeight),
        ...normalizeHist(histS, totalWeight),
        ...normalizeHist(histV, totalWeight),
        ...normalizeHist(histCenterH, centerWeight),
        ...normalizeHist(histEdgeH, edgeWeight)
    ];
    
    return histogram;
}

/**
 * Convert RGB to HSV color space
 */
function rgbToHsv(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const diff = max - min;
    
    let h = 0;
    if (diff !== 0) {
        if (max === r) {
            h = ((g - b) / diff) % 6;
        } else if (max === g) {
            h = (b - r) / diff + 2;
        } else {
            h = (r - g) / diff + 4;
        }
        h = Math.round(h * 42.5); // Scale to 0-255
        if (h < 0) h += 255;
    }
    
    const s = max === 0 ? 0 : Math.round((diff / max) * 255);
    const v = Math.round(max * 255);
    
    return { h, s, v };
}

/**
 * Compute average color of a cap image
 */
export function computeAverageColor(canvas) {
    const ctx = canvas.getContext('2d');
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { data, width, height } = imageData;
    
    let totalR = 0, totalG = 0, totalB = 0;
    let totalWeight = 0;
    
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(centerX, centerY);
    
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            // Only sample within circular region
            const dist = Math.sqrt((x - centerX) ** 2 + (y - centerY) ** 2);
            if (dist > radius) continue;
            
            // Center-weighted
            const weight = 1 - (dist / radius) * 0.5;
            
            const idx = (y * width + x) * 4;
            totalR += data[idx] * weight;
            totalG += data[idx + 1] * weight;
            totalB += data[idx + 2] * weight;
            totalWeight += weight;
        }
    }
    
    return {
        r: Math.round(totalR / totalWeight),
        g: Math.round(totalG / totalWeight),
        b: Math.round(totalB / totalWeight)
    };
}
