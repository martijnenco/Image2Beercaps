import test from 'node:test';
import assert from 'node:assert/strict';
import {
    capIds, changeSinceMerge, isMarkedNotSame, isMerged, markNotSame, mergeCaps, originalsOf, picturesOf, separateCap,
    splitCap, suggestMain, undoMerge, unmarkNotSame, withoutKnown
} from '../js/capMerging.js';
import { groupDuplicates } from '../js/libraryDuplicates.js';
import { matchLibrary } from '../js/capGrouping.js';
import { describeCap, summarizeCap, SAME, UNSURE, DIFFERENT } from '../js/capMatcher.js';
import { exportLibrary, planImport, readLibraryFile } from '../js/libraryTransfer.js';
import { capsToMigrate } from '../js/storageBackends.js';

// The smallest file with a PNG header; the last bytes make each picture different
const picture = (n) => {
    const bytes = Buffer.alloc(40);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 8, 0, 0, 0, 8, 8, 2]);
    bytes.writeUInt32BE(n, 36);
    return `data:image/png;base64,${bytes.toString('base64')}`;
};
const cap = (id, quantity = 1, extra = {}) => ({
    id, name: `Cap ${id}`, imageData: picture(id.charCodeAt(0)), color: { r: id.charCodeAt(0), g: 0, b: 0 }, quantity, ...extra
});
const total = (caps) => caps.reduce((sum, { quantity }) => sum + quantity, 0);
const find = (caps, id) => caps.find(other => other.id === id);
const withQuantity = (caps, id, quantity) => caps.map(other => other.id === id ? { ...other, quantity } : other);
const amounts = (caps) => Object.fromEntries(caps.map(({ id, quantity }) => [id, quantity]));
const unmarked = (caps) => caps.map(({ notSame, ...other }) => other);

const LIBRARY = [cap('a', 5, { angle: 12 }), cap('b', 7), cap('x', 2), cap('c', 1)];

test('merging adds up the quantities and separating gives the originals back', () => {
    const merged = mergeCaps(LIBRARY, ['a', 'b', 'c'], { mainId: 'b', name: ' Brew ' });
    assert.deepEqual(merged.map(({ id }) => id), ['b', 'x']);
    const entry = merged[0];
    assert.equal(entry.name, 'Brew');
    assert.equal(entry.quantity, 13);
    assert.equal(entry.imageData, LIBRARY[1].imageData);
    assert.deepEqual(entry.color, LIBRARY[1].color);
    assert.ok(isMerged(entry));
    assert.equal(changeSinceMerge(entry), 0);
    assert.equal(JSON.stringify(merged).split(LIBRARY[1].imageData).length, 2, 'no picture is stored twice');
    assert.deepEqual(new Set(picturesOf(entry)), new Set(['a', 'b', 'c'].map(id => find(LIBRARY, id).imageData)));

    const reloaded = JSON.parse(JSON.stringify(merged));
    const separated = separateCap(reloaded, 'b');
    assert.deepEqual(unmarked(separated), [LIBRARY[1], LIBRARY[0], LIBRARY[3], LIBRARY[2]]);
});

test('merging needs two caps that exist', () => {
    assert.equal(mergeCaps(LIBRARY, ['a']), null);
    assert.equal(mergeCaps(LIBRARY, ['a', 'a']), null);
    assert.equal(mergeCaps(LIBRARY, ['a', 'gone']), null);
    assert.equal(mergeCaps(LIBRARY, ['a', 'b'], { mainId: 'x' }), null);
    assert.equal(mergeCaps([...LIBRARY, cap('d', 1, { color: null })], ['a', 'd']), null, 'a damaged cap is not lost');
});

