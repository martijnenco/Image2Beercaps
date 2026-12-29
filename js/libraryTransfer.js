// Cap library <-> file. Knows nothing about where the library is stored or shown.
//
// An export is a zip with library.json and an images folder:
//   { "format": "beercap-library", "version": 1, "caps": [
//       { "id", "name", "color": {r,g,b}, "quantity", "imageFile": "images/001-name.jpg", ... } ] }
// imageFile takes the place of the cap's imageData. All other cap fields are copied as they are.
// So a merged cap has its originals, with their pictures as data URLs, in the field "merged" (see capMerging.js).
// Older versions of the app ignore that field but keep it.

import { createZip, openZip, ZipError } from './zip.js';
import { readImageFormat, dataUrlToBytes, bytesToDataUrl } from './imageFormat.js';
import { capIds, repairMergeData, withoutKnown } from './capMerging.js';

const FORMAT = 'beercap-library';
const VERSION = 1;
const MB = 1024 * 1024;

/** Largest file that can be imported, in bytes */
export const MAX_FILE_SIZE = 256 * MB;
const MAX_JSON_SIZE = MAX_FILE_SIZE;
const MAX_IMAGE_SIZE = 10 * MB;
const MAX_IMAGE_SIDE = 4096;
const MAX_CAPS = 10000;
const MAX_QUANTITY = 1000000;
const MAX_NAME_LENGTH = 1000;

/** Problem with a library or library file; the message is plain text that can be shown to the user. */
export class LibraryFileError extends Error {
    constructor(message) {
        super(message);
        this.name = 'LibraryFileError';
    }
}

/**
 * Pack a library into a zip file
 * @param {Array} caps - Beercap objects
 * @param {Date} [date] - Export time
 * @returns {Uint8Array} The zip file
 */
export function exportLibrary(caps, date = new Date()) {
    // Same checks as on import, so that every export can be imported again
    const checked = checkCaps(caps);
    const digits = Math.max(3, String(checked.length).length);
    const images = [];

    const entries = checked.map(({ imageData, ...cap }, i) => {
        const { bytes, format } = checkImage(dataUrlToBytes(imageData), describe(cap, i));
        const number = String(i + 1).padStart(digits, '0');
        const imageFile = `images/${number}-${fileNameFrom(cap.name)}.${format.extension}`;
        images.push({ name: imageFile, data: bytes });
        return { ...cap, imageFile };
    });

    const json = JSON.stringify({ format: FORMAT, version: VERSION, exportedAt: date.toISOString(), caps: entries }, null, 2);
    return createZip([{ name: 'library.json', data: new TextEncoder().encode(json) }, ...images], date);
}

/**
 * Read a library from an exported zip, or from a JSON file holding the array the app keeps in localStorage.
 * Either returns a complete, checked library or throws.
 * @param {Uint8Array} bytes - File contents
 * @returns {Promise<Array>} Beercap objects
 * @throws {LibraryFileError}
 */
export async function readLibraryFile(bytes) {
    if (bytes.length > MAX_FILE_SIZE) throw new LibraryFileError('The file is too large.');
    try {
        const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK"
        const caps = isZip ? await readZipLibrary(bytes) : readJsonLibrary(bytes);
        if (caps.length === 0) throw new LibraryFileError('The file contains no beercaps.');
        return caps;
    } catch (e) {
        if (e instanceof ZipError) throw new LibraryFileError(e.message);
        throw e;
    }
}

/**
 * Work out what an import does, without changing anything.
 * replace: the library becomes exactly what is in the file.
 * merge: caps are the same if their id is the same. Caps that are only in the file are added at the end;
 * caps already in the library stay exactly as they are, including their quantity.
 * Caps that were merged into one count as well: they are not added a second time.
 * @param {Array} existing - Current library
 * @param {Array} incoming - Library from readLibraryFile
 * @param {'merge'|'replace'} mode
 * @returns {{caps: Array, added: Array, kept: Array, removed: Array}}
 *   caps: the resulting library; added: caps from the file; kept: caps of the library that stay
 *   although the file has them too; removed: caps of the library that go away
 */
export function planImport(existing, incoming, mode) {
    if (mode === 'replace') {
        return { caps: incoming, added: incoming, kept: [], removed: existing };
    }
    if (mode !== 'merge') throw new Error(`Unknown import mode: ${mode}`);

    const existingIds = new Set(existing.flatMap(capIds));
    const incomingIds = new Set(incoming.flatMap(capIds));
    const added = incoming.map(cap => withoutKnown(cap, existingIds)).filter(Boolean);
    const kept = existing.filter(cap => capIds(cap).some(id => incomingIds.has(id)));
    return { caps: [...existing, ...added], added, kept, removed: [] };
}

