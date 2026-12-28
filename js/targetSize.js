// Target size of the mosaic: turns the size settings into a grid, and describes the result.
// Lengths are kept in mm; cm and inches are only used for input and display.

import { chooseGrid, mosaicSize } from './geometry.js';
import { calculateGridDimensions } from './gridGenerator.js';

export const UNITS = {
    cm: { mm: 10, decimals: 1 },
    in: { mm: 25.4, decimals: 2 }
};

// Usual outer diameter of a crown cap
export const DEFAULT_CAP_DIAMETER_MM = 32;
const MIN_CAP_DIAMETER_MM = 5;
const MAX_CAP_DIAMETER_MM = 500;

// Above this, the caps needed for a size are not counted exactly
const MAX_COUNTED_CAPS = 1e6;

// Absorbs floating point noise
const EPSILON = 1e-6;

/**
 * Size settings. Empty (null) limits don't limit; NaN marks input that is not a number.
 * @typedef {Object} SizeSettings
 * @property {string} mode - 'all' (use all caps), 'caps' (maxCaps) or 'length' (maxWidthMm, maxHeightMm)
 * @property {string} unit - 'cm' or 'in', for showing lengths in every mode
 * @property {number|null} maxCaps - Most caps to use
 * @property {number|null} maxWidthMm - Largest width
 * @property {number|null} maxHeightMm - Largest height
 * @property {number|null} capDiameterMm - Outer diameter of a cap
 */

/**
 * Read saved settings; anything missing or unusable gets its default
 * @param {string|null} json - Saved settings
 * @returns {SizeSettings} Settings
 */
export function parseSizeSettings(json) {
    let saved = null;
    try {
        saved = JSON.parse(json);
    } catch {
        // Unreadable settings count as none
    }
    const positive = value => (Number.isFinite(value) && value > 0 ? value : null);
    return {
        mode: ['all', 'caps', 'length'].includes(saved?.mode) ? saved.mode : 'all',
        unit: Object.hasOwn(UNITS, saved?.unit ?? '') ? saved.unit : 'cm',
        maxCaps: positive(saved?.maxCaps),
        maxWidthMm: positive(saved?.maxWidthMm),
        maxHeightMm: positive(saved?.maxHeightMm),
        capDiameterMm: positive(saved?.capDiameterMm) ?? DEFAULT_CAP_DIAMETER_MM
    };
}

/**
 * Convert a length in cm or inches to mm
 * @param {number} value - Length in the unit
 * @param {string} unit - 'cm' or 'in'
 * @returns {number} Length in mm
 */
export function toMm(value, unit) {
    return value * UNITS[unit].mm;
}

/**
 * Convert mm to cm or inches for display, rounded up so that a mosaic always fits in the size shown
 * @param {number} mm - Length in mm
 * @param {string} unit - 'cm' or 'in'
 * @returns {number} Length in the unit
 */
export function fromMm(mm, unit) {
    const factor = 10 ** UNITS[unit].decimals;
    return Math.ceil(mm / UNITS[unit].mm * factor - EPSILON) / factor;
}

/**
 * Work out the mosaic to build. Never exceeds the wanted size or the available caps.
 * @param {SizeSettings} settings - Size settings
 * @param {Object} source
 * @param {number} source.totalCaps - Caps in the library
 * @param {number} source.imageWidth - Image width in pixels
 * @param {number} source.imageHeight - Image height in pixels
 * @param {string} source.layout - 'square' or 'hex'
 * @returns {Object|null} null without an image or caps, {error} if the settings can't be used, else
 *     {dimensions: {width, height, totalCells, layout}, capDiameterMm, widthMm, heightMm, unit, totalCaps,
 *     spareCaps, shortfall}. shortfall is null, or {mode, needed} if the wanted size needs more caps than
 *     available (needed is Infinity if too many to count)
 */
