import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
    addConcentricEvidence, chooseCapRadius, edgeNormals, fitWithin, impliedCaps, keepConsistent, median,
    radiusToSlider, removeOverlaps, ringProfile, scaleCircles, sliderToRadius
} from '../js/capGeometry.js';
import { detectCaps } from '../js/capDetector.js';

const ring = (x, y, radius, support = 1) => ({ x, y, radius, support, score: support });

test('fitWithin respects side and pixel limits and never enlarges', () => {
    assert.deepEqual(fitWithin(4000, 3000, { maxSide: 1600 }), { width: 1600, height: 1200, scale: 0.4 });
    assert.deepEqual(fitWithin(640, 480, { maxSide: 1600 }), { width: 640, height: 480, scale: 1 });
    const big = fitWithin(8064, 6048, { maxPixels: 16e6 });
    assert.ok(big.width * big.height <= 16e6 && big.width * big.height > 15.9e6);
    assert.ok(Math.abs(big.width / big.height - 4 / 3) < 0.001);
});

test('circles map to full resolution and back', () => {
    const small = [{ x: 10, y: 20, radius: 5, support: 0.9 }];
    const full = scaleCircles(small, 2.5);
    assert.deepEqual(full, [{ x: 25, y: 50, radius: 12.5, support: 0.9 }]);
    assert.deepEqual(scaleCircles(full, 1 / 2.5), small);
});

test('removeOverlaps drops nested rings and near-duplicates but keeps touching caps', () => {
    const kept = removeOverlaps([
        ring(100, 100, 50, 0.9), ring(100, 100, 30, 0.7), ring(104, 98, 52, 0.8), ring(199, 100, 50, 0.85)
    ]);
    assert.deepEqual(kept.map(c => [c.x, c.radius]), [[100, 50], [199, 50]]);
});

test('chooseCapRadius prefers the rims over crisper inner rings', () => {
    const rings = [0, 1, 2, 3, 4, 5].flatMap(i => [ring(i * 110, 0, 50, 0.78), ring(i * 110, 0, 36, 1)]);
    assert.equal(chooseCapRadius(rings), 50);
});

test('chooseCapRadius prefers many equal caps over the plate they lie on', () => {
    const caps = Array.from({ length: 10 }, (_, i) => ring(150 * Math.cos(i * 0.628), 150 * Math.sin(i * 0.628), 40));
    assert.equal(chooseCapRadius([...caps, ring(0, 0, 200)]), 40);
    assert.equal(chooseCapRadius([]), null);
});

test('keepConsistent drops odd sizes and faint circles', () => {
    const caps = [50, 51, 49, 50, 52].map((radius, i) => ring(i * 110, 0, radius));
    assert.deepEqual(keepConsistent([...caps, ring(900, 0, 80), ring(990, 0, 50, 0.61)]), caps);
});

test('a faint rim counts more when a clear ring shares its centre', () => {
    const [inner, rim] = addConcentricEvidence([ring(0, 0, 30, 1), ring(0, 0, 50, 0.4)]);
    assert.equal(inner.support, 1);
    assert.equal(rim.support, 0.7);
    assert.equal(addConcentricEvidence([ring(0, 0, 50, 0.4)])[0].support, 0.4);
});

test('a clear printed ring implies a cap, but a visible rim in the same place wins', () => {
    const implied = impliedCaps([ring(0, 0, 30, 1), ring(0, 0, 35, 0.6)], 50);
    assert.deepEqual(implied.map(c => c.radius), [50]);
    assert.deepEqual(removeOverlaps([...implied, ring(6, 0, 50, 0.7)]).map(c => c.x), [6]);
    assert.equal(keepConsistent([ring(200, 0, 50), ring(400, 0, 50), ...implied]).length, 3);
});