test('merged entries can be merged again and still give every original back', () => {
    const once = mergeCaps(LIBRARY, ['a', 'b'], { mainId: 'a', name: 'AB' });
    const twice = mergeCaps(once, ['c', 'a'], { mainId: 'c' });
    assert.equal(find(twice, 'c').quantity, 13);
    assert.deepEqual(originalsOf(find(twice, 'c')).map(({ id }) => id), ['c', 'a', 'b']);
    assert.ok(originalsOf(find(twice, 'c')).every(original => !original.merged));
    const separated = unmarked(separateCap(twice, 'c'));
    LIBRARY.forEach(original => assert.deepEqual(find(separated, original.id), original));
});

test('caps added after merging go to the main one, removed ones come off it first', () => {
    const merged = mergeCaps(LIBRARY, ['a', 'b', 'c'], { mainId: 'a' });
    const after = (quantity) => amounts(separateCap(withQuantity(merged, 'a', quantity), 'a'));
    assert.deepEqual(after(20), { a: 12, b: 7, c: 1, x: 2 });
    assert.deepEqual(after(10), { a: 2, b: 7, c: 1, x: 2 });
    assert.deepEqual(after(4), { a: 0, b: 3, c: 1, x: 2 });
    assert.deepEqual(after(0), { a: 0, b: 0, c: 0, x: 2 });
    // Only the last quantity counts, not how it came about
    assert.deepEqual(amounts(separateCap(withQuantity(withQuantity(merged, 'a', 0), 'a', 13), 'a')), { a: 5, b: 7, c: 1, x: 2 });
    assert.equal(changeSinceMerge({ ...merged[0], quantity: 10 }), -3);
});

test('quantities chosen when separating always add up to the entry', () => {
    const merged = withQuantity(mergeCaps(LIBRARY, ['a', 'b', 'c'], { mainId: 'a' }), 'a', 20);
    assert.deepEqual(amounts(separateCap(merged, 'a', { quantities: { b: 9, c: 11 } })), { a: 0, b: 9, c: 11, x: 2 });
    assert.deepEqual(amounts(separateCap(merged, 'a', { quantities: { a: 999, b: 1 } })), { a: 18, b: 1, c: 1, x: 2 });
    for (const quantities of [{ b: 20, c: 1 }, { b: -1 }, { b: 1.5 }, { b: NaN }]) {
        assert.equal(separateCap(merged, 'a', { quantities }), null);
    }
});

test('single originals can be taken out while the others stay merged', () => {
    const merged = mergeCaps(LIBRARY, ['a', 'b', 'c'], { mainId: 'a', name: 'Mine' });
    const withoutB = separateCap(merged, 'a', { take: ['b'] });
    assert.deepEqual(amounts(withoutB), { a: 6, b: 7, x: 2 });
    assert.equal(withoutB[0].name, 'Mine');
    assert.deepEqual(capIds(withoutB[0]), ['a', 'c']);

    const withoutMain = separateCap(merged, 'a', { take: ['a'] });
    assert.deepEqual(amounts(withoutMain), { b: 8, a: 5, x: 2 });
    assert.equal(withoutMain[0].name, 'Mine');
    assert.equal(withoutMain[0].imageData, LIBRARY[1].imageData, 'the entry gets the picture of an original it still has');
    assert.deepEqual(unmarked(separateCap(withoutMain, 'b')).find(({ id }) => id === 'c'), LIBRARY[3]);

    assert.equal(find(separateCap(merged, 'a', { take: ['a', 'b'] }), 'c').merged, undefined, 'one cap alone is not merged');
    assert.equal(separateCap(merged, 'a', { take: [] }), null);
    assert.equal(separateCap(LIBRARY, 'a'), null);
});

test('separated caps never get an id that is in use', () => {
    const merged = [...mergeCaps(LIBRARY, ['a', 'b'], { mainId: 'a' }), cap('b', 3)];
    const separated = separateCap(merged, 'a');
    assert.equal(new Set(separated.map(({ id }) => id)).size, separated.length);
    assert.equal(total(separated), total(merged));
});

