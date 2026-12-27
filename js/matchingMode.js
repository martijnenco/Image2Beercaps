// The "Matching" setting: what the mosaic is optimized for

import { buildColorCosts } from './gridGenerator.js';
import { buildLegibilityCosts, buildLegibilityPicture } from './legibility.js';

const STORAGE_MATCHING_KEY = 'beercap_matching';
const DEFAULT_MODE = 'readable';

const MODES = {
    readable: {
        buildCosts: buildLegibilityCosts,
        buildPicture: buildLegibilityPicture,
        description: 'Gets light and dark right first, so the picture is easier to recognize. Colors can be off.',
        resultNote: 'Optimized for a readable picture: light and dark first, so the color error can be higher than with "Closest colors"'
    },
    closest: {
        buildCosts: buildColorCosts,
        description: 'Gives every spot the closest cap color, for the lowest total color error.',
        resultNote: 'Global optimization applied - lowest total color error for your caps'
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
 * Restore the saved choice and save later changes
 */
export function initMatchingMode() {
    const description = document.getElementById('matching-description');
    const select = mode => { description.textContent = MODES[mode].description; };

    const saved = normalizeMatchingMode(localStorage.getItem(STORAGE_MATCHING_KEY));
    document.getElementById(`matching-${saved}`).checked = true;
    select(saved);

    document.querySelectorAll('input[name="matching"]').forEach(radio => {
        radio.addEventListener('change', () => {
            localStorage.setItem(STORAGE_MATCHING_KEY, radio.value);
            select(radio.value);
        });
    });
}

/**
 * The currently selected matching
 * @returns {{mode: string, options: Object, resultNote: string}} Mode, options for
 *     generateMosaicOptimized, and a line for the statistics
 */
export function getMatching() {
    const mode = normalizeMatchingMode(document.querySelector('input[name="matching"]:checked')?.value);
    const { buildCosts, buildPicture, resultNote } = MODES[mode];
    return { mode, options: { buildCosts, buildPicture }, resultNote };
}
