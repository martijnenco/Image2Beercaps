import test from 'node:test';
import assert from 'node:assert/strict';
import { cellCentre, mosaicSize, cellNeighbours, chooseGrid, mapToImage, cellInImage } from '../js/geometry.js';
import { getDiscAverageColor, sampleCellColors } from '../js/imageSampling.js';
import { calculateGridDimensions } from '../js/gridGenerator.js';

const LAYOUTS = ['hex', 'square'];
const near = (actual, expected, tolerance, message) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}, expected ${expected}`);

/** Image whose pixel colors come from paint(x, y) at the pixel centre */
function makeImage(width, height, paint) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            data.set([...paint(x + 0.5, y + 0.5), 255], (y * width + x) * 4);
        }
    }
    return { width, height, data };
}

test('grid keeps the image proportions and never exceeds the caps', () => {
    const shapes = [[1000, 1000], [1500, 1000], [1000, 1500], [1920, 1080], [3000, 1000], [500, 2000]];
    for (const layout of LAYOUTS) {
        for (const caps of [100, 237, 500, 1000, 3001]) {
            for (const [w, h] of shapes) {
                const grid = calculateGridDimensions(caps, w, h, layout);
                const size = mosaicSize(grid.width, grid.height, layout);
                const label = `${layout} ${caps} caps ${w}x${h}`;
                assert.equal(grid.totalCells, grid.width * grid.height);
                assert.equal(grid.layout, layout);
                assert.ok(grid.totalCells <= caps, `${label} uses ${grid.totalCells}`);
                assert.ok(grid.totalCells >= caps * 0.7, `${label} uses only ${grid.totalCells}`);
                near(size.width / size.height / (w / h), 1, caps < 500 ? 0.08 : 0.05, label);
            }
        }
    }
});

test('tiny and extreme cases still give a valid grid within the caps', () => {
    for (const layout of LAYOUTS) {
        for (let caps = 1; caps <= 40; caps++) {
            for (const aspect of [0.001, 0.3, 1, 2.2, 1000]) {
                const { cols, rows } = chooseGrid(aspect, layout, { maxCaps: caps });
                assert.ok(Number.isInteger(cols) && Number.isInteger(rows) && cols >= 1 && rows >= 1);
                assert.ok(cols * rows <= caps);
            }
        }
    }
});

test('a physical size limits the grid and is filled', () => {
    assert.deepEqual(chooseGrid(1.5, 'square', { maxWidth: 30 }), { cols: 30, rows: 20 });
    assert.deepEqual(chooseGrid(1.5, 'square', { maxHeight: 20 }), { cols: 30, rows: 20 });
    assert.deepEqual(chooseGrid(1.5, 'square', { maxWidth: 60, maxHeight: 20 }), { cols: 30, rows: 20 });

    for (const aspect of [0.5, 1, 1.7]) {
        for (const limit of [10, 24.5, 40]) {
            const byWidth = chooseGrid(aspect, 'hex', { maxWidth: limit });
            const wide = mosaicSize(byWidth.cols, byWidth.rows, 'hex');
            assert.ok(wide.width <= limit && wide.width > limit - 1.6, `width ${wide.width} for ${limit}`);
            near(wide.width / wide.height / aspect, 1, 0.08, 'aspect by width');

            const byHeight = chooseGrid(aspect, 'hex', { maxHeight: limit });
            const tall = mosaicSize(byHeight.cols, byHeight.rows, 'hex');
            assert.ok(tall.height <= limit && tall.height > limit - 1.8, `height ${tall.height} for ${limit}`);
            near(tall.width / tall.height / aspect, 1, 0.1, 'aspect by height');
        }
    }

    const both = chooseGrid(1, 'hex', { maxWidth: 30, maxCaps: 200 });
    assert.ok(both.cols * both.rows <= 200 && both.cols * both.rows > 170);
    assert.throws(() => chooseGrid(1, 'hex', {}));
});

test('caps lie inside the mosaic, never overlap, and touch exactly their neighbours', () => {
    for (const layout of LAYOUTS) {
        const cols = 5, rows = 6;
        const size = mosaicSize(cols, rows, layout);
        const cells = [];
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) cells.push({ row, col, ...cellCentre(row, col, layout) });
        }
        // The bounds are tight: caps reach all four sides without crossing them
        near(Math.min(...cells.map(c => c.x)), 0.5, 1e-9, 'left');
        near(Math.min(...cells.map(c => c.y)), 0.5, 1e-9, 'top');
        near(Math.max(...cells.map(c => c.x)), size.width - 0.5, 1e-9, 'right');
        near(Math.max(...cells.map(c => c.y)), size.height - 0.5, 1e-9, 'bottom');

        for (const a of cells) {
            const touching = [];
            for (const b of cells) {
                if (a === b) continue;
                const distance = Math.hypot(a.x - b.x, a.y - b.y);
                assert.ok(distance > 1 - 1e-9, `${layout} caps overlap`);
                if (distance < 1 + 1e-9) touching.push(`${b.row},${b.col}`);
            }
            const neighbours = cellNeighbours(a.row, a.col, cols, rows, layout).map(n => `${n.row},${n.col}`);
            assert.deepEqual(neighbours.sort(), touching.sort());
        }
    }
});

test('the mosaic is centred on the image with one scale, and can be shifted', () => {
    const grid = { cols: 10, rows: 10, layout: 'square' };
    const wide = mapToImage(grid, 1200, 1000);
    assert.deepEqual(cellInImage(wide, 0, 0), { x: 150, y: 50, radius: 50 });
    assert.deepEqual(cellInImage(wide, 9, 9), { x: 1050, y: 950, radius: 50 });
    const shifted = mapToImage(grid, 1200, 1000, { x: 0.5, y: -0.25 });
    assert.deepEqual(cellInImage(shifted, 0, 0), { x: 200, y: 25, radius: 50 });
});

test('the average covers the disc, not its bounding square', () => {
    const inside = (x, y) => Math.hypot(x - 50, y - 50) <= 30;
    const image = makeImage(100, 100, (x, y) => inside(x, y) ? [200, 100, 50] : [0, 0, 255]);
    assert.deepEqual(getDiscAverageColor(image, 50, 50, 30), { r: 200, g: 100, b: 50 });

    const halves = makeImage(100, 100, x => x < 50 ? [0, 0, 0] : [200, 200, 200]);
    assert.equal(getDiscAverageColor(halves, 50, 50, 20).r, 100);
    assert.equal(getDiscAverageColor(halves, 50.6, 10.5, 0.1).r, 200, 'smaller than a pixel');
    assert.equal(getDiscAverageColor(halves, 130, 50, 10).r, 200, 'outside the image');
});

test('every cell samples exactly the disc its cap covers', () => {
    for (const layout of LAYOUTS) {
        for (const [width, height] of [[600, 400], [400, 600]]) {
            const dimensions = calculateGridDimensions(60, width, height, layout);
            const size = mosaicSize(dimensions.width, dimensions.height, layout);
            const scale = Math.min(width / size.width, height / size.height);
            const left = (width - size.width * scale) / 2;
            const top = (height - size.height * scale) / 2;
            const colorOf = (row, col) => [20 + row * 12, 20 + col * 12, 90];

            // Paint each cap's disc in its own color on a white background
            const discs = [];
            for (let row = 0; row < dimensions.height; row++) {
                for (let col = 0; col < dimensions.width; col++) {
                    const x = col + 0.5 + (layout === 'hex' && row % 2 === 0 ? 0.5 : 0);
                    const y = 0.5 + row * (layout === 'hex' ? Math.sqrt(3) / 2 : 1);
                    discs.push({ x: left + x * scale, y: top + y * scale, color: colorOf(row, col) });
                }
            }
            const image = makeImage(width, height, (x, y) =>
                discs.find(d => Math.hypot(d.x - x, d.y - y) <= scale / 2 + 1e-6)?.color ?? [255, 255, 255]);

            const cells = sampleCellColors(image, dimensions);
            assert.equal(cells.length, dimensions.totalCells);
            for (const { row, col, color } of cells) {
                assert.deepEqual([color.r, color.g, color.b], colorOf(row, col), `${layout} ${row},${col}`);
            }
        }
    }
});
