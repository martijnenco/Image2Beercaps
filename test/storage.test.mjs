import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChange, createLibraryStore } from '../js/libraryStore.js';
import { capsToMigrate, createLocalBackend, fingerprint, parseLibrary } from '../js/storageBackends.js';
import {
    addBeercap, deleteBeercap, getBeercaps, getTargetImage, initStorage, isStorageFullError, replaceBeercaps,
    saveBeercaps, saveTargetImage, updateBeercap, whenSaved
} from '../js/storage.js';
import { planImport } from '../js/libraryTransfer.js';
import { capImageSize, BEERCAP_MAX_SIZE } from '../js/colorUtils.js';

const cap = (id, extra = {}) => ({ id, name: `Cap ${id}`, color: { r: 1, g: 2, b: 3 }, imageData: 'data:,', quantity: 5, ...extra });
const ids = (caps) => caps.map(c => c.id).join();
const quotaError = () => new DOMException('full', 'QuotaExceededError');

/** Backend in memory whose writes finish only when the test says so */
function fakeBackend(caps = []) {
    const fake = {
        caps,
        started: [],
        load: async () => ({ caps: fake.caps, targetImage: null }),
        // Like IndexedDB: reads see all writes that were started before them
        loadCaps: async () => {
            await Promise.allSettled(fake.writes);
            return fake.caps;
        },
        writes: [],
        write(change) {
            const writing = fake.startWrite(change);
            fake.writes.push(writing);
            return writing;
        },
        startWrite: (change) => new Promise((resolve, reject) => {
            fake.started.push({
                change,
                succeed() { fake.caps = applyChange(fake.caps, change); resolve(); },
                fail: reject
            });
        }),
        subscribe(callback) { fake.changeFromOtherTab = (change) => { fake.caps = applyChange(fake.caps, change); callback(); }; }
    };
    return fake;
}

