// The "Matching" setting: what the mosaic is optimized for

import { focusImportance } from './focusArea.js';
import { buildColorCosts } from './gridGenerator.js';
import { buildLegibilityCosts, buildLegibilityPicture } from './legibility.js';

const STORAGE_MATCHING_KEY = 'beercap_matching';
const DEFAULT_MODE = 'readable';
const STORAGE_DISTANCE_KEY = 'beercap_viewing_distance';
const DEFAULT_DISTANCE = 'away';

// Weights of the picture score (see PICTURE_WEIGHTS) by where the mosaic is seen from.
// From a distance, caps that are too dark and too light blend together, so mixing them gives the best
// tones. Close up the same mix looks like speckle: there, calm areas with sharp outlines are better.
export const DISTANCE_WEIGHTS = {
    close: { evenness: 0.5, neighbours: 0.4 },
    away: {}
};

const MODES = {
    readable: {
        buildCosts: buildLegibilityCosts,
        buildPicture: buildLegibilityPicture,
        costKind: 'oklab',
        description: 'Gets light and dark right first, so the picture is easier to recognize. Colors can be off.',
        resultNote: 'Optimized for a readable picture: light and dark first, so the color error can be higher than with "Closest colors"'
    },
    closest: {
        buildCosts: buildColorCosts,
        costKind: 'distance',
        description: 'Goes for the closest cap color in every spot, for a low total color error.',
        resultNote: 'Global optimization applied - lowest total color error for your caps',
        rotatedNote: 'Optimized for close colors and for artwork that fits, so the color error can be a little higher than without rotated caps'
    }
};

/**
 * Resolve a stored or selected value to a known matching mode
 * @param {string|null} value - 'readable', 'closest' or anything else
 * @returns {string} 'readable' or 'closest'
 */
export function normalizeMatchingMode(value) {
    return Object.hasOwn(MODES, value ?? '') ? value : DEFAULT_MODE;
}

/**
 * Resolve a stored or selected value to a known viewing distance
 * @param {string|null} value - 'close', 'away' or anything else
 * @returns {string} 'close' or 'away'
 */
export function normalizeViewingDistance(value) {
    return Object.hasOwn(DISTANCE_WEIGHTS, value ?? '') ? value : DEFAULT_DISTANCE;
}

/**
 * Restore the saved choices and save later changes
 */
export function initMatchingMode() {
    const description = document.getElementById('matching-description');
    const select = mode => {
        description.textContent = MODES[mode].description;
        // Settings that only change the readable picture
        document.querySelectorAll('.readable-only').forEach(element => {
            element.classList.toggle('hidden', mode !== 'readable');
        });
    };

    const saved = normalizeMatchingMode(localStorage.getItem(STORAGE_MATCHING_KEY));
    document.getElementById(`matching-${saved}`).checked = true;
    select(saved);

    document.querySelectorAll('input[name="matching"]').forEach(radio => {
        radio.addEventListener('change', () => {
            localStorage.setItem(STORAGE_MATCHING_KEY, radio.value);
            select(radio.value);
        });
    });

    const distance = normalizeViewingDistance(localStorage.getItem(STORAGE_DISTANCE_KEY));
    document.getElementById(`distance-${distance}`).checked = true;
    document.querySelectorAll('input[name="distance"]').forEach(radio => {
        radio.addEventListener('change', () => localStorage.setItem(STORAGE_DISTANCE_KEY, radio.value));
    });
}

/**
 * Add the viewing distance and the important area to what a mosaic should look like
 * @param {Function} buildPicture - See generateMosaicOptimized
 * @param {string} distance - Key of DISTANCE_WEIGHTS
 * @param {Object|null} focus - Important area {box, imageWidth, imageHeight}, see focusImportance
 * @returns {Function} buildPicture option for generateMosaicOptimized
 */
export function withPictureSettings(buildPicture, distance, focus) {
    return async (cells, beercaps, gridDimensions) => ({
        ...await buildPicture(cells, beercaps, gridDimensions),
        weights: DISTANCE_WEIGHTS[distance],
        importance: focus && focusImportance(focus.box, gridDimensions, focus.imageWidth, focus.imageHeight)
    });
}

/**
 * The currently selected matching
 * @param {boolean} rotateCaps - Whether caps are rotated
 * @param {Object|null} [focus] - Important area {box, imageWidth, imageHeight}, see focusImportance
 * @returns {{mode: string, distance: string, options: Object, resultNote: string}} Mode, viewing
 *     distance, options for generateMosaicOptimized, and a line for the statistics
 */
export function getMatching(rotateCaps, focus = null) {
    const mode = normalizeMatchingMode(document.querySelector('input[name="matching"]:checked')?.value);
    const { buildCosts, buildPicture, costKind, resultNote, rotatedNote = resultNote } = MODES[mode];
    const distance = normalizeViewingDistance(document.querySelector('input[name="distance"]:checked')?.value);
    return {
        mode,
        distance,
        options: {
            buildCosts,
            buildPicture: buildPicture && withPictureSettings(buildPicture, distance, focus),
            costKind,
            rotateCaps
        },
        resultNote: rotateCaps ? rotatedNote : resultNote
    };
}