test('undo puts everything back exactly, except for changes made since', () => {
    const before = mergeCaps(LIBRARY, ['b', 'x'], { mainId: 'x' }); // Undo must keep an earlier merge
    const merged = mergeCaps(before, ['a', 'x', 'c'], { mainId: 'x' });
    assert.equal(merged.length, 1);
    assert.deepEqual(undoMerge(merged, 'x', before), before);

    const more = [...withQuantity(merged, 'x', total(merged) + 4), cap('n', 9)];
    const undone = undoMerge(more, 'x', before);
    assert.deepEqual(amounts(undone), { a: 5, x: 13, c: 1, n: 9 });
    assert.equal(total(undone), total(more));

    assert.equal(undoMerge(mergeCaps(more, ['x', 'n'], { mainId: 'x' }), 'x', before), null, 'merged further');
    assert.equal(undoMerge(before, 'gone', before), null);
});

test('caps can be split off an entry that was never merged', () => {
    const split = splitCap(LIBRARY, 'b', 3, { id: 'n', name: 'New', imageData: picture(1), color: { r: 1, g: 2, b: 3 } });
    assert.deepEqual(split.map(({ id }) => id), ['a', 'b', 'n', 'x', 'c']);
    assert.deepEqual(amounts(split), { a: 5, b: 4, n: 3, x: 2, c: 1 });
    assert.equal(split[2].imageData, picture(1));
    assert.ok(isMarkedNotSame(split[1], split[2]), 'they are not offered as duplicates');
    assert.equal(find(splitCap(LIBRARY, 'b', 3, { id: 'n', name: 'New' }), 'n').imageData, LIBRARY[1].imageData);
    for (const quantity of [0, 7, -1, 1.5, NaN]) assert.equal(splitCap(LIBRARY, 'b', quantity, { id: 'n', name: 'New' }), null);
    assert.equal(splitCap(LIBRARY, 'b', 3, { id: 'a', name: 'New' }), null);
});

test('no cap appears or vanishes in any order of merging, separating, splitting and counting', () => {
    let seed = 7;
    const random = (n) => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return (seed >> 8) % n;
    };
    const start = 'abcdefghij'.split('').map((id, i) => cap(id, i * 3));
    let caps = start;
    let added = 0;
    const steps = { merge: 0, separate: 0, split: 0, count: 0 };
    for (let i = 0; i < 3000; i++) {
        const before = total(caps);
        const pick = () => caps[random(caps.length)].id;
        const action = ['merge', 'separate', 'split', 'count'][random(4)];
        let next = null;
        if (action === 'merge') next = mergeCaps(caps, [pick(), pick(), pick()]);
        if (action === 'separate') {
            const id = pick();
            const originals = originalsOf(find(caps, id));
            next = separateCap(caps, id, {
                take: random(2) ? undefined : originals.filter(() => random(2)).map(original => original.id),
                quantities: random(2) ? {} : { [originals.at(-1).id]: random(9) }
            });
        }
        if (action === 'split' && caps.length < 20) next = splitCap(caps, pick(), random(6), { id: `n${i}`, name: 'Split' });
        if (action === 'count') {
            next = withQuantity(caps, pick(), random(30));
            added += total(next) - before;
        }
        if (!next) continue;
        steps[action]++;
        caps = JSON.parse(JSON.stringify(next));
        assert.equal(total(caps), total(start) + added, `step ${i}: ${action}`);
        const ids = caps.flatMap(capIds);
        assert.equal(new Set(ids).size, ids.length, `step ${i}: ${action} used an id twice`);
        caps.forEach(entry => assert.equal(total(originalsOf(entry)), entry.quantity));
    }
    Object.entries(steps).forEach(([action, count]) => assert.ok(count > 50, `${action} was tested only ${count} times`));
    for (let entry; (entry = caps.find(isMerged));) caps = separateCap(caps, entry.id);
    start.forEach(({ id, name, imageData }) => {
        assert.equal(find(caps, id).name, name);
        assert.equal(find(caps, id).imageData, imageData);
    });
});

