// Crop step for manually added beercaps: move and zoom a photo behind a round frame

import { capImageSize } from './colorUtils.js';
import {
    centredCircle, clampCircle, guessCapCircle, radiusToZoom, zoomToRadius
} from './cropper.js';

/** Photos are reduced to this many pixels per side, to save memory and keep dragging smooth */
const MAX_PHOTO_SIZE = 2048;
const GUESS_SIZE = 160;

const STAGE_SIZE = 560;
const FRAME_RADIUS = STAGE_SIZE * 0.42;
const PREVIEW_SIZE = 144;

/**
 * Create the crop control inside a container
 * @param {HTMLElement} container - Element to show the control in; emptied when no photo is loaded
 * @returns {{load: function(File): Promise<void>, crop: function(): Promise<string>, reset: function(): void}}
 *   load shows a photo, crop returns the square cap image as a data URL, reset removes the photo
 */
export function createCropper(container) {
    let photo = null; // canvas with the upright, reduced photo
    let circle = null; // selected cap, in photo pixels
    let view = null;
    let loading = Promise.resolve();
    let loadId = 0;

    function reset() {
        loadId++;
        photo = circle = view = null;
        loading = Promise.resolve();
        container.textContent = '';
    }

    function load(file) {
        reset();
        const id = loadId;
        loading = readPhoto(file).then((canvas) => {
            if (id !== loadId) return;
            photo = canvas;
            view = buildView();
            select(startCircle(photo));
        }).catch((error) => {
            console.warn('Could not load beercap photo:', error);
            if (id === loadId) container.textContent = 'This image could not be opened.';
        });
        return loading;
    }

    async function crop() {
        await loading;
        if (!photo) throw new Error('No beercap photo loaded');
        return drawCrop(createCanvas(capImageSize(circle.r * 2))).toDataURL('image/jpeg', 0.85);
    }

    function drawCrop(canvas) {
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(photo, circle.cx - circle.r, circle.cy - circle.r, circle.r * 2, circle.r * 2,
            0, 0, canvas.width, canvas.height);
        return canvas;
    }

    function select(wanted) {
        circle = clampCircle(wanted, photo.width, photo.height);
        view.zoom.value = radiusToZoom(circle.r, photo.width, photo.height);

        const scale = FRAME_RADIUS / circle.r;
        const middle = STAGE_SIZE / 2;
        const ctx = view.stage.getContext('2d');
        ctx.clearRect(0, 0, STAGE_SIZE, STAGE_SIZE);
        ctx.drawImage(photo, middle - circle.cx * scale, middle - circle.cy * scale,
            photo.width * scale, photo.height * scale);

        // Dim everything outside the frame
        ctx.beginPath();
        ctx.rect(0, 0, STAGE_SIZE, STAGE_SIZE);
        ctx.arc(middle, middle, FRAME_RADIUS, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(13, 17, 23, 0.6)';
        ctx.fill('evenodd');
        ctx.beginPath();
        ctx.arc(middle, middle, FRAME_RADIUS, 0, 2 * Math.PI);
        ctx.strokeStyle = '#f0883e';
        ctx.lineWidth = 4;
        ctx.stroke();

        drawCrop(view.preview);
    }

    /** Move the photo by stage pixels and scale it (factor > 1 zooms in) */
    function adjust(dx, dy, factor = 1) {
        const perPixel = circle.r / FRAME_RADIUS;
        select({ cx: circle.cx - dx * perPixel, cy: circle.cy - dy * perPixel, r: circle.r / factor });
    }

    function buildView() {
        container.innerHTML = `
            <div class="cropper">
                <canvas class="cropper-stage" width="${STAGE_SIZE}" height="${STAGE_SIZE}" tabindex="0"
                    role="application" aria-label="Position the cap. Arrow keys move the photo, plus and minus zoom."></canvas>
                <div class="cropper-controls">
                    <label class="cropper-zoom">Zoom
                        <input type="range" min="0" max="1" step="0.005">
                    </label>
                    <canvas class="cropper-preview" width="${PREVIEW_SIZE}" height="${PREVIEW_SIZE}"
                        role="img" aria-label="Preview"></canvas>
                </div>
                <p class="cropper-hint">Drag and zoom until the cap fills the circle.</p>
            </div>`;
        const stage = container.querySelector('.cropper-stage');
        const zoom = container.querySelector('input');
        zoom.addEventListener('input', () => {
            select({ ...circle, r: zoomToRadius(Number(zoom.value), photo.width, photo.height) });
        });
        addPointerControls(stage);
        stage.addEventListener('wheel', (e) => {
            e.preventDefault();
            const pixels = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * 30;
            // Trackpad pinches arrive as ctrl+wheel with small deltas
            adjust(0, 0, Math.exp(-pixels * (e.ctrlKey ? 0.01 : 0.002)));
        }, { passive: false });
        stage.addEventListener('keydown', handleKey);
        return { stage, zoom, preview: container.querySelector('.cropper-preview') };
    }

    function handleKey(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const step = e.shiftKey ? 40 : 4;
        const actions = {
            ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
            '+': [0, 0, 1.03], '=': [0, 0, 1.03], '-': [0, 0, 1 / 1.03], '_': [0, 0, 1 / 1.03]
        };
        if (!actions[e.key]) return;
        e.preventDefault();
        adjust(...actions[e.key]);
    }

    /** One pointer drags; two pointers drag and pinch */
    function addPointerControls(stage) {
        const pointers = new Map();
        const position = (e) => {
            const box = stage.getBoundingClientRect();
            const scale = STAGE_SIZE / box.width;
            return { x: (e.clientX - box.left) * scale, y: (e.clientY - box.top) * scale };
        };
        const measure = () => {
            const [a, b = a] = [...pointers.values()];
            return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) };
        };
        const release = (e) => pointers.delete(e.pointerId);

        stage.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || pointers.size === 2) return;
            stage.setPointerCapture(e.pointerId);
            pointers.set(e.pointerId, position(e));
        });
        stage.addEventListener('pointermove', (e) => {
            if (!pointers.has(e.pointerId)) return;
            const before = measure();
            pointers.set(e.pointerId, position(e));
            const after = measure();
            const factor = before.spread && after.spread ? after.spread / before.spread : 1;
            adjust(after.x - before.x, after.y - before.y, factor);
        });
        stage.addEventListener('pointerup', release);
        stage.addEventListener('pointercancel', release);
        stage.addEventListener('lostpointercapture', release);
    }

    return { load, crop, reset };
}

function createCanvas(width, height = width) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

/** Draw an image so that it fits in maxSize; transparent parts become white */
function drawReduced(image, width, height, maxSize) {
    const scale = Math.min(1, maxSize / Math.max(width, height));
    const canvas = createCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
}

/** Read a photo file; the browser applies the EXIF orientation to image elements */
async function readPhoto(file) {
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = url;
        });
        return drawReduced(img, img.naturalWidth, img.naturalHeight, MAX_PHOTO_SIZE);
    } finally {
        URL.revokeObjectURL(url);
    }
}

function startCircle(photo) {
    const small = drawReduced(photo, photo.width, photo.height, GUESS_SIZE);
    const guess = guessCapCircle(small.getContext('2d').getImageData(0, 0, small.width, small.height));
    if (!guess) return centredCircle(photo.width, photo.height);
    const scale = photo.width / small.width;
    return { cx: guess.cx * scale, cy: guess.cy * scale, r: guess.r * scale };
}
