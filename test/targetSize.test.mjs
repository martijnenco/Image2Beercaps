import test from 'node:test';
import assert from 'node:assert/strict';
import { describeShortfall, formatSize, fromMm, parseSizeSettings, planMosaic, switchSizeMode, toMm } from '../js/targetSize.js';
import { calculateGridDimensions } from '../js/gridGenerator.js';

const settings = overrides => ({ ...parseSizeSettings(null), ...overrides });
const source = overrides => ({ totalCaps: 500, imageWidth: 1500, imageHeight: 1000, layout: 'square', ...overrides });

test('converts between mm, cm and inches', () => {
    assert.equal(toMm(48, 'cm'), 480);
    assert.equal(toMm(10, 'in'), 254);
    assert.equal(fromMm(480, 'cm'), 48);
    assert.equal(fromMm(254, 'in'), 10);
    // Rounded up, so the mosaic fits in the size shown
    assert.equal(fromMm(503.1, 'cm'), 50.4);
    assert.equal(fromMm(500, 'in'), 19.69);
    for (let tenths = 1; tenths < 3000; tenths++) {
        assert.equal(fromMm(toMm(tenths / 10, 'cm'), 'cm'), tenths / 10);
        assert.equal(fromMm(toMm(tenths / 100, 'in'), 'in'), tenths / 100);
    }
    assert.equal(formatSize(480, 320, 'cm'), '48 × 32 cm');
    assert.equal(formatSize(254, 127, 'in'), '10 × 5 in');
});

test('uses all caps by default and still knows the physical size', () => {
    for (const layout of ['square', 'hex']) {
        const plan = planMosaic(settings(), source({ layout }));
        assert.deepEqual(plan.dimensions, calculateGridDimensions(500, 1500, 1000, layout));
        assert.equal(plan.spareCaps, 500 - plan.dimensions.totalCells);
        assert.equal(plan.shortfall, null);
    }
    const plan = planMosaic(settings(), source({ totalCaps: 600 }));
    assert.equal(formatSize(plan.widthMm, plan.heightMm, plan.unit), '96 × 64 cm');
});

test('a width or height in cm or inches gives the matching grid', () => {
    const cm = planMosaic(settings({ mode: 'length', maxWidthMm: toMm(48, 'cm') }), source());
    assert.deepEqual(cm.dimensions, { width: 15, height: 10, totalCells: 150, layout: 'square' });
    assert.equal(cm.spareCaps, 350);
    const byHeight = planMosaic(settings({ mode: 'length', maxHeightMm: 320 }), source());
    assert.deepEqual(byHeight.dimensions, cm.dimensions);
    const inches = planMosaic(settings({ mode: 'length', unit: 'in', maxWidthMm: toMm(15, 'in'), capDiameterMm: 25.4 }), source());
    assert.deepEqual(inches.dimensions, cm.dimensions);
    assert.equal(formatSize(inches.widthMm, inches.heightMm, inches.unit), '15 × 10 in');
    // The hex row offset counts towards the width
    const hex = planMosaic(settings({ mode: 'length', maxWidthMm: 480 }), source({ layout: 'hex' }));
    assert.equal(hex.dimensions.width, 14);
    assert.equal(hex.widthMm, 14.5 * 32);
});

test('never exceeds the size or the library, fills it and keeps the proportions', () => {
    for (const layout of ['square', 'hex']) {
        for (const [imageWidth, imageHeight] of [[1000, 1000], [1600, 900], [600, 1000]]) {
            for (const totalCaps of [150, 700, 5000]) {
                for (const limit of [400, 777, 1500, 4000]) {
                    for (const size of [{ maxWidthMm: limit }, { maxHeightMm: limit }, { maxWidthMm: limit, maxHeightMm: limit }]) {
                        const label = JSON.stringify({ layout, imageWidth, imageHeight, totalCaps, ...size });
                        const plan = planMosaic(settings({ mode: 'length', ...size }), source({ layout, imageWidth, imageHeight, totalCaps }));
                        const { width, height, totalCells } = plan.dimensions;
                        assert.equal(totalCells, width * height);
                        assert.ok(totalCells <= totalCaps && plan.spareCaps === totalCaps - totalCells, label);
                        assert.ok(plan.widthMm <= (size.maxWidthMm ?? Infinity) + 1e-6, label);
                        assert.ok(plan.heightMm <= (size.maxHeightMm ?? Infinity) + 1e-6, label);
                        const aspect = plan.widthMm / plan.heightMm / (imageWidth / imageHeight);
                        assert.ok(aspect > 0.87 && aspect < 1.15, `${label}: proportions off by ${aspect}`);
                        if (plan.shortfall) {
                            assert.ok(plan.shortfall.needed > totalCaps, label);
                            assert.ok(totalCells >= totalCaps * 0.7, `${label} uses only ${totalCells}`);
                        } else {
                            const fill = Math.max(plan.widthMm / (size.maxWidthMm ?? Infinity), plan.heightMm / (size.maxHeightMm ?? Infinity));
                            assert.ok(fill > 0.85, `${label} fills only ${fill}`);
                        }
                    }
                }
            }
        }
    }
});

test('a number of caps limits the grid', () => {
    const plan = planMosaic(settings({ mode: 'caps', maxCaps: 150.9 }), source());
    assert.equal(plan.dimensions.totalCells, 150);
    assert.equal(plan.spareCaps, 350);
    assert.equal(plan.shortfall, null);
    assert.equal(planMosaic(settings({ mode: 'caps', maxCaps: 1 }), source()).dimensions.totalCells, 1);
});