test('damaged merge data never changes the number of caps or breaks an entry', () => {
    const entry = mergeCaps(LIBRARY, ['a', 'b', 'c'], { mainId: 'a' })[0];
    const [a, b, c] = entry.merged;
    const damaged = [
        null, 'x', {}, [], [a], [null, 5, 'x'], [a, a], [a, { ...b, color: { r: 1 } }], [a, { ...b, name: 5 }], [a, [b]],
        [b, c], [a, { ...b, quantity: 'many' }], [a, { ...b, quantity: -5 }, c], [a, b, { ...c, id: '' }]
    ];
    for (const merged of damaged) {
        const caps = [{ ...entry, merged }, cap('x', 2)];
        assert.equal(total(originalsOf(caps[0])), 13, JSON.stringify(merged)?.slice(0, 80));
        const separated = separateCap(caps, 'a');
        assert.equal(separated !== null, isMerged(caps[0]));
        assert.equal(total(separated ?? caps), 15);
        assert.equal(total(mergeCaps(caps, ['a', 'x'])), 15);
        assert.ok(picturesOf(caps[0]).includes(entry.imageData));
    }
});

test('an export keeps merged caps, their pictures and what is not the same', async () => {
    let caps = withQuantity(mergeCaps(LIBRARY, ['a', 'b'], { mainId: 'b', name: 'AB' }), 'b', 20);
    caps = markNotSame(caps, ['b', 'x']);
    const imported = await readLibraryFile(exportLibrary(caps));
    assert.deepEqual(imported, caps);
    assert.deepEqual(amounts(separateCap(imported, 'b')), { b: 15, a: 5, x: 2, c: 1 });
});

test('an import drops damaged originals but not the cap', async () => {
    const [entry] = mergeCaps(LIBRARY, ['a', 'b', 'c'], { mainId: 'a' });
    const [a, b, c] = entry.merged;
    const read = async (merged, extra) =>
        (await readLibraryFile(new TextEncoder().encode(JSON.stringify([{ ...entry, merged, ...extra }]))))[0];

    const noPicture = await read([a, { ...b, imageData: 'data:text/html;base64,PHNjcmlwdD4=' }, { ...c, imageData: 'javascript:x' }]);
    assert.equal(JSON.stringify(noPicture).match(/html|javascript/), null);
    assert.deepEqual(originalsOf(noPicture).map(({ id, quantity, imageData }) => [id, quantity, imageData]),
        [['a', 5, entry.imageData], ['b', 7, entry.imageData], ['c', 1, entry.imageData]]);

    const lessData = await read([a, b, { ...c, color: { r: 999, g: 0, b: 0 } }]);
    assert.deepEqual(capIds(lessData), ['a', 'b']);
    assert.equal(total(originalsOf(lessData)), 13);

    const nothing = await read('nonsense', { notSame: { x: 1 } });
    assert.equal(nothing.quantity, 13);
    assert.ok(!('merged' in nothing) && !('notSame' in nothing));
});

test('importing a file from before or after a merge adds no cap twice', () => {
    const merged = mergeCaps(LIBRARY, ['a', 'b', 'c'], { mainId: 'a' });
    assert.deepEqual(planImport(merged, LIBRARY, 'merge').caps, merged);
    assert.deepEqual(planImport(LIBRARY, merged, 'merge').caps, LIBRARY);
    assert.equal(planImport(merged, LIBRARY, 'merge').kept.length, 2);

    // Only what is missing
    const partly = planImport([cap('a', 50)], merged, 'merge');
    assert.deepEqual(amounts(partly.caps), { a: 50, b: 8, x: 2 });
    assert.deepEqual(capIds(partly.caps[1]), ['b', 'c']);
    assert.deepEqual(unmarked([withoutKnown(merged[0], new Set(['a', 'b']))]), [LIBRARY[3]]);

    // The same for a library that an old version of the app left in localStorage
    assert.deepEqual(capsToMigrate(merged, JSON.stringify([...LIBRARY, cap('n')]), undefined).map(({ id }) => id), ['n']);
});

