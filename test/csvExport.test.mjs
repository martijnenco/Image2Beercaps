import test from 'node:test';
import assert from 'node:assert/strict';
import { csvField, mosaicToCSV } from '../js/csvExport.js';
import { createBeercapCodes } from '../js/gridGenerator.js';
import { describeAngle, hasTurnedCaps, wholeDegrees } from '../js/angleMarks.js';

/** Strict RFC 4180 reader, written independently of the export */
function parseCSV(text) {
    const records = [];
    let at = 0;
    while (at <= text.length) {
        const record = [];
        for (;;) {
            let value = '';
            if (text[at] === '"') {
                at++;
                for (;;) {
                    const end = text.indexOf('"', at);
                    assert.notEqual(end, -1, 'unclosed quote');
                    value += text.slice(at, end);
                    at = end + 1;
                    if (text[at] !== '"') break;
                    value += '"';
                    at++;
                }
                assert.ok([',', '\n', undefined].includes(text[at]), 'text after a closing quote');
            } else {
                value = /^[^,\n]*/.exec(text.slice(at))[0];
                assert.ok(!value.includes('"'), 'quote inside an unquoted field');
                at += value.length;
            }
            record.push(value);
            if (text[at] !== ',') break;
            at++;
        }
        records.push(record);
        at++;
    }
    return records;
}

const beercap = (id, name) => ({ id, name, color: { r: 1, g: 2, b: 255 } });
const cell = (beercapId, angle) => ({ beercapId, angle });
const caps = [beercap('x', 'Plain'), beercap('y', 'Jever, "Fun"\nalt')];
const codes = createBeercapCodes(caps);

test('file without turned caps has only the code grid and the legend', () => {
    const grid = [[cell('x', 0), cell('y', 0)], [cell(null, 0), cell('x', 0)]];
    assert.equal(mosaicToCSV(grid, codes, [caps[0]]), 'A,B\n-,A\n\nLEGEND\nCode,Name,Color\nA,Plain,#0102FF');
});

test('angles form a second grid of the same shape', () => {
    const grid = [[cell('x', 105), cell('y', 0), cell('x', 345)], [cell(null, 0), cell('x', 15), cell('y', 180)]];
    const records = parseCSV(mosaicToCSV(grid, codes, caps));
    assert.deepEqual(records.slice(0, 4), [['A', 'B', 'A'], ['-', 'A', 'B'], [''], ['ANGLES']]);
    assert.equal(records[4].length, 1);
    assert.match(records[4][0], /clockwise.*90 = top points right/);
    assert.deepEqual(records.slice(5), [
        ['105', '0', '345'], ['-', '15', '180'], [''],
        ['LEGEND'], ['Code', 'Name', 'Color'], ['A', 'Plain', '#0102FF'], ['B', 'Jever, "Fun"\nalt', '#0102FF']
    ]);
});

test('caps added to the library after generating are not in the legend', () => {
    const csv = mosaicToCSV([[cell('x', 0)]], codes, [...caps, beercap('new', 'New')]);
    assert.ok(!csv.includes('New') && !csv.includes('undefined'));
});

test('names survive the round trip', () => {
    for (const name of ['Beck\'s', 'a,b', '"', '""', 'say "hi"', 'x\r\ny', 'Größe 0,5', 'A-B = C+D @ E', '', '1; 2']) {
        assert.deepEqual(parseCSV(`${csvField(name)},end`), [[name, 'end']]);
    }
});

test('no name starts a formula, whichever separator the spreadsheet uses', () => {
    const attack = '=HYPERLINK("http://x","y")';
    const names = [attack, '+1', '-1', '@SUM(1)', ' =1', '\t=1', '\r=1', '\n=1', '＝1', `a;${attack}`, `a; ${attack};`, 'a\t=1', 'a\n+1'];
    for (const name of names) {
        const line = csvField(name);
        const [[value]] = parseCSV(line);
        assert.equal(value.replaceAll("'", ''), name, 'only apostrophes are added');
        for (const field of [value, ...line.split(/[;\t\r\n]/)]) {
            assert.doesNotMatch(field, /^["\s]*[=+\-@＝＋－＠]/, JSON.stringify(name));
        }
    }
});

test('angles are worded as whole degrees clockwise', () => {
    assert.equal(describeAngle(105), 'turn 105° clockwise');
    assert.equal(describeAngle(7.5), 'turn 8° clockwise');
    assert.equal(describeAngle(-90), 'turn 270° clockwise');
    for (const upright of [0, 360, 359.9, undefined]) assert.equal(describeAngle(upright), '');
    assert.equal(wholeDegrees(-0.2), 0);
    assert.equal(hasTurnedCaps([[cell('x', 0)], [cell('x', 0), cell('y', 15)]]), true);
    assert.equal(hasTurnedCaps([[cell('x', 0), cell(null, undefined)]]), false);
});
