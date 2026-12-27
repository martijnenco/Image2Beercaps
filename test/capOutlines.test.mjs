import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { detectCaps } from '../js/capDetector.js';
import { edgeNormals, scaleCircles } from '../js/capGeometry.js';
import { capsOf, fitOutlines, rateOutlines, viewCamera } from '../js/capOutlines.js';
import {
    CAP_HEIGHT, capInPhoto, createTableCamera, outlineEllipse, straightenTransform, toEllipse
} from '../js/tableCamera.js';

const close = (actual, expected, tolerance, message) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} is not within ${tolerance} of ${expected}`);
const degrees = value => value * Math.PI / 180;

test('table positions survive the way into the photo and back', () => {
    const camera = createTableCamera({ tiltX: 0.2, tiltY: -0.6, focal: 900, centreX: 500, centreY: 400 });
    for (const [x, y] of [[500, 400], [30, 700], [900, 60]]) {
        const table = camera.toTable(x, y);
        const photo = camera.toPhoto(table.x, table.y);
        close(photo.x, x, 1e-6);
        close(photo.y, y, 1e-6);
        const h = camera.homography;
        const w = h[6] * table.x + h[7] * table.y + h[8];
        close((h[0] * table.x + h[1] * table.y + h[2]) / w, x, 1e-6);
        close((h[3] * table.x + h[4] * table.y + h[5]) / w, y, 1e-6);
    }
    assert.equal(camera.toTable(500, -3000), null, 'above the horizon there is no table');
});

test('a tilted cap is an ellipse, smaller on the far side, with its top shifted away from the camera', () => {
    const camera = createTableCamera({ tiltX: 0, tiltY: -degrees(40), focal: 2000, centreX: 500, centreY: 500 });
    const cap = capInPhoto(camera, 500, 500, 0.02);
    const rim = toEllipse(cap.rim);
    close(rim.ry / rim.rx, Math.cos(degrees(40)), 0.001);
    close(rim.angle, 0, 1e-9);
    // Height is seen at the sine of the tilt
    close((cap.rim.y - cap.face.y) / rim.rx, CAP_HEIGHT * Math.sin(degrees(40)), 0.01);
    assert.ok(toEllipse(capInPhoto(camera, 500, 100, 0.02).rim).rx < 0.95 * rim.rx);
    const outline = outlineEllipse(cap);
    assert.ok(outline.ry > rim.ry && outline.y < cap.rim.y, 'the top sticks out on the far side');

    const above = createTableCamera({ tiltX: 0, tiltY: 0, focal: 2000, centreX: 500, centreY: 500 });
    const round = outlineEllipse(capInPhoto(above, 500, 500, 0.02));
    close(round.rx, 40, 1e-6);
    close(round.ry, 40, 1e-6);
});

test('straightening maps the ellipse to the circle in the square without turning it', () => {
    const ellipse = { x: 300, y: 200, rx: 80, ry: 50, angle: 0.7 };
    const [a, b, c, d, e, f] = straightenTransform(ellipse, 64);
    for (let t = 0; t < 6; t += 0.5) {
        const u = ellipse.rx * Math.cos(t);
        const v = ellipse.ry * Math.sin(t);
        const x = ellipse.x + u * Math.cos(ellipse.angle) - v * Math.sin(ellipse.angle);
        const y = ellipse.y + u * Math.sin(ellipse.angle) + v * Math.cos(ellipse.angle);
        close(Math.hypot(a * x + c * y + e - 32, b * x + d * y + f - 32), 32, 1e-9);
    }
    assert.equal(b, c, 'a symmetric matrix only stretches');
    assert.ok(a > 0 && a * d - b * c > 0);
    // A circle is only moved and scaled, as before
    const plain = straightenTransform({ x: 300, y: 200, rx: 50, ry: 50, angle: 0 }, 100);
    [1, 0, 0, 1, -250, -150].forEach((value, i) => close(plain[i], value, 1e-9));
});

test('ellipses scale together with their circle', () => {
    const ellipse = { x: 10, y: 20, rx: 6, ry: 4, angle: 0.3 };
    const [cap] = scaleCircles([{ x: 10, y: 21, radius: 5, outline: ellipse, face: ellipse }], 2);
    assert.deepEqual(cap.face, { x: 20, y: 40, rx: 12, ry: 8, angle: 0.3 });
    assert.deepEqual(cap.outline, cap.face);
});

/**
 * Photo of real 3D caps, by following the ray of every pixel onto cone-shaped caps on a table.
 * Lengths are in cap radii; the camera looks at the middle of the caps from a distance.
 */
function photo3d({ width, height, tilt, distance, focal, caps }) {
    const [sin, cos] = [Math.sin(tilt), Math.cos(tilt)];
    const camera = [0, distance * sin, distance * cos];
    const project = (x, y, z) => {
        const [dy, dz] = [y - camera[1], z - camera[2]];
        const depth = -dy * sin - dz * cos;
        return { x: width / 2 + focal * x / depth, y: height / 2 + focal * (dy * cos - dz * sin) / depth };
    };
    const surface = (cap, x, y) => {
        const distance = Math.hypot(x - cap.x, y - cap.y);
        return distance >= 1 ? 0 : CAP_HEIGHT * Math.min(1, (1 - distance) / 0.2);
    };
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    const pixels = new Uint8Array(width * height * 3);
    let seed = 3;
    for (let row = 0, i = 0; row < height; row++) {
        for (let column = 0; column < width; column++, i++) {
            const u = (column + 0.5 - width / 2) / focal;
            const v = (row + 0.5 - height / 2) / focal;
            const ray = [u, -sin + v * cos, -cos - v * sin];
            let colour = [150, 140, 125];
            search: for (let level = 10; level > 0; level--) {
                const z = CAP_HEIGHT * level / 10;
                const t = (z - camera[2]) / ray[2];
                const x = t * ray[0];
                const y = camera[1] + t * ray[1];
                for (const cap of caps) {
                    if (surface(cap, x, y) < z - 1e-9) continue;
                    const distance = Math.hypot(x - cap.x, y - cap.y);
                    colour = distance > 0.5 && distance < 0.58 ? [240, 235, 220] : cap.colour;
                    break search;
                }
            }
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            const noise = ((seed >> 16) % 17) - 8;
            for (let c = 0; c < 3; c++) data[i * 4 + c] = pixels[i * 3 + c] = Math.max(0, Math.min(255, colour[c] + noise));
        }
    }
    return { width, height, data, pixels, project };
}

const COLOURS = [[170, 30, 40], [30, 60, 140], [25, 100, 60]];
const grid = (columns, rows) => Array.from({ length: columns * rows }, (_, i) => ({
    x: 2.6 * (i % columns - (columns - 1) / 2),
    y: 2.6 * (Math.floor(i / columns) - (rows - 1) / 2),
    colour: COLOURS[i % COLOURS.length]
}));

function edgesOf({ width, height, pixels }) {
    const channels = [0, 1, 2].map(c => {
        const gx = new Float32Array(width * height);
        const gy = new Float32Array(width * height);
        const at = (x, y) => pixels[(y * width + x) * 3 + c];
        for (let y = 1; y < height - 1; y++) {
            for (let x = 1; x < width - 1; x++) {
                for (const [k, w] of [[-1, 1], [0, 2], [1, 1]]) {
                    gx[y * width + x] += w * (at(x + 1, y + k) - at(x - 1, y + k));
                    gy[y * width + x] += w * (at(x + k, y + 1) - at(x + k, y - 1));
                }
            }
        }
        return { gx, gy };
    });
    return { ...edgeNormals(channels, width, height, { minStrong: 60, maxStrong: 120 }), pixels };
}

test('fitting outlines finds the camera tilt and where the tops are', () => {
    const caps = grid(4, 3);
    const image = photo3d({ width: 640, height: 480, tilt: degrees(35), distance: 14, focal: 640 * 26 / 36, caps });
    const edges = edgesOf(image);
    const rims = caps.map(cap => image.project(cap.x, cap.y, 0));
    const start = { tiltX: 0.08, tiltY: -0.45, logFocal: Math.log(26 / 36), logRadius: Math.log(1 / 13) };
    const moved = rims.map(({ x, y }, i) => ({ x: x + 2 * (-1) ** i, y: y + 2 }));
    const fit = fitOutlines(edges, start, moved);
    close(fit.view.tiltX, 0, degrees(3));
    close(fit.view.tiltY, -degrees(35), degrees(3));

    const fitted = capsOf(edges, fit);
    fitted.forEach((cap, i) => {
        const top = image.project(caps[i].x, caps[i].y, CAP_HEIGHT);
        close(Math.hypot(cap.face.x - top.x, cap.face.y - top.y) / toEllipse(cap.face).rx, 0, 0.06);
    });

    // An outline on the printed ring must rate worse than one on the rim, and empty table worst
    const printed = capsOf(edges, { ...fit, view: { ...fit.view, logRadius: fit.view.logRadius + Math.log(0.58) } });
    const camera = viewCamera(fit.view, edges);
    const empty = capInPhoto(camera, (rims[0].x + rims[5].x) / 2, (rims[0].y + rims[5].y) / 2, 0.03);
    const rims0 = rateOutlines(edges, fitted);
    const printed0 = rateOutlines(edges, printed);
    rims0.forEach((rating, i) => assert.ok(rating > 1 && rating > printed0[i] + 0.1, `${rating} vs ${printed0[i]}`));
    assert.ok(rateOutlines(edges, [empty])[0] < 0.6);
});

const cv = createRequire(import.meta.url)('../js/vendor/opencv.js');
const cvReady = cv.Mat ? Promise.resolve() : new Promise(resolve => { cv.onRuntimeInitialized = resolve; });

for (const angle of [0, 25, 45]) {
    test(`detectCaps finds and straightens caps photographed at ${angle} degrees`, async () => {
        await cvReady;
        const caps = grid(4, 3);
        const image = photo3d({ width: 800, height: 600, tilt: degrees(angle), distance: 13, focal: 800 * 26 / 36, caps });
        const found = await detectCaps(cv, image);
        assert.equal(found.length, caps.length);
        for (const cap of caps) {
            const top = image.project(cap.x, cap.y, CAP_HEIGHT);
            const near = found.find(({ face }) => Math.hypot(face.x - top.x, face.y - top.y) < 0.12 * face.rx);
            assert.ok(near, `artwork of the cap at ${cap.x},${cap.y}`);
            const left = image.project(cap.x - 1, cap.y, 0);
            const right = image.project(cap.x + 1, cap.y, 0);
            close(2 * near.face.rx / (right.x - left.x), 1, 0.12, 'width');
        }
        const middle = found.reduce((a, b) => Math.hypot(a.x - 400, a.y - 300) < Math.hypot(b.x - 400, b.y - 300) ? a : b);
        close(middle.face.ry / middle.face.rx, Math.cos(degrees(angle)), 0.1, 'flattening');
    });
}
