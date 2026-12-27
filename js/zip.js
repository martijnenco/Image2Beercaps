// Small zip reader and writer. Writes uncompressed ("stored") entries; reads stored and deflated ones.

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_RECORD = 0x06054b50;
const END_RECORD_SIZE = 22;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;

/** Problem with a zip file; the message is plain text that can be shown to the user. */
export class ZipError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ZipError';
    }
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
});

/**
 * CRC-32 checksum as used by zip
 * @param {Uint8Array} bytes
 * @returns {number} Unsigned 32-bit checksum
 */
export function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a zip file
 * @param {Array<{name: string, data: Uint8Array}>} files - Unique names, with / between folders
 * @param {Date} [date] - Modification time given to all files
 * @returns {Uint8Array} The zip file
 */
export function createZip(files, date = new Date()) {
    if (files.length >= 0xffff) throw new ZipError('Too many files for one zip.');

    const entries = files.map(({ name, data }) => ({ name: new TextEncoder().encode(name), data, crc: crc32(data) }));
    const headerBytes = entries.reduce((sum, e) => sum + 30 + 46 + 2 * e.name.length, END_RECORD_SIZE);
    const size = entries.reduce((sum, e) => sum + e.data.length, headerBytes);
    if (size >= 0xffffffff) throw new ZipError('Too much data for one zip.');

    // Zip dates are local time, in 2-second steps, from 1980 on
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();

    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    let pos = 0;
    const u16 = (value) => { view.setUint16(pos, value, true); pos += 2; };
    const u32 = (value) => { view.setUint32(pos, value, true); pos += 4; };
    const raw = (bytes) => { out.set(bytes, pos); pos += bytes.length; };

    // Fields that the local and the central header have in common
    const sharedFields = (entry) => {
        u16(20); // Version needed: 2.0
        u16(FLAG_UTF8);
        u16(METHOD_STORED);
        u16(time);
        u16(day);
        u32(entry.crc);
        u32(entry.data.length);
        u32(entry.data.length);
        u16(entry.name.length);
        u16(0); // Extra field length
    };

    for (const entry of entries) {
        entry.offset = pos;
        u32(LOCAL_HEADER);
        sharedFields(entry);
        raw(entry.name);
        raw(entry.data);
    }

    const centralStart = pos;
    for (const entry of entries) {
        u32(CENTRAL_HEADER);
        u16(0x0314); // Made by: Unix, 2.0
        sharedFields(entry);
        u16(0); // Comment length
        u16(0); // Disk number
        u16(0); // Internal attributes
        u32(0o100644 * 0x10000); // Unix mode: plain file, rw-r--r--
        u32(entry.offset);
        raw(entry.name);
    }
    const centralSize = pos - centralStart;

    u32(END_RECORD);
    u16(0);
    u16(0);
    u16(entries.length);
    u16(entries.length);
    u32(centralSize);
    u32(centralStart);
    u16(0);
    return out;
}

/**
 * Open a zip file. Only the file list is read here; read() unpacks one file and checks it.
 * @param {Uint8Array} bytes - The zip file
 * @param {Object} [limits]
 * @param {number} [limits.maxEntries] - Most files and folders allowed in the zip
 * @param {number} [limits.maxTotalSize] - Most bytes that may be unpacked in total
 * @returns {{names: string[], read: function(string, number=): Promise<Uint8Array>}}
 *   names: files in the zip, without folders; read(name, maxSize): contents of one file
 */
