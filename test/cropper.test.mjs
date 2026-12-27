import test from 'node:test';
import assert from 'node:assert/strict';
import {
    clampCircle, centredCircle, radiusLimits, radiusToZoom, zoomToRadius, guessCapCircle
} from '../js/cropper.js';
import { discAverageColor } from '../js/colorUtils.js';

/** Paint an RGBA image from a (x, y) => [r, g, b] function, with a little repeatable noise */
function paint(width, height, colorAt, noise = 0) {
    const data = new Uint8ClampedArray(width * height * 4);
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const color = colorAt(x + 0.5, y + 0.5);
            for (let c = 0; c < 3; c++) data[(y * width + x) * 4 + c] = color[c] + random() * noise;
            data[(y * width + x) * 4 + 3] = 255;
        }
    }
    return { data, width, height };
}

function assertInside({ cx, cy, r }, width, height) {
    assert.ok(cx - r >= -1e-9 && cy - r >= -1e-9 && cx + r <= width + 1e-9 && cy + r <= height + 1e-9);
}

function assertNear(found, wanted, tolerance) {
    assert.ok(found, 'no circle found');
    for (const key of ['cx', 'cy', 'r']) {
        assert.ok(Math.abs(found[key] - wanted[key]) <= tolerance,
            `${key}: ${found[key]} is not close to ${wanted[key]}`);
    }
}

test('clampCircle keeps the circle inside the photo', () => {
    for (const wanted of [
        { cx: -50, cy: 500, r: 40 }, { cx: 400, cy: 0, r: 1000 }, { cx: 10, cy: 10, r: 0.1 }
    ]) {
        const circle = clampCircle(wanted, 300, 200);
        assertInside(circle, 300, 200);
        const { min, max } = radiusLimits(300, 200);
        assert.ok(circle.r >= min && circle.r <= max);
    }
    const allowed = { cx: 120, cy: 90, r: 50 };
    assert.deepEqual(clampCircle(allowed, 300, 200), allowed);
});

test('tiny photos still give a valid circle', () => {
    assert.deepEqual(clampCircle({ cx: 0, cy: 0, r: 1 }, 6, 10), { cx: 3, cy: 3, r: 3 });
    assert.equal(radiusToZoom(3, 6, 10), 0);
    assert.equal(zoomToRadius(1, 6, 10), 3);
});

test('zoom runs from the whole photo to the closest view and back', () => {
    const { min, max } = radiusLimits(4000, 3000);
    assert.equal(zoomToRadius(0, 4000, 3000), max);
    assert.ok(Math.abs(zoomToRadius(1, 4000, 3000) - min) < 1e-9);
    assert.ok(Math.abs(radiusToZoom(zoomToRadius(0.3, 4000, 3000), 4000, 3000) - 0.3) < 1e-9);
    assert.deepEqual(centredCircle(4000, 3000), { cx: 2000, cy: 1500, r: 1500 });
});

test('guessCapCircle finds an off-center cap', () => {
    const cap = { cx: 95, cy: 38, r: 24 };
    const image = paint(128, 80, (x, y) =>
        Math.hypot(x - cap.cx, y - cap.cy) < cap.r ? [190, 30, 30] : [120, 160, 120], 30);
    assertNear(guessCapCircle(image), cap, 1.5);
});

test('guessCapCircle takes the rim rather than a printed ring, on an uneven table', () => {
    const cap = { cx: 45, cy: 72, r: 30 };
    const image = paint(90, 128, (x, y) => {
        const d = Math.hypot(x - cap.cx, y - cap.cy);
        if (d < 15) return [20, 60, 160];
        if (d < cap.r) return [235, 235, 225];
        return [110 + x / 3, 80 + x / 3, 50 + y / 4];
    }, 24);
    assertNear(guessCapCircle(image), cap, 1.5);
});

test('guessCapCircle gives up when nothing looks like a cap', () => {
    assert.equal(guessCapCircle(paint(100, 80, () => [128, 128, 128], 10)), null);
    assert.equal(guessCapCircle(paint(100, 80, (x) => (x < 50 ? [20, 20, 20] : [230, 230, 230]))), null);
});

test('discAverageColor ignores the background in the corners', () => {
    const size = 64;
    const image = paint(size, size, (x, y) =>
        Math.hypot(x - size / 2, y - size / 2) <= size / 2 ? [200, 40, 10] : [0, 255, 255]);
    assert.deepEqual(discAverageColor(image.data, size), { r: 200, g: 40, b: 10 });
});

test('discAverageColor is even-handed left to right and skips transparent pixels', () => {
    const size = 20;
    const image = paint(size, size, (x) => (x < size / 2 ? [0, 0, 0] : [200, 200, 200]));
    assert.deepEqual(discAverageColor(image.data, size), { r: 100, g: 100, b: 100 });
    for (let i = 0; i < size * size; i++) if (i % size < size / 2) image.data[i * 4 + 3] = 0;
    assert.deepEqual(discAverageColor(image.data, size), { r: 200, g: 200, b: 200 });
});