test('says so when the library is too small, and builds the largest that fits', () => {
    const all = planMosaic(settings(), source());
    const caps = planMosaic(settings({ mode: 'caps', maxCaps: 800 }), source());
    assert.deepEqual(caps.dimensions, all.dimensions);
    assert.match(describeShortfall(caps), /asked for 800 caps.*has 500/);
    const length = planMosaic(settings({ mode: 'length', maxWidthMm: 960 }), source());
    assert.deepEqual(length.dimensions, all.dimensions);
    assert.match(describeShortfall(length), /needs 600 caps.*has 500/);
    assert.equal(describeShortfall(all), '');
});

test('huge input is handled quickly', () => {
    for (const huge of [1e9, 1e300, Infinity]) {
        for (const layout of ['square', 'hex']) {
            const all = planMosaic(settings(), source({ layout }));
            const length = planMosaic(settings({ mode: 'length', maxWidthMm: huge }), source({ layout }));
            const caps = planMosaic(settings({ mode: 'caps', maxCaps: huge }), source({ layout }));
            assert.deepEqual(length.dimensions, all.dimensions);
            assert.deepEqual(caps.dimensions, all.dimensions);
            assert.match(describeShortfall(length), /more than 1,000,000 caps/);
        }
    }
});

test('empty limits use all caps, unusable input gives an error', () => {
    const all = planMosaic(settings(), source()).dimensions;
    assert.deepEqual(planMosaic(settings({ mode: 'length' }), source()).dimensions, all);
    assert.deepEqual(planMosaic(settings({ mode: 'caps' }), source()).dimensions, all);
    for (const bad of [0, -5, NaN]) {
        assert.match(planMosaic(settings({ mode: 'caps', maxCaps: bad }), source()).error, /number of caps/);
        assert.match(planMosaic(settings({ mode: 'length', maxWidthMm: bad }), source()).error, /above 0/);
        assert.match(planMosaic(settings({ mode: 'length', maxWidthMm: 500, maxHeightMm: bad }), source()).error, /above 0/);
        assert.match(planMosaic(settings({ capDiameterMm: bad }), source()).error, /cap diameter/);
    }
    assert.match(planMosaic(settings({ capDiameterMm: null }), source()).error, /cap diameter/);
    assert.match(planMosaic(settings({ mode: 'length', maxWidthMm: 31 }), source()).error, /too small.*3\.2 × 3\.2 cm/);
    assert.match(planMosaic(settings({ mode: 'length', maxWidthMm: 40 }), source({ layout: 'hex' })).error, /4\.8 × 3\.2 cm/);
    assert.equal(planMosaic(settings({ mode: 'length', maxWidthMm: 32 }), source()).dimensions.width, 1);
});

test('no plan without an image or caps', () => {
    assert.equal(planMosaic(settings(), source({ totalCaps: 0 })), null);
    assert.equal(planMosaic(settings(), source({ imageWidth: 0, imageHeight: 0 })), null);
});

test('switching units keeps the size, switching between caps and lengths carries it over', () => {
    const cm = settings({ mode: 'length', maxWidthMm: 500 });
    const plan = planMosaic(cm, source());
    const inches = switchSizeMode(cm, 'in', plan);
    assert.deepEqual(inches, { ...cm, unit: 'in' });
    assert.deepEqual(switchSizeMode(inches, 'cm', plan), cm);

    const caps = switchSizeMode(cm, 'caps', plan);
    assert.equal(caps.mode, 'caps');
    assert.equal(caps.maxCaps, plan.dimensions.totalCells);
    assert.deepEqual(planMosaic(caps, source()).dimensions, plan.dimensions);

    const back = switchSizeMode({ ...caps, maxWidthMm: null }, 'cm', planMosaic(caps, source()));
    assert.equal(back.maxWidthMm, plan.widthMm);

    // A size beyond the library becomes "all caps", not an older limit
    const tooBig = { ...cm, maxWidthMm: 5000, maxCaps: 20 };
    assert.equal(switchSizeMode(tooBig, 'caps', planMosaic(tooBig, source())).maxCaps, null);

    // Nothing to carry over, or nothing usable
    assert.equal(switchSizeMode(settings({ mode: 'caps' }), 'cm', plan).maxWidthMm, null);
    assert.equal(switchSizeMode(cm, 'caps', null).maxCaps, null);
    assert.equal(switchSizeMode(cm, 'caps', { error: 'x' }).maxCaps, null);
    assert.equal(switchSizeMode(cm, 'all', plan).maxWidthMm, 500);
});

test('saved settings survive a round trip and broken ones fall back to the defaults', () => {
    const saved = settings({ mode: 'length', unit: 'in', maxWidthMm: 508, capDiameterMm: 29 });
    assert.deepEqual(parseSizeSettings(JSON.stringify(saved)), saved);
    const defaults = { mode: 'all', unit: 'cm', maxCaps: null, maxWidthMm: null, maxHeightMm: null, capDiameterMm: 32 };
    const broken = '{"mode":"x","unit":"toString","maxCaps":"9","maxWidthMm":-1,"capDiameterMm":null}';
    for (const json of [null, '', '{oops', 'null', '3', broken]) {
        assert.deepEqual(parseSizeSettings(json), defaults);
    }
});
