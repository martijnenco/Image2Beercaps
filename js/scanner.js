// Beercap Scanner - Camera/Photo detection and clustering using OpenCV.js

import { capImageSize } from './colorUtils.js';

import { detectCaps } from './capDetector.js';
import { fitWithin, scaleCircles } from './capGeometry.js';
import { describeCap } from './capMatcher.js';
import { createBreather, groupCaps } from './capGrouping.js';
import { straightenTransform } from './tableCamera.js';

/** Side of the square cap images cut from a scan, in px */
export const CAP_CROP_SIZE = 64;

// iOS Safari refuses canvases over 16.7 megapixels; larger photos are scaled down to fit
const MAX_SOURCE_PIXELS = 16e6;
// Long side of the copy on which caps are detected
const DETECTION_SIDE = 1600;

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
 * Check if OpenCV is ready
 */
export function isOpenCVReady() {
    return opencvReady && typeof cv !== 'undefined' && cv.Mat;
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
function drawScaled(source, width, height, limits) {
    const size = fitWithin(width, height, limits);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, size.width, size.height);
    return canvas;
}

/**
 * Detect caps of any size on a downscaled copy of the photo
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {number|null} [capRadius] - Cap radius in source px; estimated from the photo when omitted
 * @returns {Promise<Array<{x: number, y: number, radius: number, confidence: number, outline: Object, face: Object}>>}
 *   In source px. outline and face are ellipses: around the cap, and around the part to cut out (see detectCaps)
 */