async function open(fake) {
    const log = { changes: 0, errors: [] };
    const store = await createLibraryStore(fake, {
        onChange: () => { log.changes++; },
        onError: (failures) => log.errors.push(failures)
    });
    return { store, log };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test('changes show at once and start saving at once, in order', async () => {
    const fake = fakeBackend([cap('a')]);
    const { store } = await open(fake);
    store.change({ type: 'add', cap: cap('b') });
    store.change({ type: 'update', id: 'b', updates: { quantity: 9 } });
    store.change({ type: 'delete', id: 'a' });
    assert.deepEqual(store.getCaps(), [cap('b', { quantity: 9 })]);
    assert.deepEqual(fake.started.map(w => w.change.type), ['add', 'update', 'delete']);
    assert.ok(store.isSaving());

    const saved = store.whenSaved();
    fake.started.forEach(w => w.succeed());
    assert.equal(await saved, true);
    assert.ok(!store.isSaving());
    assert.deepEqual(store.getCaps(), fake.caps);
});

test('modifying returned or added caps does not change the library', async () => {
    const { store } = await open(fakeBackend([cap('a')]));
    const added = cap('b');
    store.change({ type: 'add', cap: added });
    added.quantity = 100;
    const caps = store.getCaps();
    caps.push(cap('c'));
    caps[0].quantity = 100;
    caps[0].color.r = 100;
    assert.deepEqual(store.getCaps(), [cap('a'), cap('b')]);
});

test('a failed write undoes only that change and is reported once', async () => {
    const fake = fakeBackend([cap('a')]);
    const { store, log } = await open(fake);
    store.change({ type: 'add', cap: cap('b') });
    store.change({ type: 'add', cap: cap('c') });
    store.change({ type: 'update', id: 'a', updates: { quantity: 7 } });
    const saved = store.whenSaved();
    fake.started[0].fail(quotaError());
    fake.started[1].fail(quotaError());
    await settle();
    assert.equal(log.errors.length, 0); // Wait for the rest
    fake.started[2].succeed();
    assert.equal(await saved, false);
    assert.deepEqual(store.getCaps(), [cap('a', { quantity: 7 })]);
    assert.deepEqual(log.errors.map(failures => failures.length), [2]);
    assert.equal(log.changes, 1);
    assert.equal(await store.whenSaved(), true);
});

test('changeAndWait rejects without a report and leaves the library as it was', async () => {
    const fake = fakeBackend([cap('a')]);
    const { store, log } = await open(fake);
    const change = store.changeAndWait({ type: 'replace', caps: (caps) => [...caps, cap('b')] });
    fake.started[0].fail(quotaError());
    await assert.rejects(change, isStorageFullError);
    assert.equal(ids(store.getCaps()), 'a');
    assert.equal(log.errors.length, 0);
});

test('changes from another tab are taken over, together with changes still being saved', async () => {
    const fake = fakeBackend([cap('a')]);
    const { store, log } = await open(fake);
    store.change({ type: 'update', id: 'a', updates: { quantity: 9 } });
    fake.changeFromOtherTab({ type: 'add', cap: cap('b') });
    fake.changeFromOtherTab({ type: 'add', cap: cap('c') });
    store.change({ type: 'add', cap: cap('d') });
    fake.started[0].succeed();
    await settle();
    assert.equal(ids(store.getCaps()).slice(0, 3), 'a,b', 'first reload');
    assert.match(ids(store.getCaps()), /d$/);
    fake.started[1].succeed();
    await settle();
    assert.deepEqual(store.getCaps(), fake.caps);
    assert.deepEqual(ids(fake.caps).split(',').sort(), ['a', 'b', 'c', 'd']);
    assert.equal(fake.caps[0].quantity, 9);
    assert.ok(log.changes > 0);
});

test('a change from another tab during loading is not missed', async () => {
    const fake = fakeBackend([cap('a')]);
    fake.load = async () => {
        const result = { caps: fake.caps, targetImage: null };
        fake.changeFromOtherTab({ type: 'add', cap: cap('b') });
        return result;
    };
    const { store } = await open(fake);
    await settle();
    assert.equal(ids(store.getCaps()), 'a,b');
});

test('migration copies each cap once and does not bring back deleted ones', () => {
    const text = JSON.stringify([cap('a'), cap('b')]);
    assert.equal(ids(capsToMigrate([], text)), 'a,b');
    // Interrupted before the old data was removed; "b" was deleted since
    assert.deepEqual(capsToMigrate([cap('a')], text, fingerprint(text)), []);
    // A tab with the old version added "c"; "a" was changed here since
    const later = JSON.stringify([cap('a'), cap('c')]);
    assert.deepEqual(capsToMigrate([cap('a', { quantity: 1 })], later, fingerprint(text)), [cap('c')]);
    for (const damaged of ['[{"id":"a"', '{"a":1}', 'null', '[null]', '["a"]']) {
        assert.equal(capsToMigrate([], damaged), null, damaged);
    }
    assert.deepEqual(parseLibrary(null), []);
});

test('fingerprints differ for small changes', () => {
    const texts = Array.from({ length: 2000 }, (_, i) => JSON.stringify([cap('a', { quantity: 1000 + i })]));
    assert.equal(new Set(texts.map(fingerprint)).size, texts.length);
    assert.equal(fingerprint(texts[0]), fingerprint(`${texts[0]}`));
});

function fakeLocalStorage(entries = {}, limit = Infinity) {
    const data = new Map(Object.entries(entries));
    return {
        data,
        getItem: (key) => data.get(key) ?? null,
        removeItem: (key) => data.delete(key),
        setItem(key, value) {
            if (value.length > limit) throw quotaError();
            data.set(key, value);
        }
    };
}

test('localStorage fallback never overwrites a damaged library', async () => {
    const storage = fakeLocalStorage({ beercap_library: '[{"id":"a"' });
    const backend = createLocalBackend(storage);
    assert.ok(backend.isDamaged());
    await assert.rejects(backend.write({ type: 'add', cap: cap('b') }));
    assert.equal(storage.getItem('beercap_library'), '[{"id":"a"');
});

// Node has no IndexedDB, so this is what happens in a browser where it does not work
test('without IndexedDB the app keeps using localStorage and reports a full one', async (t) => {
    const alerts = [];
    globalThis.localStorage = fakeLocalStorage({ beercap_library: JSON.stringify([cap('a')]), beercap_target_image: 'data:,x' }, 2000);
    globalThis.alert = (text) => alerts.push(text);
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    t.after(() => { delete globalThis.localStorage; delete globalThis.alert; });
    const stored = () => JSON.parse(localStorage.getItem('beercap_library'));

    await initStorage();
    assert.equal(getTargetImage(), 'data:,x');
    addBeercap(cap('b'));
    updateBeercap('a', { quantity: 8 });
    deleteBeercap('b');
    assert.ok(await whenSaved());
    assert.deepEqual(stored(), [cap('a', { quantity: 8 })]);

    const tooMuch = Array.from({ length: 50 }, (_, i) => cap(`n${i}`));
    await assert.rejects(replaceBeercaps(tooMuch), isStorageFullError);
    assert.equal(alerts.length, 0);
    saveBeercaps(tooMuch);
    assert.equal(await whenSaved(), false);
    assert.match(alerts[0], /library could not be saved.*room/s);
    assert.deepEqual(getBeercaps(), stored());
    assert.equal(ids(stored()), 'a');

    saveTargetImage('x'.repeat(3000));
    await whenSaved();
    assert.match(alerts[1], /target image could not be saved/);

    await replaceBeercaps(current => planImport(current, [cap('a'), cap('c')], 'merge').caps);
    assert.deepEqual(stored(), [cap('a', { quantity: 8 }), cap('c')]);
});

test('cap images are never enlarged', () => {
    assert.deepEqual([0.2, 63.6, BEERCAP_MAX_SIZE, 2000].map(capImageSize), [1, 64, BEERCAP_MAX_SIZE, BEERCAP_MAX_SIZE]);
});