async function readZipLibrary(bytes) {
    const zip = openZip(bytes);
    const libraryPath = findLibraryJson(zip.names);
    const folder = libraryPath.slice(0, -'library.json'.length);

    const library = parseJson(await zip.read(libraryPath, MAX_JSON_SIZE), 'library.json in the zip is damaged.');
    if (library?.format !== FORMAT) throw new LibraryFileError('This zip is not a beercap library.');
    if (!Number.isInteger(library.version) || library.version < 1) {
        throw new LibraryFileError('library.json has no valid version number.');
    }
    if (library.version > VERSION) {
        throw new LibraryFileError('This library was exported by a newer version of the app. Reload the page and try again.');
    }

    const checked = checkCaps(library.caps);
    const caps = [];
    for (const [i, { imageFile, ...cap }] of checked.entries()) {
        const label = describe(cap, i);
        // One plain file name inside images/
        if (typeof imageFile !== 'string' || !/^images\/[^/\\]+$/.test(imageFile)) {
            throw new LibraryFileError(`Problem with ${label}: it has no valid image file.`);
        }
        const image = await zip.read((folder + imageFile).normalize('NFC'), MAX_IMAGE_SIZE);
        caps.push(withImage(cap, image, label));
    }
    return caps;
}

function readJsonLibrary(bytes) {
    if (bytes.length > MAX_JSON_SIZE) throw new LibraryFileError('The file is too large.');
    const library = parseJson(bytes, 'The file is not a beercap library (no zip and no valid JSON).');
    if (library?.format === FORMAT) {
        throw new LibraryFileError('This is only the library.json of an export. Import the whole zip, with the images.');
    }
    return checkCaps(library).map((cap, i) => withImage(cap, dataUrlToBytes(cap.imageData), describe(cap, i)));
}

// Repacking often adds a folder around everything, and macOS adds its own files
function findLibraryJson(names) {
    const depth = (name) => name.split('/').length;
    const found = names
        .filter(name => /(^|\/)library\.json$/.test(name) && !name.split('/').includes('__MACOSX'))
        .sort((a, b) => depth(a) - depth(b));
    if (found.length === 0) throw new LibraryFileError('This zip is not a beercap library: it has no library.json.');
    if (found.length > 1 && depth(found[0]) === depth(found[1])) {
        throw new LibraryFileError('The zip contains more than one library. Import them one by one.');
    }
    return found[0];
}

function parseJson(bytes, problem) {
    try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
        throw new LibraryFileError(problem);
    }
}

function describe(cap, index) {
    const name = typeof cap?.name === 'string' && cap.name.trim() ? ` ("${cap.name.slice(0, 40)}")` : '';
    return `cap ${index + 1}${name}`;
}

/** Check everything but the images. Returns copies, with fields it does not know left as they are. */
function checkCaps(caps) {
    if (!Array.isArray(caps)) throw new LibraryFileError('The file does not contain a list of beercaps.');
    if (caps.length > MAX_CAPS) throw new LibraryFileError(`The library has too many beercaps (more than ${MAX_CAPS}).`);

    const ids = new Set();
    return caps.map((cap, i) => {
        const label = describe(cap, i);
        const fail = (problem) => { throw new LibraryFileError(`Problem with ${label}: ${problem}.`); };

        if (cap === null || typeof cap !== 'object' || Array.isArray(cap)) fail('it is not a beercap');
        const { id, name, color, quantity } = cap;
        if (typeof id !== 'string' || !id || id.length > 200) fail('it has no valid id');
        if (ids.has(id)) fail('another cap has the same id');
        ids.add(id);
        if (typeof name !== 'string' || !name.trim()) fail('it has no name');
        if (name.length > MAX_NAME_LENGTH) fail('its name is too long');
        if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY) {
            fail(`its quantity must be a whole number from 0 to ${MAX_QUANTITY}`);
        }
        const isChannel = (value) => Number.isInteger(value) && value >= 0 && value <= 255;
        if (!isChannel(color?.r) || !isChannel(color.g) || !isChannel(color.b)) fail('its color is not valid');

        const copy = repairMergeData(cap, checkPicture);
        delete copy['__proto__']; // JSON can carry this as an ordinary field
        return copy;
    });
}

function checkImage(bytes, label) {
    const format = bytes && bytes.length <= MAX_IMAGE_SIZE ? readImageFormat(bytes) : null;
    if (!format) throw new LibraryFileError(`The image of ${label} is damaged, too large or of an unsupported type.`);
    if (format.width > MAX_IMAGE_SIDE || format.height > MAX_IMAGE_SIDE) {
        throw new LibraryFileError(`The image of ${label} is larger than ${MAX_IMAGE_SIDE} pixels.`);
    }
    return { bytes, format };
}

/** Data URL of a merged original, built from its checked bytes; null if it is damaged */
function checkPicture(dataUrl) {
    try {
        const { bytes, format } = checkImage(dataUrlToBytes(dataUrl), 'a merged cap');
        return bytesToDataUrl(bytes, format.mime);
    } catch {
        return null;
    }
}

// The data URL is always built from the checked bytes, never copied from the file
function withImage(cap, bytes, label) {
    const { format } = checkImage(bytes, label);
    return { ...cap, imageData: bytesToDataUrl(bytes, format.mime) };
}

// Plain ASCII, so that names survive any zip tool. Uniqueness comes from the number in front.
function fileNameFrom(name) {
    const plain = name
        .replace(/ß/g, 'ss').replace(/ø/gi, 'o').replace(/æ/gi, 'ae').replace(/ł/gi, 'l')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50).replace(/^-+|-+$/g, '');
    return plain || 'cap';
}
