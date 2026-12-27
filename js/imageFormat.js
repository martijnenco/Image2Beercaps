// Image type and size from the file contents, and conversion between data URLs and bytes

const ascii = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));

/**
 * Recognise an image by its contents
 * @param {Uint8Array} bytes - Image file
 * @returns {{mime: string, extension: string, width: number, height: number}|null}
 *   null if this is not a supported image or its header is damaged
 */
export function readImageFormat(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
        const found = readPng(bytes, view) || readJpeg(view) || readGif(bytes, view) ||
            readWebp(bytes, view) || readAvif(bytes, view) || readBmp(bytes, view);
        return found && found.width > 0 && found.height > 0 ? found : null;
    } catch (e) {
        if (e instanceof RangeError) return null; // Header ends too early
        throw e;
    }
}

function readPng(bytes, view) {
    if (ascii(bytes, 0, 8) !== '\x89PNG\r\n\x1a\n') return null;
    return { mime: 'image/png', extension: 'png', width: view.getUint32(16), height: view.getUint32(20) };
}

function readJpeg(view) {
    if (view.getUint16(0) !== 0xffd8) return null;
    let pos = 2;
    for (;;) {
        if (view.getUint8(pos) !== 0xff) return null;
        const marker = view.getUint8(pos + 1);
        if (marker === 0xff) {
            pos++; // Padding
        } else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return { mime: 'image/jpeg', extension: 'jpg', width: view.getUint16(pos + 7), height: view.getUint16(pos + 5) };
        } else {
            pos += 2 + view.getUint16(pos + 2);
        }
    }
}

function readGif(bytes, view) {
    if (!['GIF87a', 'GIF89a'].includes(ascii(bytes, 0, 6))) return null;
    return { mime: 'image/gif', extension: 'gif', width: view.getUint16(6, true), height: view.getUint16(8, true) };
}

function readWebp(bytes, view) {
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return null;
    const size = (width, height) => ({ mime: 'image/webp', extension: 'webp', width, height });
    switch (ascii(bytes, 12, 4)) {
        case 'VP8X':
            return size((view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
        case 'VP8L': {
            const bits = view.getUint32(21, true);
            return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
        }
        case 'VP8 ':
            return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
        default:
            return null;
    }
}

function readAvif(bytes, view) {
    if (!['ftypavif', 'ftypavis'].includes(ascii(bytes, 4, 8))) return null;
    // The size is in "ispe" boxes near the start; the picture itself is the largest one
    let width = 0, height = 0;
    for (let pos = 12; pos < Math.min(bytes.length - 16, 4096); pos++) {
        if (view.getUint32(pos) !== 0x69737065) continue;
        width = Math.max(width, view.getUint32(pos + 8));
        height = Math.max(height, view.getUint32(pos + 12));
    }
    return { mime: 'image/avif', extension: 'avif', width, height };
}

function readBmp(bytes, view) {
    if (ascii(bytes, 0, 2) !== 'BM' || view.getUint32(14, true) < 40) return null;
    return { mime: 'image/bmp', extension: 'bmp', width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
}

/**
 * Decode a base64 data URL
 * @param {string} dataUrl
 * @returns {Uint8Array|null} null if it is not a base64 data URL
 */
export function dataUrlToBytes(dataUrl) {
    const comma = typeof dataUrl === 'string' ? dataUrl.indexOf(',') : -1;
    if (comma === -1 || !/^data:[^,]*;base64$/i.test(dataUrl.slice(0, comma))) return null;
    try {
        const binary = atob(dataUrl.slice(comma + 1));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    } catch {
        return null;
    }
}

/**
 * Encode bytes as a base64 data URL
 * @param {Uint8Array} bytes
 * @param {string} mime - Image type, e.g. image/png
 * @returns {string}
 */
export function bytesToDataUrl(bytes, mime) {
    const parts = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
        parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    }
    return `data:${mime};base64,${btoa(parts.join(''))}`;
}