export function planMosaic(settings, { totalCaps, imageWidth, imageHeight, layout }) {
    if (!(totalCaps >= 1 && imageWidth > 0 && imageHeight > 0)) return null;

    const { mode, unit, capDiameterMm } = settings;
    if (!(capDiameterMm >= MIN_CAP_DIAMETER_MM && capDiameterMm <= MAX_CAP_DIAMETER_MM)) {
        return { error: `Enter a cap diameter between ${MIN_CAP_DIAMETER_MM} and ${MAX_CAP_DIAMETER_MM} mm.` };
    }

    let dimensions = null;
    let shortfall = null;

    if (mode === 'caps' && settings.maxCaps !== null) {
        const wanted = Math.floor(settings.maxCaps);
        if (!(wanted >= 1)) return { error: 'Enter a number of caps of 1 or more.' };
        if (wanted > totalCaps) shortfall = { mode, needed: wanted };
        dimensions = calculateGridDimensions(Math.min(wanted, totalCaps), imageWidth, imageHeight, layout);
    } else if (mode === 'length' && (settings.maxWidthMm !== null || settings.maxHeightMm !== null)) {
        const maxWidth = (settings.maxWidthMm ?? Infinity) / capDiameterMm;
        const maxHeight = (settings.maxHeightMm ?? Infinity) / capDiameterMm;
        if (!(maxWidth > 0 && maxHeight > 0)) return { error: 'Enter a width or height above 0.' };

        const smallest = mosaicSize(1, 1, layout);
        if (maxWidth < smallest.width - EPSILON || maxHeight < smallest.height - EPSILON) {
            const size = formatSize(smallest.width * capDiameterMm, smallest.height * capDiameterMm, unit);
            return { error: `That is too small. The smallest possible mosaic is ${size}.` };
        }

        const aspectRatio = imageWidth / imageHeight;
        const height = Math.min(maxHeight, maxWidth / aspectRatio);
        let grid = null;
        let needed = Infinity;
        if (height * height * aspectRatio <= Math.max(MAX_COUNTED_CAPS, 2 * totalCaps)) {
            grid = chooseGrid(aspectRatio, layout, { maxWidth, maxHeight });
            needed = grid.cols * grid.rows;
        }
        if (needed > totalCaps) {
            shortfall = { mode, needed };
            grid = chooseGrid(aspectRatio, layout, { maxWidth, maxHeight, maxCaps: totalCaps });
        }
        dimensions = { width: grid.cols, height: grid.rows, totalCells: grid.cols * grid.rows, layout };
    } else {
        dimensions = calculateGridDimensions(totalCaps, imageWidth, imageHeight, layout);
    }

    const size = mosaicSize(dimensions.width, dimensions.height, layout);
    return {
        dimensions,
        capDiameterMm,
        widthMm: size.width * capDiameterMm,
        heightMm: size.height * capDiameterMm,
        unit,
        totalCaps,
        spareCaps: totalCaps - dimensions.totalCells,
        shortfall
    };
}

/**
 * Switch to another mode or unit. A size limit in use carries over between caps and lengths.
 * @param {SizeSettings} settings - Current settings
 * @param {string} choice - 'all', 'caps', 'cm' or 'in'
 * @param {Object|null} plan - Result of planMosaic for the current settings
 * @returns {SizeSettings} New settings
 */
export function switchSizeMode(settings, choice, plan) {
    const next = { ...settings };
    if (Object.hasOwn(UNITS, choice)) {
        next.mode = 'length';
        next.unit = choice;
    } else {
        next.mode = choice;
    }

    const limited = settings.mode === 'caps'
        ? settings.maxCaps !== null
        : settings.maxWidthMm !== null || settings.maxHeightMm !== null;
    if (!limited || !plan || plan.error) return next;

    // A limit beyond the library means all caps, so it becomes an empty limit
    if (settings.mode === 'caps' && next.mode === 'length') {
        next.maxWidthMm = plan.shortfall ? null : plan.widthMm;
        next.maxHeightMm = null;
    } else if (settings.mode === 'length' && next.mode === 'caps') {
        next.maxCaps = plan.shortfall ? null : plan.dimensions.totalCells;
    }
    return next;
}

/**
 * Text for a physical size
 * @param {number} widthMm - Width in mm
 * @param {number} heightMm - Height in mm
 * @param {string} unit - 'cm' or 'in'
 * @returns {string} For example '48 × 33.4 cm'
 */
export function formatSize(widthMm, heightMm, unit) {
    return `${fromMm(widthMm, unit)} × ${fromMm(heightMm, unit)} ${unit}`;
}

/**
 * Explain that the library is too small for the wanted size
 * @param {Object} plan - Result of planMosaic
 * @returns {string} Text, empty if there are enough caps
 */
export function describeShortfall({ shortfall, totalCaps }) {
    if (!shortfall) return '';
    const count = value => value.toLocaleString('en-US');
    const needed = shortfall.needed > MAX_COUNTED_CAPS
        ? `more than ${count(MAX_COUNTED_CAPS)}`
        : count(shortfall.needed);
    const wanted = shortfall.mode === 'caps' ? `You asked for ${needed} caps` : `That size needs ${needed} caps`;
    return `${wanted}, but your library has ${count(totalCaps)}. This is the largest mosaic that fits.`;
}