test('ringProfile peaks at the edge of a disc', () => {
    const size = 100;
    const level = (x, y) => Math.min(200, Math.max(0, (30 - Math.hypot(x - 50, y - 50) + 1) * 100));
    const gx = new Float32Array(size * size);
    const gy = new Float32Array(size * size);
    for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
            gx[y * size + x] = level(x + 1, y) - level(x - 1, y);
            gy[y * size + x] = level(x, y + 1) - level(x, y - 1);
        }
    }
    const edges = edgeNormals([{ gx, gy }], size, size, { minStrong: 30, maxStrong: 120 });
    const centred = ringProfile(edges, 50, 50, 10, 45).support;
    assert.ok(centred[30] > 0.95);
    assert.equal(centred[22], 0);
    assert.equal(centred[38], 0);
    assert.ok(ringProfile(edges, 58, 50, 10, 45).support[30] < 0.5, 'an off-centre ring must fit badly');
});

test('slider positions and radii convert both ways', () => {
    for (const value of [0, 25, 60, 100]) {
        assert.equal(radiusToSlider(sliderToRadius(value, 4000, 3000), 4000, 3000), value);
    }
    assert.equal(sliderToRadius(100, 4000, 3000), 1500);
    assert.equal(radiusToSlider(1, 4000, 3000), 0);
});

// End to end with the vendored OpenCV: crimped caps with printed rings on a noisy, unevenly lit table
const cv = createRequire(import.meta.url)('../js/vendor/opencv.js');
const cvReady = cv.Mat ? Promise.resolve() : new Promise(resolve => { cv.onRuntimeInitialized = resolve; });

function photo(width, height, caps) {
    const data = new Uint8ClampedArray(width * height * 4);
    let seed = 7;
    const colours = [[190, 40, 40], [235, 225, 200], [40, 80, 170], [30, 120, 60]];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let colour = [140, 135, 125];
            caps.forEach((cap, i) => {
                const dx = x - cap.x;
                const dy = y - cap.y;
                const distance = Math.hypot(dx, dy) / cap.radius;
                const rim = 1 - 0.03 * (0.5 + 0.5 * Math.cos(21 * Math.atan2(dy, dx)));
                if (distance > rim) return;
                colour = colours[i % colours.length];
                if (distance > 0.62 && distance < 0.68) colour = colour.map(v => 255 - v);
            });
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            const noise = ((seed >> 16) % 25) - 12;
            const light = 1.05 - 0.3 * (x / width);
            const i = (y * width + x) * 4;
            for (let c = 0; c < 3; c++) data[i + c] = colour[c] * light + noise;
            data[i + 3] = 255;
        }
    }
    return { width, height, data };
}

function grid(columns, rows, pitch, radius) {
    return Array.from({ length: columns * rows }, (_, i) => ({
        x: pitch * (0.6 + i % columns), y: pitch * (0.6 + Math.floor(i / columns)), radius
    }));
}

for (const [name, width, height, caps] of [
    ['small caps', 640, 480, grid(9, 6, 70, 27)],
    ['medium caps', 1200, 900, grid(6, 4, 190, 82)],
    ['large caps', 1200, 900, grid(3, 2, 380, 165)],
    ['a single cap', 800, 600, [{ x: 420, y: 280, radius: 150 }]],
    ['no caps', 800, 600, []]
]) {
    test(`detectCaps finds ${name} without knowing their size`, async () => {
        await cvReady;
        const found = await detectCaps(cv, photo(width, height, caps));
        assert.equal(found.length, caps.length);
        for (const cap of caps) {
            assert.ok(found.some(c =>
                Math.hypot(c.x - cap.x, c.y - cap.y) < 0.1 * cap.radius &&
                Math.abs(c.radius / cap.radius - 1) < 0.1), `cap at ${cap.x},${cap.y}`);
        }
    });
}

test('detectCaps follows a given cap size', async () => {
    await cvReady;
    const caps = [...grid(3, 2, 200, 40), { x: 1000, y: 700, radius: 150 }];
    const image = photo(1200, 900, caps);
    assert.deepEqual((await detectCaps(cv, image, { radius: 140 })).map(c => Math.round(c.x / 100)), [10]);
    assert.equal((await detectCaps(cv, image, { radius: 43 })).length, 6);
    assert.equal(median((await detectCaps(cv, image)).map(c => Math.round(c.radius / 10))), 4);
});
