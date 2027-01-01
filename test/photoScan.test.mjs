import test from 'node:test';
import assert from 'node:assert/strict';
import { describeCap, summarizeCap } from '../js/capMatcher.js';
import { createPhotoScan } from '../js/photoScan.js';
import { destinationOf } from '../js/scanMatching.js';

const SHADES = { A: [200, 30, 40], B: [30, 60, 180], C: [230, 200, 40], D: [20, 120, 50] };
const summaries = Object.fromEntries(Object.entries(SHADES).map(([design, [r, g, b]]) => {
    const data = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
    return [design, summarizeCap(describeCap({ data, width: 32, height: 32 }))];
}));
const designOf = ({ color }) => Object.keys(SHADES)
    .find(design => SHADES[design].every((value, i) => Math.abs(value - color[i]) < 5));

/** A file is {name, designs, picture}; designs null means it cannot be opened */
const file = (name, designs, picture = name) => ({ name, designs, picture });

function start({ known = [], match = {} } = {}) {
    const log = { open: 0, mostOpen: 0, found: [], grouped: [], radii: [], errors: [] };
    const scan = createPhotoScan({
        async openPhoto({ name, designs, picture }) {
            if (designs === null) throw new Error('Not an image');
            log.mostOpen = Math.max(log.mostOpen, ++log.open);
            return {
                width: 600, height: 400, picture: { aspect: 1.5, grey: btoa(picture.slice(-1).repeat(20)) },
                makeCopies: async () => ({ preview: 'preview', thumb: 'thumb' }),
                async findCaps(radius) {
                    log.found.push(name);
                    log.radii.push(radius);
                    await new Promise(resolve => setTimeout(resolve, 1));
                    return [...designs].map((design, i) => ({
                        design, summary: summaries[design], quality: 1 - i / 100, color: { r: 0, g: 0, b: 0 },
                        circle: { x: 90 * i, y: name.length, radius: 40 }
                    }));
                },
                close: () => { log.open--; }
            };
        },
        async groupCaps(caps, { photos }) {
            log.grouped.push({ caps: caps.length, photos: new Set(photos).size });
            return Object.keys(SHADES).map(design => caps.flatMap((cap, i) => designOf(cap) === design ? [i] : []))
                .filter(cluster => cluster.length);
        },
        suggestMerges: async (caps) => caps.length > 1 ? [{ a: 0, b: 1, score: 0.4 }] : [],
        findInLibrary: async (clusters) => new Map(clusters.filter(({ descriptions }) => match[designOf(descriptions[0])])
            .map(({ id, descriptions }) => [id, match[designOf(descriptions[0])]])),
        findKnown: ({ picture }) => known.includes(atob(picture.grey)[0]) ? { date: 5 } : null,
        onChange() {}
    });
    const shape = () => scan.session.groups().map(group => group.caps.map(cap => cap.design).join('')).sort().join('|');
    const settle = async () => {
        do await new Promise(resolve => setTimeout(resolve, 2)); while (scan.activity());
    };
    return { scan, session: scan.session, log, shape, settle };
}

test('reads photos one at a time, then sorts all their caps together', async () => {
    const { scan, log, shape, settle, session } = start();
    scan.addFiles([file('a', 'AAB'), file('z', 'ABC')]);
    assert.deepEqual([scan.activity().type, scan.activity().step, scan.activity().steps], ['reading', 1, 2]);
    await settle();
    assert.equal(shape(), 'AAA|BB|C');
    assert.equal(log.mostOpen, 1);
    assert.equal(log.open, 0, 'every photo is closed');
    assert.deepEqual(log.grouped, [{ caps: 6, photos: 2 }]);
    assert.equal(session.suggestions().length, 1);
});

test('more photos go into the groups the user made', async () => {
    const { scan, shape, settle, session } = start();
    scan.addFiles([file('a', 'AAB')]);
    await settle();
    session.merge(session.groups().map(({ id }) => id));
    scan.update();
    scan.addFiles([file('z', 'AC')]);
    await settle();
    assert.equal(shape().split('|').map(group => [...group].sort().join('')).join('|'), 'AAAB|C');
});

