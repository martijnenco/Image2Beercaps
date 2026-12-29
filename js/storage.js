// Storage module for the beercap library, the target image and the layout setting
//
// The library and the target image are in IndexedDB. They are loaded once at the start and kept in memory, so
// reading and changing them is immediate; changes are saved in the background, in order.

import { createLibraryStore } from './libraryStore.js';
import { createLocalBackend, createMemoryBackend, openIndexedDbBackend } from './storageBackends.js';

const LAYOUT_KEY = 'beercap_layout';
/** Set once IndexedDB is in use, to notice when it stops working */
const IN_USE_KEY = 'beercap_indexeddb';

const DAMAGED_NOTICE = 'Your saved library is damaged and could not be read. It was left as it is.';

let store = null;
let askedToPersist = false;

/**
 * Load the stored data. Must finish before any other function for beercaps or the target image is used.
 * @param {function(): void} [onChange] - Called when the library changed other than by a call from this tab:
 *   in another tab, or because a change could not be saved and was undone
 */
export async function initStorage(onChange = () => {}) {
    const handlers = { onChange, onError: reportFailures };
    const local = getLocalStorage();
    let notice = '';

    try {
        const { backend, damaged } = await openIndexedDbBackend(local ?? createNoStorage());
        store = await createLibraryStore(backend, handlers);
        try {
            local?.setItem(IN_USE_KEY, '1');
        } catch { /* localStorage is full; this is only for a better message */ }
        if (damaged && store.getCaps().length === 0) {
            notice = `${DAMAGED_NOTICE} If you have an export, you can import it.`;
        }
    } catch (e) {
        console.warn('IndexedDB is not available:', e);
        if (local) {
            const backend = createLocalBackend(local);
            store = await createLibraryStore(backend, handlers);
            if (backend.isDamaged()) {
                notice = DAMAGED_NOTICE;
            } else if (local.getItem(IN_USE_KEY)) {
                notice = 'Your saved library could not be opened. Nothing was deleted. Please reload the page. Caps you add now are saved separately and join your library when it opens again.';
            }
        } else {
            store = await createLibraryStore(createMemoryBackend(), handlers);
            notice = 'This browser does not allow saving here. Your library will be gone when you close this page, so export it first.';
        }
    }

    globalThis.addEventListener?.('beforeunload', (e) => {
        if (store.isSaving()) e.preventDefault(); // The browser asks before leaving
    });
    if (notice) setTimeout(() => alert(notice)); // Let the page appear first
}

function getLocalStorage() {
    try {
        localStorage.getItem(LAYOUT_KEY);
        return localStorage;
    } catch {
        return null;
    }
}

function createNoStorage() {
    return { getItem: () => null, removeItem() {} };
}

function reportFailures(failures) {
    failures.forEach(({ error }) => console.error('Error saving:', error));
    const reason = failures.some(({ error }) => isStorageFullError(error))
        ? "There is not enough room in this browser's storage."
        : 'Please reload the page and try again.';
    if (failures.some(({ change }) => change.type !== 'targetImage')) {
        alert(`Your last change to the library could not be saved and was undone.\n\n${reason}`);
    } else {
        alert(`The target image could not be saved. You can use it now, but it will be gone after a reload.\n\n${reason}`);
    }
}

/** Ask the browser not to delete the data when the disk gets full. Only once there is something worth keeping. */
async function askToPersist() {
    if (askedToPersist) return;
    askedToPersist = true;
    try {
        if (!await navigator.storage.persisted()) await navigator.storage.persist();
    } catch { /* Not supported */ }
}

/**
 * Get all beercaps from storage
 * @returns {Array} Array of beercap objects; changing them does not change the library
 */
export function getBeercaps() {
    return store ? store.getCaps() : [];
}

/**
 * Replace the whole library in one step and wait until it is saved. If this rejects, the old library is still in place.
 * @param {Array|function(Array): Array} beercaps - Beercap objects, or a function that gets the stored ones and
 *   returns the new ones. With a function, changes from another tab cannot get lost in between.
 * @returns {Promise<void>}
 * @throws {Error} When the browser refuses; see isStorageFullError
 */
export async function replaceBeercaps(beercaps) {
    await store.changeAndWait({ type: 'replace', caps: beercaps });
    askToPersist();
}

/**
 * Whether an error from saving means that there is no room left
 * @param {Error} e
 * @returns {boolean}
 */
export function isStorageFullError(e) {
    return e?.name === 'QuotaExceededError' || e?.name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

/**
 * Wait until the changes made so far are saved. The user has been told if that failed.
 * @returns {Promise<boolean>} Whether all of them were saved
 */
export async function whenSaved() {
    return store.whenSaved();
}

/**
 * Save all beercaps to storage
 * @param {Array|function(Array): Array} beercaps - Array of beercap objects, or a function as for replaceBeercaps
 */
export function saveBeercaps(beercaps) {
    store.change({ type: 'replace', caps: beercaps });
}

/**
 * Add a new beercap to storage
 * @param {Object} beercap - Beercap object with id, name, imageData, color, quantity
 */
export function addBeercap(beercap) {
    store.change({ type: 'add', cap: beercap });
    askToPersist();
}

/**
 * Update an existing beercap
 * @param {string} id - Beercap ID
 * @param {Object} updates - Properties to update
 */
export function updateBeercap(id, updates) {
    store.change({ type: 'update', id, updates });
    askToPersist();
}

/**
 * Delete a beercap from storage
 * @param {string} id - Beercap ID to delete
 */
export function deleteBeercap(id) {
    store.change({ type: 'delete', id });
}

/**
 * Generate a unique ID
 * @returns {string} UUID
 */
export function generateId() {
    return 'bc_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 9);
}

/**
 * Clear all beercaps from storage
 */
export function clearAllBeercaps() {
    saveBeercaps([]);
}

/**
 * Get total available beercaps count
 * @returns {number} Sum of all beercap quantities
 */
export function getTotalBeercapCount() {
    const beercaps = getBeercaps();
    return beercaps.reduce((sum, b) => sum + (b.quantity || 0), 0);
}

/**
 * Save layout setting to storage
 * @param {string} layout - 'square' or 'hex'
 */
export function saveLayout(layout) {
    try {
        localStorage.setItem(LAYOUT_KEY, layout);
    } catch (e) {
        console.error('Error saving layout:', e);
    }
}

/**
 * Get layout setting from storage
 * @returns {string} Layout type ('hex' by default)
 */
export function getLayout() {
    try {
        return localStorage.getItem(LAYOUT_KEY) || 'hex';
    } catch (e) {
        console.error('Error reading layout:', e);
        return 'hex';
    }
}

/**
 * Save target image to storage
 * @param {string} imageData - Base64 data URL of the image
 */
export function saveTargetImage(imageData) {
    store.change({ type: 'targetImage', image: imageData });
}

/**
 * Get the target image that was stored when the page was opened
 * @returns {string|null} Base64 data URL or null if not set
 */
export function getTargetImage() {
    return store ? store.targetImage : null;
}

/**
 * Clear target image from storage
 */
export function clearTargetImage() {
    store.change({ type: 'targetImage', image: null });
}
