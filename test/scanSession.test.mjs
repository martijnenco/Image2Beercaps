import test from 'node:test';
import assert from 'node:assert/strict';
import { createScanSession } from '../js/scanSession.js';

/** Caps of a photo in a row, named by design; quality falls from left to right */
const row = (designs, extra = {}) => [...designs].map((design, i) => ({
    design, circle: { x: 100 * i, y: 0, radius: 40 }, quality: 1 - i / 100, ...extra
}));

/** Session where equal letters are equal caps */
function scan(...photos) {
    const session = createScanSession();
    const ids = photos.map((designs, i) => add(session, designs, `photo ${i}`));
    sort(session);
    return { session, ids };
}

function add(session, designs, name = 'photo') {
    const id = session.addPhoto({ name });
    session.updatePhoto(id, { status: 'done' });
    session.setCaps(id, row(designs));
    return id;
}

/** What the app does with new caps: compare them with each other and with the best caps of every group */
function sort(session) {
    const clusters = new Map();
    for (const cap of [...session.bestCaps(3), ...session.unsortedCaps()]) {
        clusters.set(cap.design, [...clusters.get(cap.design) ?? [], cap.id]);
    }
    session.sortCaps([...clusters.values()]);
}

/** Groups as text, such as "AAB|C" */
const shape = (session) => session.groups().map(group => group.caps.map(cap => cap.design).sort().join('')).sort().join('|');
const find = (session, designs) => session.groups()
    .find(group => group.caps.map(cap => cap.design).sort().join('') === designs);
const capsOf = (session, design) => session.groups().flatMap(group => group.caps).filter(cap => cap.design === design);

test('caps are grouped across photos, with their photos and totals', () => {
    const { session, ids } = scan('AAB', 'ABC');
    assert.equal(shape(session), 'AAA|BB|C');
    assert.deepEqual(find(session, 'AAA').photoIds, ids);
    assert.deepEqual(find(session, 'C').photoIds, [ids[1]]);
    assert.deepEqual(session.totals(), { caps: 6, groups: 3, photos: 2, addedCaps: 6, addedGroups: 3 });
    assert.equal(session.groups()[0].count, 3);
    assert.equal(session.undoLabel(), null, 'adding photos is not a step to undo');
});

test('merged groups stay merged when photos are added, and get new caps of both designs', () => {
    const { session } = scan('AABC');
    const merged = session.merge([find(session, 'AA').id, find(session, 'B').id]);
    assert.equal(shape(session), 'AAB|C');
    add(session, 'ABD');
    sort(session);
    assert.equal(shape(session), 'AAABB|C|D');
    assert.equal(find(session, 'AAABB').id, merged);
});

test('separated caps stay separate, also from later ones', () => {
    const { session } = scan('AAA');
    const [first] = find(session, 'AAA').caps;
    const id = session.moveCaps([first.id]);
    assert.equal(shape(session), 'A|AA');
    assert.deepEqual(session.group(id).caps.map(cap => cap.id), [first.id]);
    session.sortCaps([capsOf(session, 'A').map(cap => cap.id)]); // The scanner still thinks they are the same
    assert.equal(shape(session), 'A|AA');
    add(session, 'A');
    sort(session);
    assert.equal(shape(session), 'A|AAA', 'the new one goes to the larger group');
});

test('a new cap that fits two separated groups goes to the more similar one', () => {
    const session = createScanSession({ distance: (a, b) => Math.abs(a.shade - b.shade) });
    const id = session.addPhoto({ name: 'x' });
    session.setCaps(id, row('AAA').map((cap, i) => ({ ...cap, shade: i === 2 ? 9 : 1 })));
    sort(session);
    const dark = session.moveCaps([capsOf(session, 'A').find(cap => cap.shade === 9).id]);
    const next = session.addPhoto({ name: 'y' });
    session.setCaps(next, row('AA').map((cap, i) => ({ ...cap, shade: [8, 2][i] })));
    sort(session);
    assert.deepEqual(session.group(dark).caps.map(cap => cap.shade).sort(), [8, 9]);
});

test('untouched groups join when a later comparison connects them, touched ones do not', () => {
    const connect = (session) => session.sortCaps([[...capsOf(session, 'A'), ...capsOf(session, 'B')].map(cap => cap.id)]);
    const { session } = scan('AAB');
    connect(session);
    assert.equal(shape(session), 'AAB');

    const other = scan('AAB').session;
    other.leaveOut([find(other, 'B').id]);
    connect(other);
    assert.equal(shape(other), 'AA|B');
});

test('one comparison that connects three groups respects the pair the user keeps apart', () => {
    const { session } = scan('ABC');
    session.keepApart(find(session, 'B').id, find(session, 'C').id);
    session.sortCaps([session.groups().flatMap(group => group.caps.map(cap => cap.id))]);
    assert.ok(!session.groups().some(group => ['B', 'C'].every(design => group.caps.some(cap => cap.design === design))));
});