test('an unreadable file does not stop the others', async () => {
    const { scan, shape, settle, session } = start();
    scan.addFiles([file('raw', null), file('2', 'AB')]);
    const { warn } = console;
    console.warn = () => {};
    await settle();
    console.warn = warn;
    assert.equal(shape(), 'A|B');
    assert.deepEqual(session.photos().map(photo => photo.status), ['failed', 'done']);
});

test('a copy is skipped without looking for caps, until it is needed', async () => {
    const { scan, log, shape, settle, session } = start();
    scan.addFiles([file('1', 'AAB', 'x'), file('copy', 'AAB', 'x')]);
    await settle();
    assert.equal(shape(), 'AA|B');
    assert.deepEqual(log.found, ['1']);
    session.removePhoto(session.photos()[0].id);
    scan.update();
    await settle();
    assert.deepEqual(log.found, ['1', 'copy']);
    assert.equal(shape(), 'AA|B');
    session.undo();
    session.countPhoto(session.photos()[1].id, true);
    scan.update();
    await settle();
    assert.equal(shape(), 'AAAA|BB', 'the copy was sorted while the original was gone, and is compared with it now');
});

test('a photo from an earlier scan is skipped but can be counted', async () => {
    const { scan, shape, settle, session } = start({ known: ['x'] });
    scan.addFiles([file('1', 'AB', 'x')]);
    await settle();
    assert.equal(shape(), '');
    assert.equal(session.photos()[0].known.date, 5);
    session.countPhoto(session.photos()[0].id, true);
    scan.update();
    await settle();
    assert.equal(shape(), 'A|B');
});

test('removing a photo while it is read, and taking that back', async () => {
    const { scan, log, shape, settle, session } = start();
    scan.addFiles([file('1', 'AB')]);
    while (!log.found.length) await new Promise(resolve => setTimeout(resolve, 0));
    session.removePhoto(session.photos()[0].id);
    scan.update();
    await settle();
    assert.equal(shape(), '');
    assert.equal(log.open, 0);
    session.undo();
    scan.update();
    await settle();
    assert.equal(shape(), 'A|B');
});

test('stopping keeps what was read and drops the rest', async () => {
    const { scan, settle, session, log } = start();
    scan.addFiles([file('a', 'AB'), file('m', 'A'), file('z', 'A')]);
    while (!log.found.length) await new Promise(resolve => setTimeout(resolve, 0));
    scan.stopReading();
    await settle();
    assert.deepEqual(session.photos().map(photo => photo.name), ['a']);
    assert.equal(session.totals().caps, 2);
    assert.equal(session.undoLabel(), null);
});

test('the cap size is used when a photo is read again', async () => {
    const { scan, settle, session, log } = start();
    scan.addFiles([file('1', 'AB')]);
    await settle();
    scan.setCapSize(session.photos()[0].id, 33);
    await settle();
    assert.deepEqual(log.radii, [null, 33]);
    assert.equal(session.totals().caps, 2, 'not twice');
});

test('groups are compared with the library again only when they change', async () => {
    const { scan, settle, session } = start({ match: { A: { capId: 'lib', sure: true }, B: { capId: 'other', sure: false } } });
    const library = [{ id: 'lib' }, { id: 'other' }];
    scan.addFiles([file('1', 'ABC')]);
    await settle();
    const destination = (design) => {
        const group = session.groups().find(({ picture }) => picture.design === design);
        return destinationOf(group, scan.matchOf(group), library);
    };
    assert.deepEqual(destination('A'), { cap: library[0], isNew: false });
    assert.deepEqual(destination('B'), { cap: library[1], isNew: true }, 'not sure: new unless the user decides');
    assert.deepEqual(destination('C'), { cap: null, isNew: true });
    session.setTarget(session.groups().find(({ picture }) => picture.design === 'B').id, 'other');
    session.setTarget(session.groups().find(({ picture }) => picture.design === 'A').id, 'new');
    assert.equal(destination('B').isNew, false);
    assert.equal(destination('A').isNew, true);
});

test('nothing happens after closing', async () => {
    const { scan, session, log } = start();
    scan.addFiles([file('1', 'AB'), file('2', 'A')]);
    while (!log.found.length) await new Promise(resolve => setTimeout(resolve, 0));
    scan.close();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(log.found, ['1']);
    assert.equal(log.open, 0);
    assert.equal(session.groups().length, 0);
});
