import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createZip, openZip, crc32, ZipError } from '../js/zip.js';
import { readImageFormat, bytesToDataUrl, dataUrlToBytes } from '../js/imageFormat.js';
import { exportLibrary, readLibraryFile, planImport, LibraryFileError } from '../js/libraryTransfer.js';
import { getBeercaps, saveBeercaps, replaceBeercaps, isStorageFullError } from '../js/storage.js';
import { escapeHtml } from '../js/escapeHtml.js';

const utf8 = (text) => new TextEncoder().encode(text);
const has = (command) => !spawnSync(command, ['--help'], { stdio: 'ignore' }).error;

function png(width, height, [r, g, b]) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc32(body), body.length + 4);
        return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    head.set([8, 2, 0, 0, 0], 8);
    const row = Buffer.from([0, ...Array(width).fill([r, g, b]).flat()]);
    const pixels = zlib.deflateSync(Buffer.concat(Array(height).fill(row)));
    return new Uint8Array(Buffer.concat([
        Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))
    ]));
}

const jpeg = (width, height) => new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xff, 0xc4, 0, 3, 9,
    0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 17, 0, 0xff, 0xd9
]);

const RED = png(8, 8, [200, 0, 0]);

function cap(id, extra = {}) {
    return { id, name: `Cap ${id}`, color: { r: 200, g: 0, b: 0 }, imageData: bytesToDataUrl(RED, 'image/png'), quantity: 5, ...extra };
}

const LIBRARY = [
    cap('bc_1', { name: 'Löwenbräu / "Süß" <b>' }),
    cap('bc_2', { name: 'Same name', imageData: bytesToDataUrl(jpeg(64, 48), 'image/jpeg'), quantity: 0 }),
    cap('bc_3', { name: 'Same name', angle: 12.5, tags: ['x', { deep: null }] }),
    cap('bc_4', { name: '../../アサヒ' })
];

/** A zip with the given library.json content and one image */
const zipWith = (json, files = [{ name: 'images/a.png', data: RED }]) =>
    createZip([{ name: 'library.json', data: utf8(typeof json === 'string' ? json : JSON.stringify(json)) }, ...files]);
const entry = (extra = {}) => {
    const { imageData, ...rest } = cap('x');
    return { ...rest, imageFile: 'images/a.png', ...extra };
};
const libraryOf = (...caps) => ({ format: 'beercap-library', version: 1, caps });

const rejects = (bytes, message) => assert.rejects(readLibraryFile(bytes), (e) => {
    assert.ok(e instanceof LibraryFileError, `unexpected ${e.stack}`);
    assert.match(e.message, message);
    return true;
});

