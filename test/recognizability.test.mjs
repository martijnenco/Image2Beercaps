import test from 'node:test';
import assert from 'node:assert/strict';
import { compareResults } from '../js/imageRanking.js';
import { sampleCellColors } from '../js/imageSampling.js';
import { buildLegibilityCosts, buildLegibilityPicture } from '../js/legibility.js';
import { solvePicture } from '../js/pictureSearch.js';
import { levelOf, rateMosaic } from '../js/recognizability.js';

const dimensions = { width: 22, height: 25, layout: 'hex' };
const grey = v => ({ r: v, g: v, b: v });
const caps = [
    ...[15, 45, 75, 105, 135, 165, 195, 235].map(v => ({ color: grey(v), quantity: 45 })),
    ...[[150, 40, 40], [40, 90, 150], [210, 170, 60], [60, 130, 70]]
        .map(([r, g, b]) => ({ color: { r, g, b }, quantity: 60 }))
];

/** Image from a function of position (0 to 1 in both directions) that returns a color */
function draw(colorAt, size = 300) {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const { r, g, b } = colorAt((x + 0.5) / size, (y + 0.5) / size);
            data.set([r, g, b, 255], (y * size + x) * 4);
        }
    }
    return { data, width: size, height: size };
}

/** The app's mosaic, as a color per cell */
function makeMosaic(imageData) {
    const cells = sampleCellColors(imageData, dimensions);
    const assignment = solvePicture({
        costs: buildLegibilityCosts(cells, caps, dimensions),
        cellCount: cells.length,
        typeCount: caps.length,
        capacities: caps.map(cap => cap.quantity),
        picture: buildLegibilityPicture(cells, caps, dimensions)
    });
    return Array.from(assignment, type => caps[type].color);
}
const rate = (imageData, cellColors = makeMosaic(imageData)) =>
    rateMosaic({ imageData, gridDimensions: dimensions, cellColors });

const inEllipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1;
const portrait = (x, y) => {
    if (inEllipse(x, y, 0.4, 0.45, 0.04, 0.025) || inEllipse(x, y, 0.6, 0.45, 0.04, 0.025)) return grey(20);
    if (inEllipse(x, y, 0.5, 0.65, 0.09, 0.025)) return { r: 150, g: 60, b: 60 };
    if (inEllipse(x, y, 0.5, 0.5, 0.2, 0.27)) return { r: 230, g: 185, b: 155 };
    if (inEllipse(x, y, 0.5, 0.42, 0.29, 0.35)) return { r: 50, g: 32, b: 24 };
    if (inEllipse(x, y, 0.5, 1.05, 0.45, 0.25)) return { r: 50, g: 60, b: 110 };
    return { r: 180, g: 200, b: 205 };
};
const ring = (x, y) => Math.abs(Math.hypot(x - 0.5, y - 0.5) - 0.3) < 0.08;
const logo = (x, y) => ring(x, y) ? { r: 176, g: 28, b: 36 } : grey(245);
// Dark and light bars, much narrower than a cap
const fineText = (x, y) => (y * 12) % 1 < 0.6 && Math.sin(x * 400 + Math.sin(y * 90) * 3) > 0 ? grey(20) : grey(240);

const logoImage = draw(logo);
const logoMosaic = makeMosaic(logoImage);

test('a plain image is not rated above a clear portrait or logo', () => {
    const plain = rate(draw(() => grey(128)));
    assert.deepEqual(plain, { score: 0, problem: 'contrast' });
    for (const result of [rate(draw(portrait)), rate(logoImage, logoMosaic)]) {
        assert.equal(result.problem, null);
        assert.equal(levelOf(result.score), 'good', `${result.score}`);
    }
});

test('the score falls as the mosaic loses the picture', () => {
    // Swap more and more caps with others far away
    const scores = [0, 0.15, 0.5, 1].map(share => {
        const cells = [...logoMosaic];
        for (let n = 0; n < cells.length * share / 2; n++) {
            const i = n * 7 % cells.length;
            const k = (i * 211 + 97) % cells.length;
            [cells[i], cells[k]] = [cells[k], cells[i]];
        }
        return rate(logoImage, cells).score;
    });
    for (let n = 1; n < scores.length; n++) assert.ok(scores[n] < scores[n - 1] - 0.05, scores.join(' '));
    assert.ok(scores[3] < 0.35, scores.join(' '));

    // The same caps everywhere, and light and dark swapped
    assert.ok(rate(logoImage, logoMosaic.map(() => grey(120))).score < 0.01);
    const greyLogo = draw((x, y) => grey(ring(x, y) ? 40 : 230));
    const isRing = sampleCellColors(greyLogo, dimensions).map(({ color }) => color.r < 128);
    assert.equal(levelOf(rate(greyLogo, isRing.map(value => grey(value ? 60 : 200))).score), 'good');
    assert.ok(rate(greyLogo, isRing.map(value => grey(value ? 200 : 60))).score < 0.01);
});

test('size and brightness of the image hardly matter', () => {
    const { score } = rate(draw(portrait));
    const variants = {
        larger: draw(portrait, 700),
        darker: draw((x, y) => { const { r, g, b } = portrait(x, y); return { r: r * 0.5, g: g * 0.5, b: b * 0.5 }; }),
        paler: draw((x, y) => { const { r, g, b } = portrait(x, y); return { r: 120 + r * 0.5, g: 120 + g * 0.5, b: 120 + b * 0.5 }; })
    };
    for (const [name, image] of Object.entries(variants)) {
        assert.ok(Math.abs(rate(image).score - score) < 0.1, `${name}: ${rate(image).score} vs ${score}`);
    }
});

test('a shape that differs only in color counts as visible, lighter or darker', () => {
    const image = draw((x, y) => ring(x, y) ? { r: 208, g: 88, b: 80 } : { r: 90, g: 150, b: 75 });
    const isRing = sampleCellColors(image, dimensions).map(({ color }) => color.r > color.g);
    for (const [inside, outside] of [[200, 60], [60, 200]]) {
        const { score } = rate(image, isRing.map(value => grey(value ? inside : outside)));
        assert.equal(levelOf(score), 'good', `${score}`);
    }
    assert.ok(rate(image, isRing.map(() => grey(120))).score < 0.01);
});

test('details smaller than the caps and blurry images are not recognizable', () => {
    assert.deepEqual(rate(draw(fineText, 600)), { score: 0, problem: 'detail' });

    const blurry = draw((x, y) => grey(130 + 60 * Math.sin(x * 5 + 1) * Math.cos(y * 4)));
    assert.ok(rate(blurry).score < rate(logoImage, logoMosaic).score - 0.2);
});

test('gives the same result every time and accepts empty cells', () => {
    const cells = logoMosaic.map((color, i) => i % 40 ? color : null);
    const pixels = Uint8ClampedArray.from(logoImage.data);
    const first = rate(logoImage, cells);
    assert.ok(first.score > 0.3 && first.score <= 1);
    assert.deepEqual(rate(logoImage, cells), first);
    assert.deepEqual(logoImage.data, pixels);
});

test('sorts by score, with problems, unrated and unreadable images last', () => {
    const results = [
        { index: 0, unreadable: true, note: 'x' },
        { index: 1, score: 0, problem: 'contrast' },
        { index: 2, score: 0.4, problem: null },
        { index: 3, note: 'x' },
        { index: 4, score: 0.9, problem: null },
        { index: 5, score: 0, problem: 'detail' },
        { index: 6, score: 0, problem: null }
    ];
    assert.deepEqual(results.sort(compareResults).map(({ index }) => index), [4, 2, 6, 1, 5, 3, 0]);
});
