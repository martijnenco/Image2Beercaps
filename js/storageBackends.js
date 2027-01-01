// Places to keep the library: IndexedDB, or localStorage where IndexedDB does not work.
// See libraryStore.js for what a backend has to do.

import { applyChange } from './libraryStore.js';
import { capIds } from './capMerging.js';

/** Where older versions of the app kept everything */
const LEGACY_LIBRARY_KEY = 'beercap_library';
const LEGACY_IMAGE_KEY = 'beercap_target_image';

const DB_NAME = 'beercap';
const DB_VERSION = 1;
const CHANNEL_NAME = 'beercap_library';
/** Some browsers never answer when their database is broken */
const OPEN_TIMEOUT = 5000;

/**
 * Read a library in the localStorage format
 * @param {string|null} text - Stored text
 * @returns {Array|null} Beercap objects, or null if the text is damaged
 */
export function parseLibrary(text) {
    if (!text) return [];
    try {
        const caps = JSON.parse(text);
        const isCap = (cap) => cap !== null && typeof cap === 'object' && !Array.isArray(cap);
        return Array.isArray(caps) && caps.every(isCap) ? caps : null;
    } catch {
        return null;
    }
}

/**
 * Short text that identifies a longer one (its length and a 53-bit hash)
 * @param {string} text
 * @returns {string}
 */