test('"not the same" is remembered through merging and separating, and can be forgotten', () => {
    const caps = markNotSame(LIBRARY, ['a', 'x']);
    const marked = (list, one, other) => isMarkedNotSame(find(list, one), find(list, other));
    assert.ok(marked(caps, 'a', 'x') && marked(caps, 'x', 'a'));
    assert.ok(!marked(caps, 'a', 'b'));

    const merged = mergeCaps(caps, ['a', 'b'], { mainId: 'b' });
    assert.ok(marked(merged, 'b', 'x'));
    const separated = separateCap(merged, 'b');
    assert.ok(marked(separated, 'a', 'x') && !marked(separated, 'b', 'x'));
    assert.ok(marked(separated, 'a', 'b'), 'separated caps are not offered again');

    const both = markNotSame(mergeCaps(LIBRARY, ['a', 'b'], { mainId: 'b' }), ['b', 'x']);
    assert.ok(marked(separateCap(both, 'b'), 'a', 'x'));
    assert.deepEqual(unmarkNotSame(both, ['b', 'x']), mergeCaps(LIBRARY, ['a', 'b'], { mainId: 'b' }));
    assert.ok(!marked(unmarkNotSame(merged, ['b', 'x']), 'b', 'x'));
});

test('the suggested name is one that somebody typed', () => {
    const scanned = cap('s', 90, { name: 'Scanned Cap 3' });
    assert.equal(suggestMain([scanned, cap('a', 2), cap('b', 4)]).id, 'b');
    assert.equal(suggestMain([scanned, cap('t', 1, { name: 'Scanned Cap 1' })]).id, 's');
});

test('duplicates are grouped, without what was ruled out and each cap only once', () => {
    const caps = 'abcdef'.split('').map(id => cap(id));
    const results = (...pairs) => new Map(pairs.map(([ids, result, score]) => [ids, { ids: ids.split(''), result, score }]));
    const all = results(['ab', SAME, 0.9], ['bc', SAME, 0.8], ['cd', UNSURE, 0.4], ['de', UNSURE, 0.3], ['ef', DIFFERENT, 0.1]);
    const groups = (list, pairs = all) => groupDuplicates(list, pairs).map(({ ids, sure }) => ids.join('') + (sure ? '' : '?'));

    assert.deepEqual(groups(caps), ['abc', 'de?']);
    assert.deepEqual(groups(caps, results(['ab', SAME, 0.9], ['bc', SAME, 0.8], ['ac', DIFFERENT, 0.1])), ['ab']);
    assert.deepEqual(groups(markNotSame(caps, ['a', 'c'])), ['ab', 'cd?']);
    assert.deepEqual(groups(markNotSame(caps, ['d', 'e'])), ['abc']);
    // Results stay valid for merged entries, also under their new id
    const merged = mergeCaps(caps, ['a', 'b'], { mainId: 'a' });
    assert.deepEqual(groups(merged), ['ac', 'de?']);
    assert.deepEqual(groups(caps.filter(({ id }) => id !== 'b')), ['cd?']);
});

test('a scanned cap that looks like any original counts as the merged entry', async () => {
    const image = (paint) => {
        const data = new Uint8ClampedArray(128 * 128 * 4).fill(255);
        for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) data.set(paint((x - 64) / 64, (y - 64) / 64), (y * 128 + x) * 4);
        return describeCap({ data, width: 128, height: 128 });
    };
    const bar = image((u, v) => Math.abs(u) < 0.12 && Math.abs(v) < 0.6 ? [240, 240, 230] : [170, 40, 45]);
    const dot = image((u, v) => Math.hypot(u - 0.3, v) < 0.25 ? [240, 220, 40] : [30, 60, 160]);
    const library = [
        { id: 'merged', summary: summarizeCap(bar) }, { id: 'merged', summary: summarizeCap(dot) },
        { id: 'plain', summary: summarizeCap(image(() => [90, 90, 90])) }
    ];
    const matches = await matchLibrary([[bar], [dot]], library);
    assert.deepEqual(matches.map(({ id, result }) => [id, result]), [['merged', SAME], ['merged', SAME]]);
});