test('moving caps into another group, and taking them back out', () => {
    const { session } = scan('AABB');
    const [cap] = find(session, 'AA').caps;
    session.moveCaps([cap.id], find(session, 'BB').id);
    assert.equal(shape(session), 'A|ABB');
    session.moveCaps([cap.id], find(session, 'A').id);
    assert.equal(shape(session), 'AA|BB');
    session.moveCaps(find(session, 'AA').caps.map(({ id }) => id), find(session, 'BB').id);
    assert.equal(shape(session), 'AABB', 'an empty group disappears');
});

test('merging takes back an earlier separation', () => {
    const { session } = scan('AAA');
    const alone = session.moveCaps([find(session, 'AAA').caps[0].id]);
    const rest = session.groups().find(group => group.id !== alone);
    session.merge([alone, rest.id]);
    session.setSuggestions([]);
    assert.equal(shape(session), 'AAA');
    add(session, 'A');
    sort(session);
    assert.equal(shape(session), 'AAAA');
});

test('removing a photo removes its caps from groups and totals, and keeps decisions', () => {
    const { session, ids } = scan('AAB', 'ABC');
    session.merge([find(session, 'AAA').id, find(session, 'BB').id]);
    session.removePhoto(ids[1]);
    assert.equal(shape(session), 'AAB');
    assert.equal(session.totals().caps, 3);
    assert.equal(session.photo(ids[1]), null);
    session.undo();
    assert.equal(shape(session), 'AAABB|C');
});

test('undo takes back the user\'s steps one by one, but not photos added later', () => {
    const { session } = scan('AABC');
    session.merge([find(session, 'AA').id, find(session, 'B').id]);
    session.removeCaps([capsOf(session, 'C')[0].id]);
    add(session, 'ABD');
    sort(session);
    assert.equal(shape(session), 'AAABB|D');
    assert.match(session.undoLabel(), /removing/);
    session.undo();
    assert.equal(shape(session), 'AAABB|C|D');
    assert.match(session.undoLabel(), /merging/);
    session.undo();
    assert.equal(shape(session), 'AAA|BB|C|D', 'the later photo is sorted as if there had been no merge');
    assert.equal(session.undoLabel(), null);
    session.undo();
    assert.equal(session.totals().caps, 7);
});

test('undo works for every kind of step', () => {
    const { session, ids } = scan('AAAB');
    const all = () => JSON.stringify([session.groups(), session.photos()]);
    const group = () => find(session, 'AAA');
    const steps = {
        merge: () => session.merge(session.groups().map(({ id }) => id)),
        split: () => session.moveCaps([group().caps[1].id]),
        move: () => session.moveCaps([group().caps[1].id], find(session, 'B').id),
        remove: () => session.removeCaps([group().caps[0].id]),
        picture: () => session.setPicture(group().id, group().caps[2].id),
        leaveOut: () => session.leaveOut([group().id]),
        target: () => session.setTarget(group().id, 'new'),
        removePhoto: () => session.removePhoto(ids[0]),
        count: () => session.countPhoto(ids[0], false),
        size: () => session.setCaps(ids[0], row('AB'))
    };
    for (const [name, step] of Object.entries(steps)) {
        const before = all();
        step();
        assert.notEqual(all(), before, name);
        session.undo();
        assert.equal(all(), before, name);
        assert.equal(session.undoLabel(), null, name);
    }
});

test('copies of a photo are not counted until the user wants it or the original is gone', () => {
    const { session, ids } = scan('AAB', 'AAB', 'AAB');
    session.updatePhoto(ids[1], { sameAs: [{ id: ids[0], kind: 'picture' }] });
    session.updatePhoto(ids[2], { sameAs: [{ id: ids[0], kind: 'picture' }, { id: ids[1], kind: 'picture' }] });
    const counted = () => session.photos().map(photo => photo.counted);
    assert.deepEqual(counted(), [true, false, false]);
    assert.equal(shape(session), 'AA|B');
    session.removePhoto(ids[0]);
    assert.deepEqual(counted(), [true, false], 'one copy takes over');
    session.countPhoto(ids[2], true);
    assert.equal(shape(session), 'AAAA|BB');
    session.countPhoto(ids[2], false);
    session.countPhoto(ids[1], false);
    assert.deepEqual(session.totals(), { caps: 0, groups: 0, photos: 0, addedCaps: 0, addedGroups: 0 });
});

test('photos from an earlier scan are not counted by default; unreadable ones never are', () => {
    const { session, ids } = scan('AB', 'AB');
    session.updatePhoto(ids[0], { known: { date: 1 } });
    session.updatePhoto(ids[1], { status: 'failed' });
    assert.equal(session.totals().caps, 0);
    session.countPhoto(ids[0], true);
    assert.equal(session.totals().caps, 2);
});