export function fingerprint(text) {
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        a = Math.imul(a ^ code, 2654435761);
        b = Math.imul(b ^ code, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return `${text.length}-${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}

/**
 * Decide which caps of a localStorage library still have to be copied.
 * Nothing if exactly this text was copied before: then a cap that is missing now was deleted since.
 * Otherwise every cap whose id is not there yet, e.g. from a tab that still runs the old version.
 * @param {Array} existing - Caps already in the new place
 * @param {string} text - The localStorage library
 * @param {string|undefined} copied - Fingerprint of the text that was copied before
 * @returns {Array|null} Caps to add, or null if the text is damaged
 */
export function capsToMigrate(existing, text, copied) {
    if (copied === fingerprint(text)) return [];
    const ids = new Set(existing.flatMap(capIds)); // With caps that were merged since
    return parseLibrary(text)?.filter(cap => !ids.has(cap.id)) ?? null;
}

/**
 * Backend that keeps the library as one text in localStorage, like older versions of the app
 * @param {Storage} storage - localStorage
 * @returns {Object} Backend
 */
export function createLocalBackend(storage) {
    const loadCaps = async () => parseLibrary(storage.getItem(LEGACY_LIBRARY_KEY)) ?? [];
    return {
        loadCaps,
        /** Whether there is a library that cannot be read; it is not overwritten */
        isDamaged: () => parseLibrary(storage.getItem(LEGACY_LIBRARY_KEY)) === null,
        load: async () => ({ caps: await loadCaps(), targetImage: storage.getItem(LEGACY_IMAGE_KEY) }),
        async write(change) {
            if (change.type === 'targetImage') {
                if (change.image === null) storage.removeItem(LEGACY_IMAGE_KEY);
                else storage.setItem(LEGACY_IMAGE_KEY, change.image);
                return;
            }
            const caps = parseLibrary(storage.getItem(LEGACY_LIBRARY_KEY));
            if (!caps) throw new Error('The stored library is damaged and was not overwritten');
            storage.setItem(LEGACY_LIBRARY_KEY, JSON.stringify(applyChange(caps, change)));
        },
        subscribe(callback) {
            globalThis.addEventListener?.('storage', (e) => {
                if (e.key === LEGACY_LIBRARY_KEY || e.key === null) callback();
            });
        }
    };
}

/**
 * Backend for browsers that allow no storage at all: keeps nothing
 * @returns {Object} Backend
 */
export function createMemoryBackend() {
    return {
        load: async () => ({ caps: [], targetImage: null }),
        loadCaps: async () => [],
        write: async () => {},
        subscribe() {}
    };
}

/**
 * Backend that keeps every cap as its own IndexedDB record, after moving over what is in localStorage.
 * Rejects if IndexedDB does not work; localStorage is unchanged then.
 * @param {Storage} storage - localStorage
 * @returns {Promise<{backend: Object, damaged: boolean}>} damaged: localStorage has a library that cannot be read;
 *   it is left there
 */
export async function openIndexedDbBackend(storage) {
    const db = await openDatabase();
    try {
        const damaged = await migrate(db, storage);
        return { backend: createIndexedDbBackend(db), damaged };
    } catch (e) {
        db.close();
        throw e;
    }
}

function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            reject(new Error('IndexedDB does not answer'));
        }, OPEN_TIMEOUT);

        request.onupgradeneeded = () => {
            // Automatic keys keep the caps in the order in which they were added, also with several tabs
            request.result.createObjectStore('caps', { autoIncrement: true }).createIndex('id', 'id');
            request.result.createObjectStore('values');
        };
        request.onerror = () => {
            clearTimeout(timer);
            reject(request.error);
        };
        request.onsuccess = () => {
            clearTimeout(timer);
            const db = request.result;
            if (timedOut) db.close();
            db.onversionchange = () => db.close(); // Do not block a newer version of the app in another tab
            resolve(db);
        };
    });
}

/**
 * Run work in one transaction: all of it is saved or nothing.
 * The transaction is created before this returns, so transactions take effect in the order of the calls.
 * work gets the transaction and a function that wraps request callbacks, so that an error in them undoes everything.
 */
function transact(db, stores, mode, work, durability = 'default') {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(stores, mode, { durability });
        let failure = null;
        let result;
        const guard = (callback) => (...args) => {
            try {
                return callback(...args);
            } catch (e) {
                failure = e;
                tx.abort();
            }
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('The browser stopped saving'));
        guard(() => { work(tx, guard, (value) => { result = value; }); })();
    });
}

/**
 * Copy the localStorage data to IndexedDB, then remove it from localStorage.
 * The copy, its check and the note that it is done are one transaction. So after an interruption at any point,
 * the next start either copies everything again or only has to remove the old data.
 * @returns {Promise<boolean>} Whether localStorage has a library that cannot be read
 */
async function migrate(db, storage) {
    const library = storage.getItem(LEGACY_LIBRARY_KEY);
    const image = storage.getItem(LEGACY_IMAGE_KEY);
    if (library === null && image === null) return false;

    let damaged = false;
    await transact(db, ['caps', 'values'], 'readwrite', (tx, guard) => {
        const caps = tx.objectStore('caps');
        const values = tx.objectStore('values');

        if (library !== null) {
            const copied = values.get('migratedLibrary');
            const existing = caps.getAll();
            existing.onsuccess = guard(() => {
                const missing = capsToMigrate(existing.result, library, copied.result);
                if (!missing) {
                    damaged = true;
                    return;
                }
                missing.forEach(cap => caps.add(cap));
                values.put(fingerprint(library), 'migratedLibrary');
                const check = caps.getAll();
                check.onsuccess = guard(() => {
                    const added = check.result.slice(existing.result.length);
                    if (JSON.stringify(added) !== JSON.stringify(missing)) throw new Error('The library was not copied correctly');
                });
            });
        }
        if (image !== null) {
            const copied = values.get('migratedImage');
            copied.onsuccess = guard(() => {
                if (copied.result === fingerprint(image)) return;
                values.put(image, 'targetImage');
                values.put(fingerprint(image), 'migratedImage');
                const check = values.get('targetImage');
                check.onsuccess = guard(() => {
                    if (check.result !== image) throw new Error('The target image was not copied correctly');
                });
            });
        }
    }, 'strict');

    // A tab with the old version may have saved something new meanwhile: that stays for the next start
    if (!damaged && storage.getItem(LEGACY_LIBRARY_KEY) === library) storage.removeItem(LEGACY_LIBRARY_KEY);
    if (storage.getItem(LEGACY_IMAGE_KEY) === image) storage.removeItem(LEGACY_IMAGE_KEY);
    return damaged;
}

function createIndexedDbBackend(db) {
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL_NAME);

    return {
        load: () => transact(db, ['caps', 'values'], 'readonly', (tx, guard, setResult) => {
            const caps = tx.objectStore('caps').getAll();
            const image = tx.objectStore('values').get('targetImage');
            image.onsuccess = () => setResult({ caps: caps.result, targetImage: image.result ?? null });
        }),
        loadCaps: () => transact(db, ['caps'], 'readonly', (tx, guard, setResult) => {
            const caps = tx.objectStore('caps').getAll();
            caps.onsuccess = () => setResult(caps.result);
        }),
        async write(change) {
            if (change.type === 'targetImage') {
                await transact(db, ['values'], 'readwrite', (tx) => {
                    const values = tx.objectStore('values');
                    if (change.image === null) values.delete('targetImage');
                    else values.put(change.image, 'targetImage');
                    tx.commit?.();
                });
                return;
            }
            await transact(db, ['caps'], 'readwrite', (tx, guard) => writeCaps(tx, guard, change),
                change.type === 'replace' ? 'strict' : 'default');
            channel?.postMessage('changed');
        },
        subscribe(callback) {
            if (channel) channel.onmessage = callback;
        }
    };
}

/** Like applyChange, but touches only the records that change, so that changes from other tabs survive */
function writeCaps(tx, guard, change) {
    const store = tx.objectStore('caps');
    const replaceAll = (caps) => {
        store.clear();
        caps.forEach(cap => store.add(cap));
        tx.commit?.(); // Finishes even if the tab closes now
    };

    if (change.type === 'add') {
        store.add(change.cap);
        tx.commit?.();
    } else if (change.type === 'update') {
        const request = store.index('id').openCursor(IDBKeyRange.only(change.id));
        request.onsuccess = guard(() => {
            request.result?.update({ ...request.result.value, ...change.updates });
        });
    } else if (change.type === 'delete') {
        const request = store.index('id').openKeyCursor(IDBKeyRange.only(change.id));
        request.onsuccess = guard(() => {
            if (!request.result) return;
            store.delete(request.result.primaryKey);
            request.result.continue();
        });
    } else if (typeof change.caps === 'function') {
        const request = store.getAll();
        request.onsuccess = guard(() => replaceAll(change.caps(request.result)));
    } else {
        replaceAll(change.caps);
    }
}
