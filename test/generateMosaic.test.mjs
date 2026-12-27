import test from 'node:test';
import assert from 'node:assert/strict';
import { colorDistance } from '../js/colorUtils.js';
import { generateMosaicOptimized } from '../js/gridGenerator.js';

const BLACK = { r: 0, g: 0, b: 0 };
const WHITE = { r: 255, g: 255, b: 255 };
const cap = (id, color, quantity) => ({ id, name: `Cap ${id}`, color, quantity, imageData: `data:${id}` });

/** Image of 10 x 10 px blocks, one color per cell of a square grid */
function blockImage(colors) {
    const width = colors[0].length * 10;
    const height = colors.length * 10;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const c = colors[Math.floor(y / 10)][Math.floor(x / 10)];
            data.set([c.r, c.g, c.b, 255], (y * width + x) * 4);
        }
    }
    return { width, height, data };
}

test.before(() => {
    globalThis.document = {
        createElement: () => {
            let image;
            return { getContext: () => ({ drawImage: img => { image = img; }, getImageData: () => image }) };
        }
    };
});
test.after(() => { delete globalThis.document; });

const image = blockImage([[BLACK, WHITE], [WHITE, BLACK]]);
const dimensions = { width: 2, height: 2, layout: 'square' };
const ids = grid => grid.map(row => row.map(cell => cell.beercapId));

test('maps the assignment to grid cells and statistics', async () => {
    const caps = [cap('w', { r: 250, g: 250, b: 250 }, 5), cap('none', BLACK, 0), cap('b', { r: 9, g: 9, b: 9 }, 2)];
    const progress = [];
    const { grid, usageStats } = await generateMosaicOptimized(image, caps, dimensions, (text, percent) => progress.push(percent));
    assert.deepEqual(ids(grid), [['b', 'w'], ['w', 'b']]);
    assert.deepEqual(grid[0][1], {
        beercapId: 'w', beercapName: 'Cap w', beercapColor: caps[0].color, beercapImage: 'data:w',
        targetColor: WHITE, row: 0, col: 1, angle: 0
    });
    assert.equal(usageStats.totalUsed, 4);
    assert.equal(usageStats.totalRemaining, 3);
    assert.deepEqual(usageStats.beercapUsage.map(b => [b.id, b.used, b.remaining]), [['w', 2, 3], ['b', 2, 0]]);
    const expected = 2 * colorDistance(BLACK, caps[2].color) + 2 * colorDistance(WHITE, caps[0].color);
    assert.ok(Math.abs(usageStats.totalColorError - expected) < 1e-9);
    assert.ok(progress.every((x, k) => k === 0 || x >= progress[k - 1]));
    assert.equal(progress.at(-1), 100);
});

test('uses a supplied cost table', async () => {
    const caps = [cap('w', WHITE, 4), cap('b', BLACK, 4)];
    const { grid } = await generateMosaicOptimized(image, caps, dimensions, null, {
        // Reversed colors, negative and asynchronous
        buildCosts: async (cells, beercaps) =>
            cells.flatMap(cell => beercaps.map(b => -colorDistance(cell.color, b.color)))
    });
    assert.deepEqual(ids(grid), [['w', 'b'], ['b', 'w']]);
});

test('too few caps leave empty cells', async t => {
    t.mock.method(console, 'warn', () => {});
    const { grid, usageStats } = await generateMosaicOptimized(image, [cap('w', WHITE, 2)], dimensions);
    assert.deepEqual(ids(grid), [[null, 'w'], ['w', null]]);
    assert.equal(grid[0][0].beercapName, 'EMPTY');
    assert.equal(usageStats.totalRemaining, 0);
});