test('caps of an uncounted photo still know their group when it is counted later', () => {
    const { session, ids } = scan('AAB');
    session.countPhoto(ids[0], false);
    add(session, 'AC');
    sort(session);
    assert.equal(shape(session), 'A|C');
    session.countPhoto(ids[0], true);
    assert.equal(shape(session), 'AAA|B|C');
});

test('another cap size keeps the decisions about caps found again at the same place', () => {
    const { session, ids } = scan('AABC');
    session.merge([find(session, 'AA').id, find(session, 'B').id]);
    // The third cap is lost, a new one is found, sizes and places change a little
    const again = row('AABCD').filter(({ design }) => design !== 'C')
        .map(cap => ({ ...cap, circle: { x: cap.circle.x + 6, y: -4, radius: 43 } }));
    session.setCaps(ids[0], again);
    assert.deepEqual(session.unsortedCaps().map(cap => cap.design), ['D']);
    sort(session);
    assert.equal(shape(session), 'AAB|D');
    session.undo();
    assert.equal(shape(session), 'AAB|C');
});

test('circles of quite another size are other caps, even at the same place', () => {
    const { session, ids } = scan('AB');
    session.setCaps(ids[0], row('AB').map(cap => ({ ...cap, circle: { ...cap.circle, radius: 80 } })));
    assert.equal(session.unsortedCaps().length, 2);
});

test('late results for removed caps and photos are ignored', () => {
    const { session, ids } = scan('AB');
    const cap = capsOf(session, 'A')[0].id;
    session.removeCaps([cap]);
    session.sortCaps([[cap, capsOf(session, 'B')[0].id], [999]]);
    assert.equal(shape(session), 'B');
    session.removePhoto(ids[0]);
    session.setCaps(ids[0], row('A'));
    assert.equal(session.unsortedCaps().length, 0);
});

test('suggestions follow the groups: answered, merged and hidden pairs disappear', () => {
    const { session } = scan('AABC');
    const [a, b, c] = ['A', 'B', 'C'].map(design => capsOf(session, design)[0].id);
    const a2 = capsOf(session, 'A')[1].id;
    session.setSuggestions([{ a, b, score: 0.3 }, { a: b, b: a2, score: 0.4 }, { a: b, b: c, score: 0.45 }, { a, b: a2, score: 0.5 }]);
    assert.deepEqual(session.suggestions().map(pair => pair.score), [0.45, 0.4], 'once per pair of groups, likeliest first');
    session.keepApart(find(session, 'AA').id, find(session, 'B').id);
    assert.equal(session.suggestions().length, 1);
    session.merge([find(session, 'B').id, find(session, 'C').id]);
    assert.equal(session.suggestions().length, 0, 'still apart after B got larger');
    session.undo();
    session.undo();
    assert.equal(session.suggestions().length, 2);
    session.leaveOut([find(session, 'B').id]);
    assert.equal(session.suggestions().length, 0);
});

test('the picture is the clearest cap unless the user chose one that is still there', () => {
    const { session } = scan('AAA');
    const group = () => session.groups()[0];
    const [best, , last] = group().caps;
    assert.equal(group().picture.id, best.id);
    session.setPicture(group().id, last.id);
    assert.equal(group().picture.id, last.id);
    session.moveCaps([last.id]);
    assert.equal(find(session, 'AA').picture.id, best.id);
});

test('left out groups are not in the added total; merging with an added one adds all', () => {
    const { session } = scan('AAB');
    session.leaveOut([find(session, 'B').id]);
    const { caps, addedCaps, addedGroups } = session.totals();
    assert.deepEqual([caps, addedCaps, addedGroups], [3, 2, 1]);
    session.merge(session.groups().map(({ id }) => id));
    assert.equal(session.totals().addedCaps, 3);
});

test('where to add a group survives merging unless the choices contradict', () => {
    const { session } = scan('AABC');
    session.setTarget(find(session, 'B').id, 'lib1');
    session.merge([find(session, 'AA').id, find(session, 'B').id]);
    assert.equal(find(session, 'AAB').target, 'lib1');
    session.setTarget(find(session, 'C').id, 'new');
    session.merge([find(session, 'AAB').id, find(session, 'C').id]);
    assert.equal(find(session, 'AABC').target, null);
});

test('setBest chooses the picture of a group, but the user has the last word', () => {
    const session = createScanSession();
    const photo = session.addPhoto({ name: 'a' });
    session.setCaps(photo, row('AAA'));
    const ids = session.unsortedCaps().map(cap => cap.id);
    session.sortCaps([ids]);
    const picture = () => session.groups()[0].picture.id;
    assert.equal(picture(), ids[0]);
    session.setBest(ids[1]);
    session.setBest(ids[2]);
    assert.equal(picture(), ids[2]);
    assert.deepEqual(session.groups()[0].caps.map(cap => cap.id), [ids[2], ids[0], ids[1]]);
    session.setPicture(session.groups()[0].id, ids[1]);
    assert.equal(picture(), ids[1]);
});
