// Remembers which photos were added to the library, to notice when one is scanned again. About 2 KB per photo.

import { isSameLayout, isSamePicture } from './photoFingerprint.js';

const KEY = 'beercap_scanned_photos';
const MAX_PHOTOS = 200;

/**
 * @param {Storage} [storage] - localStorage
 * @returns {Array<{date: number, picture: Object, layout: Array}>} Oldest first
 */
export function getScannedPhotos(storage = localStorage) {
    try {
        const photos = JSON.parse(storage.getItem(KEY));
        return Array.isArray(photos) ? photos.filter(photo => photo?.picture?.grey && Array.isArray(photo.layout)) : [];
    } catch {
        return [];
    }
}

/**
 * Remember photos whose caps are now in the library
 * @param {Array<{picture: Object, layout: Array}>} photos - See photoFingerprint.js
 * @param {Storage} [storage]
 */
export function rememberScannedPhotos(photos, storage = localStorage) {
    const added = photos.map(({ picture, layout }) => ({ date: Date.now(), picture, layout }));
    try {
        storage.setItem(KEY, JSON.stringify([...getScannedPhotos(storage), ...added].slice(-MAX_PHOTOS)));
    } catch (error) {
        console.warn('The scanned photos could not be remembered:', error); // Only the warning next time is missing
    }
}

/** Forget all photos, when the library is empty */
export function forgetScannedPhotos(storage = localStorage) {
    try {
        storage.removeItem(KEY);
    } catch { /* No storage */ }
}

/**
 * Find a photo among those added before
 * @param {Array} scanned - Result of getScannedPhotos
 * @param {{picture: Object, layout: Array|undefined}} photo - layout is compared once it is known
 * @returns {{date: number}|null}
 */
export function findScannedPhoto(scanned, { picture, layout }) {
    const found = scanned.findLast(old => isSamePicture(old.picture, picture) || (layout && isSameLayout(old.layout, layout)));
    return found ? { date: found.date } : null;
}
