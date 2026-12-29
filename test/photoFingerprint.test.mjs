import test from 'node:test';
import assert from 'node:assert/strict';
import { isSameLayout, isSamePicture, layoutFingerprint, pictureFingerprint } from '../js/photoFingerprint.js';
import { findScannedPhoto, forgetScannedPhotos, getScannedPhotos, rememberScannedPhotos } from '../js/scannedPhotos.js';
import { createTableCamera } from '../js/tableCamera.js';

function createRandom(seed) {
    return () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    };
}

const CAP = 0.045; // Cap radius on a table that is 1 away from the camera
const DESIGNS = ['#c8102e', '#f5f5f5', '#1b7a3d', '#e8b21c', '#22242a', '#1f4fa3', '#9a9ea3', '#7b4a22']
    .map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));

/** Caps thrown on a table */
function randomLayout(random, count, designs = DESIGNS.length) {
    const caps = [];
    while (caps.length < count) {
        const cap = { x: (random() - 0.5) * 0.8, y: (random() - 0.5) * 0.55, design: Math.floor(random() * designs) };
        if (caps.every(other => Math.hypot(cap.x - other.x, cap.y - other.y) > 2.05 * CAP)) caps.push(cap);
    }
    return caps;
}

/** Caps put in rows by hand */
function gridLayout(random, cols, rows, designAt) {
    const wobble = () => (random() - 0.5) * 0.4 * CAP;
    return Array.from({ length: cols * rows }, (_, i) => {
        const [col, row] = [i % cols, Math.floor(i / cols)];
        return { x: (col - cols / 2) * 2.3 * CAP + wobble(), y: (row - rows / 2) * 2.3 * CAP + wobble(), design: designAt(col, row) };
    });
}

/** What the scanner finds in a photo of the layout: not quite exact, in other light and from another angle */
function photograph(random, caps, { tilt = 0, direction = 0, turn = 0, light = [1, 1, 1] } = {}) {
    const camera = createTableCamera({
        tiltX: tilt * Math.cos(direction), tiltY: tilt * Math.sin(direction), focal: 5000, centreX: 3000, centreY: 2000
    });
    const noise = (size) => (random() - 0.5) * size;
    return layoutFingerprint(caps.map(({ x, y, design }) => {
        const { x: px, y: py, matrix: [a, b, c, d] } = camera.toPhoto(
            x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn), 0.2 * CAP);
        const radius = CAP * Math.sqrt(Math.abs(a * d - b * c));
        const [r, g, blue] = DESIGNS[design].map((value, i) => Math.min(255, Math.round(value * light[i] + noise(16))));
        return { circle: { x: px + noise(0.12 * radius), y: py + noise(0.12 * radius), radius }, color: { r, g, b: blue } };
    }));
}

const OTHER_ANGLE = { tilt: 0.4, direction: 2, turn: 0.7, light: [1.15, 1, 0.8] };

test('a second photo of the same caps is recognized from another angle, in other light and with caps missed', () => {
    const random = createRandom(1);
    for (let i = 0; i < 5; i++) {
        const caps = randomLayout(random, 30);
        const first = photograph(random, caps);
        assert.ok(isSameLayout(first, photograph(random, caps, OTHER_ANGLE)));
        assert.ok(isSameLayout(first, photograph(random, caps.slice(2), OTHER_ANGLE)));
    }
});

test('other photos of the same designs are not mistaken for a second photo', () => {
    const random = createRandom(2);
    for (let i = 0; i < 10; i++) {
        assert.ok(!isSameLayout(photograph(random, randomLayout(random, 30, 2)), photograph(random, randomLayout(random, 30, 2))));
        assert.ok(!isSameLayout(photograph(random, randomLayout(random, 9, 1)), photograph(random, randomLayout(random, 9, 1))));
    }
});

