import test from 'node:test';
import assert from 'node:assert/strict';
import { cellCentre, mosaicSize } from '../js/geometry.js';
import { planPrint, tileCaps, alignmentMarks, describePages, PAPERS, MAX_PAGES } from '../js/printLayout.js';
import { neededCaps } from '../js/printPages.js';

const near = (actual, expected, tolerance, message) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}, expected ${expected}`);

const plan = options => planPrint({
    cols: 20, rows: 15, layout: 'hex', capDiameterMm: 32, capTypes: 30, format: 'life', paper: 'a4', ...options
});

// Grid, cap diameter
const MOSAICS = [
    [1, 1, 32], [1, 40, 32], [40, 1, 32], [2, 2, 5], [6, 9, 32], [20, 15, 32], [23, 17, 29.37], [13, 31, 26.7],
    [90, 67, 32], [90, 67, 5], [7, 5, 100], [3, 3, 171.3], [4, 3, 500]
];

function forEachPlan(check) {
    for (const [cols, rows, capDiameterMm] of MOSAICS) {
        for (const layout of ['hex', 'square']) {
            for (const format of ['life', 'compact']) {
                for (const paper of Object.keys(PAPERS)) {
                    const label = `${cols}x${rows} ${layout} ${capDiameterMm} mm ${format} ${paper}`;
                    check(plan({ cols, rows, layout, capDiameterMm, format, paper }), label, capDiameterMm);
                }
            }
        }
    }
}

test('every cap belongs to exactly one page', () => {
    forEachPlan((p, label) => {
        assert.equal(p.tooManyPages, false, label);
        const seen = new Map();
        for (const tile of p.tiles) {
            for (const cap of tileCaps(p, tile)) {
                if (!cap.own) continue;
                const key = `${cap.row},${cap.col}`;
                assert.ok(!seen.has(key), `${label}: cap ${key} on ${seen.get(key)} and ${tile.label}`);
                seen.set(key, tile.label);
            }
        }
        assert.equal(seen.size, p.cols * p.rows, label);
    });
});

test('joined pages put every cap, also on other pages, where the mosaic has it', () => {
    forEachPlan((p, label, capDiameterMm) => {
        if (p.format === 'life') assert.equal(p.capMm, capDiameterMm);
        for (const tile of p.tiles) {
            for (const { row, col, x, y } of tileCaps(p, tile)) {
                // Measured from the corner of the page where its lines to cut along meet
                const fromCorner = { x: x - (tile.originX + tile.x0), y: y - (tile.originY + tile.y0) };
                const centre = cellCentre(row, col, p.layout);
                near(tile.x0 + fromCorner.x, centre.x * p.capMm, 1e-6, `${label} ${tile.label} x`);
                near(tile.y0 + fromCorner.y, centre.y * p.capMm, 1e-6, `${label} ${tile.label} y`);
            }
        }
    });
});

test('tiles cover the whole mosaic without gaps or overlap', () => {
    forEachPlan((p, label) => {
        const { width, height } = mosaicSize(p.cols, p.rows, p.layout);
        assert.equal(p.tiles.length, p.tilesAcross * p.tilesDown);
        const area = p.tiles.reduce((sum, t) => sum + (t.x1 - t.x0) * (t.y1 - t.y0), 0);
        near(area / (width * height * p.capMm ** 2), 1, 1e-9, `${label} area`);
        for (const tile of p.tiles) {
            assert.ok(tile.x1 > tile.x0 && tile.y1 > tile.y0, `${label} ${tile.label} is empty`);
            const right = p.tiles.find(t => t.across === tile.across + 1 && t.down === tile.down);
            const below = p.tiles.find(t => t.across === tile.across && t.down === tile.down + 1);
            near(tile.x1, right ? right.x0 : width * p.capMm, 1e-6, `${label} ${tile.label} right`);
            near(tile.y1, below ? below.y0 : height * p.capMm, 1e-6, `${label} ${tile.label} bottom`);
        }
    });
});

test('the picture stays clear of the unprintable margin, the numbers and the footer', () => {
    forEachPlan((p, label) => {
        const paper = Object.values(PAPERS).find(({ width, height }) =>
            p.landscape ? width === p.pageHeight && height === p.pageWidth : width === p.pageWidth && height === p.pageHeight);
        assert.ok(paper, label);
        for (const tile of p.tiles) {
            assert.ok(tile.left >= 8 + 5 - 1e-6 && tile.top >= 8 + 4.5 - 1e-6, `${label} ${tile.label} top left`);
            assert.ok(tile.right <= p.pageWidth - 8 + 1e-5, `${label} ${tile.label} right ${tile.right}`);
            assert.ok(tile.bottom <= p.pageHeight - 8 - 8 + 1e-5, `${label} ${tile.label} bottom ${tile.bottom}`);
        }
    });
});

test('the parts of a cap that a page lacks are on the pages next to it', () => {
    for (const layout of ['hex', 'square']) {
        const p = plan({ layout, cols: 23, rows: 17, capDiameterMm: 29.37 });
        for (let row = 0; row < p.rows; row++) {
            for (let col = 0; col < p.cols; col++) {
                const centre = cellCentre(row, col, layout);
                for (let angle = 0; angle < 360; angle += 15) {
                    const x = (centre.x + 0.49 * Math.cos(angle * Math.PI / 180)) * p.capMm;
                    const y = (centre.y + 0.49 * Math.sin(angle * Math.PI / 180)) * p.capMm;
                    const tile = p.tiles.find(t => x >= t.x0 && x < t.x1 && y >= t.y0 && y < t.y1);
                    assert.ok(tileCaps(p, tile).some(cap => cap.row === row && cap.col === col),
                        `${layout} cap ${row},${col} is missing on ${tile.label}`);
                }
            }
        }
    }
});

test('lines stay a quarter of a cap away from the codes, and tiles have whole columns and rows', () => {
    for (const layout of ['hex', 'square']) {
        for (const capDiameterMm of [5, 26.7, 32, 60]) {
            const p = plan({ layout, capDiameterMm });
            for (const tile of p.tiles) {
                const own = tileCaps(p, tile).filter(cap => cap.own);
                const [firstCol, lastCol] = tile.columns;
                const [firstRow, lastRow] = tile.rows;
                assert.equal(own.length, (lastCol - firstCol + 1) * (lastRow - firstRow + 1));
                for (const { row, col, x, y } of own) {
                    assert.ok(row >= firstRow && row <= lastRow && col >= firstCol && col <= lastCol);
                    const gaps = [
                        x - tile.originX - tile.x0, tile.x1 - (x - tile.originX),
                        y - tile.originY - tile.y0, tile.y1 - (y - tile.originY)
                    ];
                    assert.ok(Math.min(...gaps) >= capDiameterMm / 4 - 1e-6, `${layout} ${capDiameterMm} ${gaps}`);
                }
            }
        }
    }
});

test('compact pages show each of their caps whole', () => {
    forEachPlan((p, label) => {
        if (p.format !== 'compact') return;
        for (const tile of p.tiles) {
            for (const { x, y, own } of tileCaps(p, tile)) {
                if (!own) continue;
                const radius = p.capMm / 2 - 1e-6;
                assert.ok(x - radius >= tile.left && x + radius <= tile.right &&
                    y - radius >= tile.top && y + radius <= tile.bottom, `${label} ${tile.label}`);
            }
        }
    });
});

test('alignment marks meet on neighbouring pages', () => {
    const p = plan({ cols: 23, rows: 17 });
    const inMosaic = tile => alignmentMarks(p, tile).map(({ x, y, vertical }) =>
        `${(x - tile.originX).toFixed(6)} ${(y - tile.originY).toFixed(6)} ${vertical}`);
    const counts = new Map();
    p.tiles.flatMap(inMosaic).forEach(key => counts.set(key, (counts.get(key) ?? 0) + 1));
    const seams = (p.tilesAcross - 1) * p.tilesDown + p.tilesAcross * (p.tilesDown - 1);
    assert.ok(seams > 4);
    assert.equal(counts.size, seams * 2);
    assert.ok([...counts.values()].every(count => count === 2));
});

test('uses the orientation with fewer pages', () => {
    // Life-size square caps of 32 mm: 5 × 8 fit on a portrait page, 8 × 5 on a landscape one
    const wide = plan({ layout: 'square', cols: 8, rows: 5, capTypes: 1 });
    assert.deepEqual([wide.landscape, wide.tiles.length], [true, 1]);
    const tall = plan({ layout: 'square', cols: 5, rows: 8, capTypes: 1 });
    assert.deepEqual([tall.landscape, tall.tiles.length], [false, 1]);
});

test('compact plans take few pages, never enlarge caps and stay readable', () => {
    const small = plan({ format: 'compact', cols: 12, rows: 10 });
    assert.equal(small.tiles.length, 1);
    const large = plan({ format: 'compact', cols: 90, rows: 67 });
    assert.ok(large.tiles.length <= 12, `${large.tiles.length} pages for 6030 caps`);
    assert.ok(large.capMm >= 8);
    assert.equal(plan({ format: 'compact', cols: 90, rows: 67, capDiameterMm: 6 }).capMm, 6);
});

test('page count adds up, and hopeless jobs are refused without listing their pages', () => {
    const p = plan({ capTypes: 200 });
    assert.ok(p.listPages * p.listColumns * p.listRows >= 200);
    assert.equal(p.totalPages, p.tiles.length + p.listPages + p.overviewPages);
    assert.match(describePages(p, 'a4'), new RegExp(`^${p.totalPages} pages \\(A4 `));

    const huge = plan({ cols: 90, rows: 67, capDiameterMm: 500 });
    assert.ok(huge.totalPages > MAX_PAGES);
    assert.equal(huge.tooManyPages, true);
    assert.deepEqual(huge.tiles, []);
    assert.match(describePages(huge, 'a4'), /compact plan/);
});

test('cap list counts the caps in the grid in the order of their codes, without empty cells', () => {
    const cell = id => ({ beercapId: id, beercapName: `Cap ${id}`, beercapColor: { r: 1, g: 2, b: 3 }, beercapImage: null });
    const codes = new Map([['x', 'A'], ['unused', 'B'], ['y', 'C']]);
    const caps = neededCaps([[cell('y'), cell('x')], [cell('y'), cell(null)]], codes);
    assert.deepEqual(caps.map(cap => [cap.code, cap.name, cap.count]), [['A', 'Cap x', 1], ['C', 'Cap y', 2]]);
});