export async function detectCircles(sourceCanvas, capRadius = null) {
    if (!isOpenCVReady()) {
        throw new Error('OpenCV.js is not loaded. Make sure /js/vendor/opencv.js exists.');
    }
    const { width, height } = sourceCanvas;
    const small = drawScaled(sourceCanvas, width, height, { maxSide: DETECTION_SIDE });
    const scale = small.width / width;
    const pixels = small.getContext('2d').getImageData(0, 0, small.width, small.height);

    const found = await detectCaps(cv, pixels, { radius: capRadius && capRadius * scale });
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

/** Image to keep in the library, not larger than in the photo */
function storedCapImage(sourceCanvas, circle) {
    return extractCapImage(sourceCanvas, circle, cropSize(circle)).toDataURL('image/jpeg', 0.85);
}

/** Side of a cap's image that keeps the detail of the photo */
function cropSize({ radius, face }) {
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

/**
 * Group caps with the same artwork
 * @param {Array<{image: HTMLCanvasElement}>} caps - Clearest first
 * @returns {Promise<Array<{representative: Object, members: Array, color: Object, descriptions: Array}>>}
 *   descriptions: results of describeCap for the members, in the same order
 */
export async function clusterCaps(caps) {
    const breathe = createBreather();
    const described = [];
    for (const cap of caps) {
        await breathe();
        const { width, height } = cap.image;
        described.push({ cap, description: describeCap(cap.image.getContext('2d').getImageData(0, 0, width, height)) });
    }
    // Caps with a reflection come last, so that they don't end up as the picture of a group
    described.sort((a, b) => Boolean(a.description.glare) - Boolean(b.description.glare));

    const groups = await groupCaps(described.map(({ description }) => description));
    return groups.map(group => {
        const members = group.map(i => described[i].cap);
        return {
            representative: members[0],
            members,
            color: computeAverageColor(members[0].image),
            descriptions: group.map(i => described[i].description)
        };
    });
}

/**
 * Full scan pipeline: detect circles, extract caps, cluster
 * @param {HTMLCanvasElement|HTMLImageElement|HTMLVideoElement} imageSource - Photo of any size
 * @param {Object} [options]
 * @param {number|null} [options.capRadius] - Cap radius in px of the source canvas; estimated when omitted
 * @returns {Promise<Object>} { sourceCanvas, circles, caps, clusters }; circles are in sourceCanvas px
 */
export async function scanImage(imageSource, options = {}, progressCallback = null) {
    const { capRadius = null } = options;
    
    if (progressCallback) progressCallback('Loading OpenCV...', 5);
    await loadOpenCV();
    
    // Get canvas from source
    let canvas;
    if (imageSource instanceof HTMLImageElement) {
        canvas = drawScaled(imageSource, imageSource.naturalWidth, imageSource.naturalHeight, { maxPixels: MAX_SOURCE_PIXELS });
    } else if (imageSource instanceof HTMLCanvasElement) {
        canvas = imageSource;
    } else if (imageSource instanceof HTMLVideoElement) {
        canvas = captureFrame(imageSource);
    } else {
        throw new Error('Invalid image source');
    }
    
    if (progressCallback) progressCallback('Looking for caps...', 10);
    
    const circles = await detectCircles(canvas, capRadius);
    
    if (progressCallback) progressCallback(`Found ${circles.length} circles`, 40);
    
    if (circles.length === 0) {
        return { sourceCanvas: canvas, circles: [], caps: [], clusters: [] };
    }
    
    // Extract cap images
    const caps = circles.map((circle, index) => ({
        id: index,
        circle,
        image: extractCapImage(canvas, circle, cropSize(circle))
    }));
    
    if (progressCallback) progressCallback('Clustering similar caps...', 60);
    await new Promise(resolve => setTimeout(resolve, 0)); // Show the progress first
    
    // Group caps with the same artwork
    const clusters = await clusterCaps(caps);
    
    if (progressCallback) progressCallback(`Found ${clusters.length} unique cap types`, 90);
    
    // Create result with image data URLs
    const result = {
        sourceCanvas: canvas,
        circles,
        caps,
        clusters: clusters.map((cluster, idx) => ({
            id: idx,
            count: cluster.members.length,
            color: cluster.color,
            imageDataUrl: storedCapImage(canvas, cluster.representative.circle),
            members: cluster.members.map(m => m.id),
            descriptions: cluster.descriptions
        }))
    };
    
    if (progressCallback) progressCallback('Complete!', 100);
    
    return result;
}

/**
 * Draw the scanned photo, small enough for a preview, with the detected caps marked
 * @param {HTMLCanvasElement} canvas - Preview canvas, resized to fit
 * @param {{sourceCanvas: HTMLCanvasElement, circles: Array, clusters: Array}} scan - Result of scanImage
 * @param {number|null} [sampleRadius] - Show a ring of this radius (source px) instead of the detections
 */
export function drawScanPreview(canvas, { sourceCanvas, circles, clusters }, sampleRadius = null) {
    const size = fitWithin(sourceCanvas.width, sourceCanvas.height, { maxSide: 1200 });
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext('2d').drawImage(sourceCanvas, 0, 0, size.width, size.height);

    if (sampleRadius) {
        const centre = { x: sourceCanvas.width / 2, y: sourceCanvas.height / 2, radius: sampleRadius };
        drawDetectionOverlay(canvas, scaleCircles([centre], size.scale), null, false);
    } else {
        drawDetectionOverlay(canvas, scaleCircles(circles, size.scale), clusters);
    }
}

/**
 * Draw detection overlay on canvas
 */
export function drawDetectionOverlay(canvas, circles, clusters = null, numbered = true) {
    const ctx = canvas.getContext('2d');
    
    // Create color map for clusters
    const colorMap = new Map();
    if (clusters) {
        clusters.forEach((cluster, idx) => {
            const hue = (idx * 137) % 360; // Golden angle for distinct colors
            cluster.members.forEach(memberId => {
                colorMap.set(memberId, `hsl(${hue}, 70%, 50%)`);
            });
        });
    }
    
    // Draw circles
    circles.forEach((circle, idx) => {
        ctx.beginPath();
        if (circle.outline) {
            const { x, y, rx, ry, angle } = circle.outline;
            ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
        } else {
            ctx.arc(circle.x, circle.y, circle.radius, 0, Math.PI * 2);
        }
        ctx.strokeStyle = colorMap.get(idx) || '#00ff00';
        ctx.lineWidth = Math.max(3, canvas.width / 250);
        ctx.stroke();
        if (!numbered) return;
        
        // Draw index number
        ctx.fillStyle = colorMap.get(idx) || '#00ff00';
        ctx.font = `bold ${Math.max(14, Math.round(circle.radius * 0.5))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), circle.x, circle.y);
    });
}

