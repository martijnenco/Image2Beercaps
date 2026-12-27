// Builds the CSV file: code grid, angle grid (only if caps are turned) and legend

import { rgbToHex } from './colorUtils.js';
import { gridToCSV } from './gridGenerator.js';
import { hasTurnedCaps, wholeDegrees } from './angleMarks.js';

const ANGLES_NOTE = 'Degrees to turn each cap clockwise from its picture in the legend of the app: ' +
    '0 = as pictured, 90 = top points right, 180 = top points down, 270 = top points left';

/**
 * Text as one CSV field that no spreadsheet runs as a formula
 * @param {*} text
 * @returns {string} Field, quoted where needed
 */
export function csvField(text) {
    // An apostrophe turns a formula into text. Spreadsheets that split at semicolons or tabs
    // ignore our quotes, so a formula must not follow one of those either.
    const safe = String(text ?? '')
        .replace(/([;\t\r\n])(?=\s*[=+\-@＝＋－＠])/g, "$1'")
        .replace(/^(?=\s*[=+\-@＝＋－＠])/, "'");
    return /[",;\t\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Whole degrees per cell, laid out like the code grid
 * @param {Array} grid - 2D grid of beercap assignments
 * @param {Map} codes - Beercap ID to code mapping
 * @returns {string} CSV rows; "-" for empty cells
 */
export function anglesToCSV(grid, codes) {
    return grid.map(row =>
        row.map(cell => codes.has(cell.beercapId) ? wholeDegrees(cell.angle) : '-').join(',')
    ).join('\n');
}

/**
 * Complete CSV file of a mosaic
 * @param {Array} grid - 2D grid of beercap assignments
 * @param {Map} codes - Beercap ID to code mapping
 * @param {Array} beercaps - Beercaps for the legend; those without a code are left out
 * @returns {string} CSV text
 */
export function mosaicToCSV(grid, codes, beercaps) {
    const angles = hasTurnedCaps(grid)
        ? `\n\nANGLES\n${csvField(ANGLES_NOTE)}\n${anglesToCSV(grid, codes)}`
        : '';
    const legend = beercaps.filter(b => codes.has(b.id))
        .map(b => [codes.get(b.id), b.name, rgbToHex(b.color)].map(csvField).join(','));
    return `${gridToCSV(grid, codes)}${angles}\n\n${['LEGEND', 'Code,Name,Color', ...legend].join('\n')}`;
}