export function openZip(bytes, { maxEntries = 20000, maxTotalSize = 512 * 1024 * 1024 } = {}) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = findEndRecord(view);
    if (end === -1) throw new ZipError('The zip file is incomplete or damaged.');

    const count = view.getUint16(end + 10, true);
    const centralSize = view.getUint32(end + 12, true);
    const centralOffset = view.getUint32(end + 16, true);
    if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
        throw new ZipError('Zip64 files are not supported.');
    }
    if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 8, true) !== count) {
        throw new ZipError('Zip files split into several parts are not supported.');
    }
    if (count > maxEntries) throw new ZipError(`The zip contains too many files (${count}).`);

    // Offsets are relative to the start of the archive, which may have other data in front of it
    const start = end - centralSize - centralOffset;
    if (start < 0) throw new ZipError('The zip file is incomplete or damaged.');

    const entries = new Map();
    let pos = start + centralOffset;
    for (let i = 0; i < count; i++) {
        if (pos + 46 > end || view.getUint32(pos, true) !== CENTRAL_HEADER) {
            throw new ZipError('The file list in the zip is damaged.');
        }
        const nameLength = view.getUint16(pos + 28, true);
        const next = pos + 46 + nameLength + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
        if (next > end) throw new ZipError('The file list in the zip is damaged.');

        const name = decodeName(bytes.subarray(pos + 46, pos + 46 + nameLength));
        if (!name.endsWith('/')) {
            if (entries.has(name)) throw new ZipError(`The zip contains "${name}" twice.`);
            entries.set(name, {
                flags: view.getUint16(pos + 8, true),
                method: view.getUint16(pos + 10, true),
                crc: view.getUint32(pos + 16, true),
                packedSize: view.getUint32(pos + 20, true),
                size: view.getUint32(pos + 24, true),
                offset: start + view.getUint32(pos + 42, true)
            });
        }
        pos = next;
    }

    let budget = maxTotalSize;

    async function read(name, maxSize = Infinity) {
        const entry = entries.get(name);
        if (!entry) throw new ZipError(`"${name}" is missing from the zip.`);
        if (entry.flags & FLAG_ENCRYPTED) throw new ZipError('Zip files with a password are not supported.');
        if (entry.size > maxSize) throw new ZipError(`"${name}" is too large.`);
        if (entry.size > budget) throw new ZipError('The zip unpacks to too much data.');
        budget -= entry.size;

        // The name and extra field of the local header can differ in length from the central ones
        const { offset } = entry;
        if (offset + 30 > end || view.getUint32(offset, true) !== LOCAL_HEADER) {
            throw new ZipError(`"${name}" in the zip is damaged.`);
        }
        const dataStart = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
        if (dataStart + entry.packedSize > end) throw new ZipError(`"${name}" in the zip is damaged.`);
        const packed = bytes.subarray(dataStart, dataStart + entry.packedSize);

        let data;
        if (entry.method === METHOD_STORED) {
            data = packed.slice();
        } else if (entry.method === METHOD_DEFLATED) {
            data = await inflate(packed, entry.size, name);
        } else {
            throw new ZipError(`"${name}" uses a compression type that is not supported.`);
        }
        if (data.length !== entry.size || crc32(data) !== entry.crc) {
            throw new ZipError(`"${name}" in the zip is damaged.`);
        }
        return data;
    }

    return { names: [...entries.keys()], read };
}

// The end record is last in the file, followed only by a comment of up to 65535 bytes
function findEndRecord(view) {
    const last = view.byteLength - END_RECORD_SIZE;
    for (let pos = last; pos >= Math.max(0, last - 0xffff); pos--) {
        if (view.getUint32(pos, true) === END_RECORD && pos + END_RECORD_SIZE + view.getUint16(pos + 20, true) <= view.byteLength) {
            return pos;
        }
    }
    return -1;
}

// macOS writes UTF-8 names without setting the UTF-8 flag, so go by the bytes and not by the flag
function decodeName(nameBytes) {
    let name;
    try {
        name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
        name = new TextDecoder('windows-1252').decode(nameBytes);
    }
    // Some Windows tools write backslashes; macOS splits accents into separate characters
    name = name.replace(/\\/g, '/').normalize('NFC');
    if (/^\/|^[a-z]:|\0/i.test(name) || name.split('/').includes('..')) {
        throw new ZipError('The zip contains an unsafe file name.');
    }
    return name;
}

// Unpack while never holding more than the announced size, whatever the data expands to
async function inflate(packed, size, name) {
    let stream;
    try {
        stream = new DecompressionStream('deflate-raw');
    } catch {
        throw new ZipError('This browser cannot open compressed zip files. Please update it.');
    }
    const out = new Uint8Array(size);
    const reader = new Blob([packed]).stream().pipeThrough(stream).getReader();
    let pos = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            out.set(value, pos); // Throws when there is more data than announced
            pos += value.length;
        }
    } catch {
        reader.cancel().catch(() => {});
        throw new ZipError(`"${name}" in the zip is damaged.`);
    }
    return out.subarray(0, pos);
}