test('caps in neat rows are only recognized if their designs tell them apart', () => {
    const random = createRandom(3);
    const grid = (designAt) => gridLayout(random, 6, 5, designAt);
    assert.ok(!isSameLayout(photograph(random, grid(() => 0)), photograph(random, grid(() => 0))), 'two loads of one design');
    const mixed = () => Math.floor(random() * DESIGNS.length);
    assert.ok(!isSameLayout(photograph(random, grid(mixed)), photograph(random, grid(mixed))));
    const caps = grid(mixed);
    assert.ok(isSameLayout(photograph(random, caps), photograph(random, caps, OTHER_ANGLE)));
});

test('a layout with few caps, or with many more, is never the same', () => {
    const random = createRandom(4);
    const caps = randomLayout(random, 30);
    assert.ok(!isSameLayout(photograph(random, caps.slice(0, 5)), photograph(random, caps.slice(0, 5))));
    assert.ok(!isSameLayout(photograph(random, caps), photograph(random, caps.slice(0, 20))));
    assert.deepEqual(layoutFingerprint([]), []);
});

/** Photo of caps on paper, drawn at any size */
function drawPhoto(width, height, caps, change = (value) => value) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [u, v] = [(x + 0.5) / width * 3, (y + 0.5) / height * 2];
            const cap = caps.find(([cx, cy]) => Math.hypot(u - cx, v - cy) < 0.12);
            const color = cap ? cap[2] : [205, 200, 190];
            for (let c = 0; c < 3; c++) data[(y * width + x) * 4 + c] = change(color[c]);
            data[(y * width + x) * 4 + 3] = 255;
        }
    }
    return { data, width, height };
}

test('the same picture is recognized after resizing and saving again, not with one other cap', () => {
    const random = createRandom(5);
    const caps = [[0.5, 0.5, [200, 20, 40]], [1.2, 0.8, [30, 30, 40]], [2.3, 1.4, [240, 240, 235]]];
    const photo = pictureFingerprint(drawPhoto(900, 600, caps));
    assert.ok(isSamePicture(photo, pictureFingerprint(drawPhoto(400, 267, caps, value => value + random() * 12 - 6))));
    const exchanged = [...caps.slice(0, 2), [2.3, 1.4, [30, 120, 60]]];
    assert.ok(!isSamePicture(photo, pictureFingerprint(drawPhoto(900, 600, exchanged))));
    assert.ok(!isSamePicture(photo, pictureFingerprint(drawPhoto(900, 900, caps))), 'another shape');
});

/** localStorage with limited room */
function createStorage(room = Infinity) {
    const values = new Map();
    return {
        getItem: key => values.get(key) ?? null,
        setItem(key, value) {
            if (value.length > room) throw new Error('full');
            values.set(key, value);
        },
        removeItem: key => values.delete(key)
    };
}

test('photos in the library are found again by picture or layout, and take little room', () => {
    const random = createRandom(6);
    const storage = createStorage();
    const caps = randomLayout(random, 30);
    const picture = (shade) => pictureFingerprint(drawPhoto(90, 60, [[1.5, 1, [shade, shade, shade]]]));
    const photo = { picture: picture(20), layout: photograph(random, caps) };
    rememberScannedPhotos([photo], storage);
    assert.ok(storage.getItem('beercap_scanned_photos').length < 2500);

    const scanned = getScannedPhotos(storage);
    assert.ok(findScannedPhoto(scanned, { picture: picture(20) }).date <= Date.now());
    assert.ok(findScannedPhoto(scanned, { picture: picture(250), layout: photograph(random, caps, OTHER_ANGLE) }));
    assert.equal(findScannedPhoto(scanned, { picture: picture(250), layout: photograph(random, randomLayout(random, 30)) }), null);

    forgetScannedPhotos(storage);
    assert.deepEqual(getScannedPhotos(storage), []);
});

test('damaged or full storage only costs the warning', () => {
    const storage = createStorage(100);
    rememberScannedPhotos([{ picture: { aspect: 1, grey: 'x'.repeat(200) }, layout: [] }], storage);
    assert.deepEqual(getScannedPhotos(storage), []);
    for (const text of ['{', '{}', '[null, {"date": 1}]']) {
        storage.setItem('beercap_scanned_photos', text);
        assert.deepEqual(getScannedPhotos(storage), []);
    }
});