/** Run fn with a scratch folder holding an unpacked export */
async function withUnpacked(fn) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beercap-test-'));
    try {
        const folder = path.join(dir, 'My caps');
        mkdirSync(path.join(folder, 'images'), { recursive: true });
        const zip = openZip(exportLibrary(LIBRARY));
        for (const name of zip.names) writeFileSync(path.join(folder, name), await zip.read(name));
        await fn(dir, folder);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('crc32 matches the standard check value', () => {
    assert.equal(crc32(utf8('123456789')), 0xcbf43926);
});

test('export and import give back the same library, extra fields included', async () => {
    assert.deepEqual(await readLibraryFile(exportLibrary(LIBRARY)), LIBRARY);
});

test('export has a versioned library.json and safe, unique image names', async () => {
    const zip = openZip(exportLibrary(LIBRARY));
    assert.deepEqual(zip.names, [
        'library.json', 'images/001-lowenbrau-suss-b.png', 'images/002-same-name.jpg', 'images/003-same-name.png', 'images/004-cap.png'
    ]);
    const json = JSON.parse(new TextDecoder().decode(await zip.read('library.json')));
    assert.equal(json.format, 'beercap-library');
    assert.equal(json.version, 1);
    assert.equal(json.caps[1].imageFile, 'images/002-same-name.jpg');
    assert.equal(json.caps[2].angle, 12.5);
    assert.ok(!JSON.stringify(json).includes('base64'));
    assert.deepEqual(await zip.read('images/002-same-name.jpg'), jpeg(64, 48));
});

test('raw localStorage JSON can be imported, with or without a byte order mark', async () => {
    assert.deepEqual(await readLibraryFile(utf8(JSON.stringify(LIBRARY))), LIBRARY);
    assert.deepEqual(await readLibraryFile(utf8('\ufeff' + JSON.stringify(LIBRARY))), LIBRARY);
});

test('system unzip accepts the export', { skip: !has('unzip') }, () => withUnpacked((dir) => {
    const file = path.join(dir, 'export.zip');
    writeFileSync(file, exportLibrary(LIBRARY));
    assert.match(execFileSync('unzip', ['-t', file], { encoding: 'utf8' }), /No errors detected/);
    execFileSync('unzip', ['-q', file, '-d', path.join(dir, 'out')]);
    assert.deepEqual(readdirSync(path.join(dir, 'out')).sort(), ['images', 'library.json']);
}));

test('import a library repacked with zip', { skip: !has('zip') }, () => withUnpacked(async (dir, folder) => {
    execFileSync('zip', ['-q', '-r', '../flat.zip', '.'], { cwd: folder });
    execFileSync('zip', ['-q', '-r', 'wrapped.zip', 'My caps'], { cwd: dir });
    execFileSync('zip', ['-q', '-r', '-fd', 'descriptors.zip', 'My caps'], { cwd: dir });
    for (const file of ['flat.zip', 'wrapped.zip', 'descriptors.zip']) {
        assert.deepEqual(await readLibraryFile(new Uint8Array(readFileSync(path.join(dir, file)))), LIBRARY, file);
    }
}));

test('import a library repacked by macOS, with its junk files and an accented image name', { skip: !has('ditto') }, () => withUnpacked(async (dir, folder) => {
    renameSync(path.join(folder, 'images/001-lowenbrau-suss-b.png'), path.join(folder, 'images/Löwe.png'));
    const json = path.join(folder, 'library.json');
    writeFileSync(json, readFileSync(json, 'utf8').replace('001-lowenbrau-suss-b', 'Löwe'));
    execFileSync('xattr', ['-w', 'com.example.note', 'junk', json]);
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', folder, path.join(dir, 'finder.zip')]);

    const bytes = new Uint8Array(readFileSync(path.join(dir, 'finder.zip')));
    assert.ok(openZip(bytes).names.some(name => name.startsWith('__MACOSX/')), 'junk is present');
    assert.deepEqual(await readLibraryFile(bytes), LIBRARY);
}));

test('zip names: decomposed accents and backslashes are understood', async () => {
    const files = [{ name: 'Lib\\images\\Lo\u0308we.png', data: RED }];
    const bytes = createZip([{ name: 'Lib\\library.json', data: utf8(JSON.stringify(libraryOf(entry({ imageFile: 'images/L\u00f6we.png' })))) }, ...files]);
    assert.equal((await readLibraryFile(bytes)).length, 1);
});

test('every truncation of a zip is rejected', async () => {
    const bytes = exportLibrary(LIBRARY.slice(0, 1));
    for (let length = 0; length < bytes.length; length++) {
        await assert.rejects(readLibraryFile(bytes.slice(0, length)), LibraryFileError, `length ${length}`);
    }
});

test('a flipped bit never gives a changed image or an unexpected error', async () => {
    const original = LIBRARY.slice(0, 1);
    const bytes = exportLibrary(original);
    for (let i = 0; i < bytes.length; i++) {
        const damaged = bytes.slice();
        damaged[i] ^= 0x10;
        try {
            assert.deepEqual(await readLibraryFile(damaged), original, `byte ${i}`); // Unused header field
        } catch (e) {
            assert.ok(e instanceof LibraryFileError, `byte ${i}: ${e.stack}`);
        }
    }
});

/** Zip with one deflated file whose announced size can be a lie */
function deflatedZip(name, content, announcedSize, { flags = 0, method = 8 } = {}) {
    const packed = zlib.deflateRawSync(content);
    const bytes = createZip([{ name, data: new Uint8Array(packed) }]);
    const view = new DataView(bytes.buffer);
    const central = bytes.length - 22 - 46 - name.length;
    view.setUint16(central + 8, flags, true);
    view.setUint16(central + 10, method, true);
    view.setUint32(central + 16, crc32(content), true);
    view.setUint32(central + 24, announcedSize, true);
    return bytes;
}

test('zip reader: deflate, wrong sizes, limits, encryption and unknown compression', async () => {
    const zeros = new Uint8Array(5000000);
    const read = (bytes, limits, maxSize) => openZip(bytes, limits).read('a', maxSize);

    assert.deepEqual(await read(deflatedZip('a', zeros, zeros.length)), zeros);
    await assert.rejects(read(deflatedZip('a', zeros, 100)), /damaged/);
    await assert.rejects(read(deflatedZip('a', zeros, zeros.length + 1)), /damaged/);
    await assert.rejects(read(deflatedZip('a', zeros, zeros.length), {}, 1000), /too large/);
    await assert.rejects(read(deflatedZip('a', zeros, zeros.length), { maxTotalSize: 1000 }), /too much data/);
    await assert.rejects(read(deflatedZip('a', zeros, zeros.length, { flags: 1 })), /password/);
    await assert.rejects(read(deflatedZip('a', zeros, zeros.length, { method: 14 })), /not supported/);
    assert.throws(() => openZip(createZip([{ name: 'a', data: RED }, { name: 'b', data: RED }]), { maxEntries: 1 }), /too many files/);

    const twice = openZip(createZip([{ name: 'a', data: RED }]), { maxTotalSize: RED.length });
    await twice.read('a');
    await assert.rejects(twice.read('a'), /too much data/);
});

test('zip reader: unsafe and repeated names', () => {
    for (const name of ['../a', 'x/../../a', '/etc/a', 'C:\\a', '..\\a', 'a\0b']) {
        assert.throws(() => openZip(createZip([{ name, data: RED }])), ZipError, name);
    }
    assert.throws(() => openZip(createZip([{ name: 'a', data: RED }, { name: 'a', data: RED }])), /twice/);
});

test('files that are not a library are rejected with a reason', async () => {
    await rejects(new Uint8Array(0), /not a beercap library/);
    await rejects(RED, /not a beercap library/);
    await rejects(utf8('{"a":1}'), /list of beercaps/);
    await rejects(utf8('null'), /list of beercaps/);
    await rejects(utf8('[]'), /no beercaps/);
    await rejects(utf8(JSON.stringify(libraryOf(entry()))), /whole zip/);
    await rejects(createZip([{ name: 'photo.png', data: RED }]), /no library\.json/);
    await rejects(zipWith('{'), /library\.json/);
    await rejects(zipWith('null'), /not a beercap library/);
    await rejects(zipWith({ ...libraryOf(entry()), format: 'other' }), /not a beercap library/);
    await rejects(zipWith({ ...libraryOf(entry()), version: 2 }), /newer version/);
    await rejects(zipWith({ ...libraryOf(entry()), version: '1' }), /version/);
    await rejects(zipWith(libraryOf()), /no beercaps/);
    const nested = (name) => ({ name, data: utf8(JSON.stringify(libraryOf(entry()))) });
    await rejects(createZip([nested('a/library.json'), nested('b/library.json')]), /more than one/);
});

test('bad cap fields are rejected and the cap is named', async () => {
    const bad = [
        [{ id: 5 }, /cap 1 \("Cap x"\).*id/], [{ id: '' }, /id/], [{ name: '  ' }, /cap 1: .*name/], [{ name: { a: 1 } }, /name/],
        [{ quantity: -1 }, /quantity/], [{ quantity: 1.5 }, /quantity/], [{ quantity: '5' }, /quantity/], [{ quantity: 1e9 }, /quantity/], [{ quantity: null }, /quantity/],
        [{ color: null }, /color/], [{ color: { r: 0, g: 0 } }, /color/], [{ color: { r: 0, g: 0, b: 256 } }, /color/],
        [{ color: { r: '0;url(x)', g: 0, b: 0 } }, /color/]
    ];
    for (const [fields, message] of bad) {
        await rejects(zipWith(libraryOf(entry(fields))), message);
        await rejects(utf8(JSON.stringify([cap('x', fields)])), message);
    }
    await rejects(zipWith(libraryOf(entry(), entry())), /cap 2.*same id/);
    await rejects(zipWith(libraryOf('x')), /not a beercap/);
    // A bad cap at the end means that nothing is imported
    await rejects(utf8(JSON.stringify([...LIBRARY, cap('y', { quantity: -1 })])), /cap 5/);
});

test('bad image references and images are rejected', async () => {
    for (const imageFile of [undefined, 7, '../a.png', 'images/../library.json', 'images/../../a.png', '/images/a.png', 'library.json', 'http://x/a.png']) {
        await rejects(zipWith(libraryOf(entry({ imageFile }))), /no valid image file/);
    }
    await rejects(zipWith(libraryOf(entry({ imageFile: 'images/b.png' }))), /missing/);

    const image = (data) => zipWith(libraryOf(entry()), [{ name: 'images/a.png', data }]);
    await rejects(image(utf8('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')), /unsupported/);
    await rejects(image(new Uint8Array(0)), /unsupported/);
    await rejects(image(RED.slice(0, 20)), /damaged/);
    await rejects(image(jpeg(5000, 10)), /larger than/);
    await rejects(image(new Uint8Array(11 * 1024 * 1024)), /too large/);

    for (const imageData of [undefined, 'https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,!!!', 'x" onerror="alert(1)']) {
        await rejects(utf8(JSON.stringify([cap('x', { imageData })])), /image of cap 1/);
    }
});

test('imported image data is rebuilt from the contents, not copied', async () => {
    const [imported] = await readLibraryFile(utf8(JSON.stringify([
        cap('x', { imageData: bytesToDataUrl(RED, 'image/png').replace('image/png', 'x"onerror="alert(1)') })
    ])));
    assert.equal(imported.imageData, bytesToDataUrl(RED, 'image/png'));
});

test('__proto__ in a file does not get through', async () => {
    const json = JSON.stringify([cap('x')]).replace('{', '{"__proto__":{"polluted":true},');
    const [imported] = await readLibraryFile(utf8(json));
    assert.ok(!Object.hasOwn(imported, '__proto__'));
    assert.equal(imported.polluted, undefined);
});

test('an export that could not be imported again is refused', () => {
    assert.throws(() => exportLibrary([cap('a'), cap('b', { quantity: 0.5 })]), /cap 2 \("Cap b"\)/);
    assert.throws(() => exportLibrary([cap('a', { imageData: '' })]), LibraryFileError);
});

test('image formats and sizes are read from the header', () => {
    const bytes = (length, parts) => {
        const out = new Uint8Array(length);
        for (const [pos, part] of parts) out.set(typeof part === 'string' ? Buffer.from(part, 'latin1') : part, pos);
        return out;
    };
    const cases = [
        [RED, 'png', 8, 8],
        [jpeg(640, 480), 'jpg', 640, 480],
        [bytes(13, [[0, 'GIF89a'], [6, [0x40, 1, 0xc8, 0]]]), 'gif', 320, 200],
        [bytes(30, [[0, 'RIFF'], [8, 'WEBPVP8X'], [24, [0x3f, 1, 0, 0xc7, 0, 0]]]), 'webp', 320, 200],
        [bytes(30, [[0, 'RIFF'], [8, 'WEBPVP8 '], [26, [0x40, 1, 0xc8, 0]]]), 'webp', 320, 200],
        [bytes(30, [[0, 'RIFF'], [8, 'WEBPVP8L'], [20, [0x2f, 0x3f, 0xc1, 0x31, 0]]]), 'webp', 320, 200],
        [bytes(64, [[4, 'ftypavif'], [24, 'ispe'], [32, [0, 0, 1, 0x40, 0, 0, 0, 0xc8]]]), 'avif', 320, 200],
        [bytes(54, [[0, 'BM'], [14, [40]], [18, [0x40, 1]], [22, [0x38, 0xff, 0xff, 0xff]]]), 'bmp', 320, 200]
    ];
    for (const [data, extension, width, height] of cases) {
        const format = readImageFormat(data);
        assert.deepEqual([format?.extension, format?.width, format?.height], [extension, width, height]);
    }
    assert.equal(readImageFormat(utf8('hello')), null);
});

test('data URLs survive a round trip for large data', () => {
    const data = Uint8Array.from({ length: 100001 }, (_, i) => (i * 7) & 255);
    assert.deepEqual(dataUrlToBytes(bytesToDataUrl(data, 'image/png')), data);
});

test('merge adds only new caps and leaves known ones alone', () => {
    const mine = [cap('a', { quantity: 5 }), cap('b')];
    const file = [cap('c'), cap('a', { quantity: 99, name: 'Other' })];
    const plan = planImport(mine, file, 'merge');
    assert.deepEqual(plan.caps, [mine[0], mine[1], file[0]]);
    assert.deepEqual([plan.added, plan.kept, plan.removed], [[file[0]], [mine[0]], []]);
    // Doing it again changes nothing
    assert.deepEqual(planImport(plan.caps, file, 'merge').caps, plan.caps);
});

test('replace gives exactly the library of the file', () => {
    const mine = [cap('a'), cap('b')];
    const file = [cap('a', { quantity: 1 })];
    const plan = planImport(mine, file, 'replace');
    assert.deepEqual(plan.caps, file);
    assert.deepEqual(plan.removed, mine);
    assert.throws(() => planImport(mine, file, 'other'));
});

test('a full storage is reported and keeps the old library', (t) => {
    const saved = new Map();
    const alerts = [];
    globalThis.localStorage = {
        getItem: (key) => saved.get(key) ?? null,
        setItem(key, value) {
            if (value.length > 2000) throw new DOMException('full', 'QuotaExceededError');
            saved.set(key, value);
        }
    };
    globalThis.alert = (text) => alerts.push(text);
    t.mock.method(console, 'error', () => {});
    t.after(() => { delete globalThis.localStorage; delete globalThis.alert; });

    const old = [cap('a')];
    const tooMuch = Array.from({ length: 50 }, (_, i) => cap(`n${i}`));
    replaceBeercaps(old);
    assert.throws(() => replaceBeercaps(tooMuch), isStorageFullError);
    assert.deepEqual(getBeercaps(), old);
    assert.equal(alerts.length, 0);

    saveBeercaps(tooMuch);
    assert.match(alerts[0], /quota/i);
    assert.deepEqual(getBeercaps(), old);
});

test('escapeHtml makes text safe in content and attributes', () => {
    assert.equal(escapeHtml(`<img src=x onerror='a("&")'>`), '&lt;img src=x onerror=&#39;a(&quot;&amp;&quot;)&#39;&gt;');
});
