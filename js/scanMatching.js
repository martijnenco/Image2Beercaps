// Finds the groups of a scan in the library, and lets the user decide where each one goes

import { describeCap, summarizeCap, SAME, UNSURE } from './capMatcher.js';
import { createBreather, matchLibrary } from './capGrouping.js';
import { BEERCAP_MAX_SIZE, rgbToHex } from './colorUtils.js';
import { escapeHtml } from './escapeHtml.js';

// Prepared library images from the last scan: image data URL -> result of summarizeCap, null if it can't be read
let prepared = new Map();

async function summarizeImage(imageData) {
    try {
        const img = new Image();
        img.src = imageData;
        await img.decode();
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        const size = Math.min(side, BEERCAP_MAX_SIZE);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
        return summarizeCap(describeCap(ctx.getImageData(0, 0, size, size)));
    } catch (error) {
        console.warn('Library image could not be compared:', error);
        return null;
    }
}

/**
 * Find the groups of a scan in the library
 * @param {Array<{id: number, descriptions: Array}>} clusters - From scanImage
 * @param {Array<{id: string, imageData: string}>} beercaps - The library
 * @returns {Promise<Map<number, {capId: string, sure: boolean}>>} By cluster id; new caps are left out
 */
export async function findInLibrary(clusters, beercaps) {
    const breathe = createBreather();
    const next = new Map();
    for (const { imageData } of beercaps) {
        if (!imageData || next.has(imageData)) continue;
        await breathe();
        next.set(imageData, prepared.get(imageData) ?? await summarizeImage(imageData));
    }
    prepared = next;

    const library = beercaps.map(({ id, imageData }) => ({ id, summary: next.get(imageData) })).filter(cap => cap.summary);
    const matches = await matchLibrary(clusters.map(cluster => cluster.descriptions), library);
    const found = new Map();
    matches.forEach((match, i) => {
        if (match?.result === SAME || match?.result === UNSURE) {
            found.set(clusters[i].id, { capId: match.id, sure: match.result === SAME });
        }
    });
    return found;
}

/**
 * Row with a scanned group next to the library cap it matches, and the choice where to add it
 * @param {{id: number, count: number, imageDataUrl: string}} cluster
 * @param {{id: string, name: string, imageData: string, color: Object}} cap - Library cap
 * @param {boolean} sure - Whether adding it to the library cap is preselected
 * @param {function(): void} onToggle - Called when the group is included or left out
 * @returns {HTMLElement}
 */
export function createMatchRow(cluster, cap, sure, onToggle) {
    const row = document.createElement('div');
    row.className = 'scan-match-row selected';
    row.dataset.clusterId = cluster.id;
    const name = escapeHtml(cap.name);
    const choice = `scan-choice-${cluster.id}`;
    row.innerHTML = `
        <label class="scan-match-scanned" title="Add this group">
            <input type="checkbox" class="scan-match-include" checked aria-label="Add this group (${cluster.count})">
            <img src="${cluster.imageDataUrl}" alt="Scanned cap" class="scan-match-image">
            <span class="scan-cluster-count">×${cluster.count}</span>
        </label>
        <img src="${escapeHtml(cap.imageData)}" alt="In library: ${name}" class="scan-match-image"
            style="background-color: ${rgbToHex(cap.color)}">
        <div class="scan-match-choice" role="radiogroup" aria-label="Where to add this group">
            <label title="Add to ${name}">
                <input type="radio" name="${choice}" value="existing" ${sure ? 'checked' : ''}>
                <span>Add to ${name}</span>
            </label>
            <label>
                <input type="radio" name="${choice}" value="new" ${sure ? '' : 'checked'}>
                <span>New cap</span>
            </label>
        </div>
    `;
    row.dataset.capId = cap.id;
    row.querySelector('.scan-match-include').addEventListener('change', (e) => {
        row.classList.toggle('selected', e.target.checked);
        row.querySelectorAll('[type="radio"]').forEach(radio => { radio.disabled = !e.target.checked; });
        onToggle();
    });
    return row;
}

/**
 * Where a selected scan result has to go
 * @param {HTMLElement} item - Result of createMatchRow, or the tile of a new cap
 * @returns {string|null} Id of the library cap to add it to, or null for a new cap
 */
export function chosenCapId(item) {
    return item.querySelector('[value="existing"]')?.checked ? item.dataset.capId : null;
}
