// Merge, separate and split caps of the library, and find duplicates

import { getBeercaps, saveBeercaps, generateId } from './storage.js';
import {
    capIds, changeSinceMerge, isMerged, markNotSame, mergeCaps, originalsOf, separateCap, splitCap, suggestMain,
    undoMerge, unmarkNotSame
} from './capMerging.js';
import { comparePictures, groupDuplicates } from './libraryDuplicates.js';
import { prepareImages } from './scanMatching.js';
import { createCropper } from './cropperUI.js';
import { extractAverageColor } from './colorUtils.js';
import { escapeHtml } from './escapeHtml.js';

const UNDO_TIME = 30000;

const byId = (id) => document.getElementById(id);
const countOf = (cap) => cap.quantity || 0;
const count = (number) => `${number} ${number === 1 ? 'cap' : 'caps'}`;

/**
 * Connect the merge controls of the library
 * @param {function(): void} onLibraryChanged - Called after caps were merged, separated or split
 * @returns {{update: function(): void}} update has to be called each time the library was shown again
 */
export function setupLibraryMerge(onLibraryChanged) {
    const list = byId('beercap-list');
    const openBtn = byId('merge-library-btn');
    const bar = byId('merge-bar');
    const mergeBtn = byId('merge-selected-btn');
    const splitBtn = byId('split-selected-btn');
    const dialog = createDialog();
    const undo = createUndoBar(dialog);
    const compared = new Map(); // Results of comparePictures, kept while the page is open
    const selected = new Set();
    let selecting = false;

    const findCap = (id) => getBeercaps().find(cap => cap.id === id);

    /** Change the library with one of the functions of capMerging.js. Returns whether that was possible. */
    function change(edit) {
        const done = edit(getBeercaps()) !== null;
        if (done) saveBeercaps(caps => edit(caps) ?? caps);
        else alert('This did not work because the library has changed. Please try again.');
        onLibraryChanged();
        return done;
    }

    function merge(ids, options) {
        const before = getBeercaps();
        const mainId = options.mainId;
        if (!change(caps => mergeCaps(caps, ids, options))) return false;
        undo.show(`Merged ${ids.length} caps into one.`, () => change(caps => undoMerge(caps, mainId, before)));
        return true;
    }

    function setSelecting(on) {
        selecting = on;
        selected.clear();
        update();
    }

    function update() {
        const caps = getBeercaps();
        if (!caps.length) selecting = false;
        const hadFocus = bar.contains(document.activeElement);
        openBtn.classList.toggle('hidden', !caps.length);
        openBtn.setAttribute('aria-expanded', selecting);
        bar.classList.toggle('hidden', !selecting);
        if (hadFocus && !selecting) openBtn.focus();
        list.classList.toggle('selecting', selecting);

        const byCapId = new Map(caps.map(cap => [cap.id, cap]));
        selected.forEach(id => { if (!byCapId.has(id)) selected.delete(id); });
        list.querySelectorAll('.beercap-item').forEach(item => {
            const { id } = item.dataset;
            item.querySelector('.beercap-quantity').inert = selecting;
            let box = item.querySelector('.beercap-select');
            if (!selecting) {
                box?.remove();
                return;
            }
            if (!box) {
                box = document.createElement('input');
                box.type = 'checkbox';
                box.className = 'beercap-select';
                box.setAttribute('aria-label', `Select ${byCapId.get(id)?.name}`);
                item.prepend(box);
            }
            box.checked = selected.has(id);
        });

        const only = selected.size === 1 ? byCapId.get([...selected][0]) : null;
        mergeBtn.disabled = selected.size < 2;
        mergeBtn.textContent = selected.size < 2 ? 'Merge' : `Merge ${selected.size}`;
        splitBtn.disabled = !only || (!isMerged(only) && countOf(only) < 2);
        byId('find-duplicates-btn').disabled = caps.length < 2;
    }

    openBtn.addEventListener('click', () => setSelecting(!selecting));
    byId('merge-done-btn').addEventListener('click', () => setSelecting(false));
    // A click anywhere on a cap selects it, instead of e.g. editing its name
    list.addEventListener('click', (e) => {
        const item = selecting && e.target.closest('.beercap-item');
        if (!item) return;
        e.stopPropagation();
        const { id } = item.dataset;
        if (!selected.delete(id)) selected.add(id);
        update();
    }, true);
    list.addEventListener('click', (e) => {
        const badge = e.target.closest('.merged-badge');
        if (badge) openSeparate(findCap(badge.dataset.id));
    });

    mergeBtn.addEventListener('click', openMerge);
    splitBtn.addEventListener('click', () => {
        const cap = findCap([...selected][0]);
        if (cap && isMerged(cap)) openSeparate(cap);
        else if (cap) openSplit(cap);
    });
    byId('find-duplicates-btn').addEventListener('click', openDuplicates);

    function openMerge() {
        const caps = getBeercaps().filter(cap => selected.has(cap.id));
        if (caps.length < 2) return;
        const main = suggestMain(caps);
        const total = caps.reduce((sum, cap) => sum + countOf(cap), 0);
        const body = dialog.open(`Merge ${caps.length} Caps`, 'Merge', () => {
            const mainId = chosenMain(body);
            if (merge(caps.map(cap => cap.id), { mainId, name: nameInput.value })) setSelecting(false);
            dialog.close();
        });
        body.innerHTML = `
            <p class="merge-text">They become one entry with ${count(total)}. You can separate them again later.</p>
            <p class="form-label">Picture</p>
            ${tiles(caps, main, 'merge-main')}
            <label for="merge-name" class="form-label">Name</label>
            <input type="text" id="merge-name" class="form-input" value="${escapeHtml(main.name)}">
        `;
        const nameInput = body.querySelector('#merge-name');
        let named = false; // Then the name no longer follows the picture
        nameInput.addEventListener('input', () => { named = true; });
        body.addEventListener('change', (e) => {
            if (e.target.type === 'radio' && !named) nameInput.value = caps.find(cap => cap.id === e.target.value).name;
        });
        dialog.focus();
    }

    function openSeparate(cap) {
        if (!cap) return;
        const originals = originalsOf(cap);
        const [main, ...others] = originals;
        const canStay = originals.length > 2;
        const added = changeSinceMerge(cap);
        const total = countOf(cap);
        const changed = added > 0
            ? ` ${count(added)} ${added === 1 ? 'was' : 'were'} added since they were merged and counted to "${main.name}".`
            : added < 0 ? ` ${count(-added)} ${added === -1 ? 'was' : 'were'} removed since they were merged.` : '';

        const body = dialog.open('Separate Caps', 'Separate', () => {
            const quantities = Object.fromEntries(others.map(({ id }, i) => [id, readQuantity(inputs[i + 1])]));
            const take = canStay ? originals.filter((_, i) => boxes[i].checked).map(part => part.id) : undefined;
            if (change(caps => separateCap(caps, cap.id, { take, quantities }))) {
                undo.hide();
                setSelecting(false);
            }
            dialog.close();
        });
        body.innerHTML = `
            <p class="merge-text">${canStay ? 'Choose the caps to take out. The others stay merged.' : 'Both become their own entry again.'}
                ${escapeHtml(changed)}</p>
            ${originals.map((part, i) => `
                <div class="separate-row">
                    <label>
                        ${canStay ? '<input type="checkbox" checked>' : ''}
                        <img src="${escapeHtml(part.imageData)}" alt="" class="beercap-thumbnail">
                        <span class="cap-tile-name">${escapeHtml(part.name)}</span>
                    </label>
                    <input type="number" class="qty-input" min="0" max="${total}" step="1" value="${part.quantity}"
                        ${i ? '' : 'readonly tabindex="-1"'} aria-label="Quantity of ${escapeHtml(part.name)}">
                </div>
            `).join('')}
            <p class="merge-text separate-note" role="status"></p>
        `;
        const inputs = [...body.querySelectorAll('.qty-input')];
        const boxes = [...body.querySelectorAll('[type="checkbox"]')];
        const note = body.querySelector('.separate-note');
        const check = () => {
            const amounts = inputs.slice(1).map(readQuantity);
            const rest = total - amounts.reduce((sum, amount) => sum + amount, 0);
            const valid = rest >= 0; // NaN if a number is missing
            inputs[0].value = valid ? rest : '';
            note.classList.toggle('problem', !valid);
            note.textContent = valid ? `Together ${count(total)}. If you change a number, "${main.name}" gets the rest.`
                : `The numbers have to be whole and together at most ${total}.`;
            dialog.allow(valid && (!canStay || boxes.some(box => box.checked)));
        };
        body.addEventListener('input', check);
        check();
        dialog.focus();
    }

    function openSplit(cap) {
        const total = countOf(cap);
        const body = dialog.open('Split Cap', 'Split', async () => {
            const quantity = readQuantity(amount);
            const other = { id: generateId(), name: body.querySelector('#split-name').value.trim() || `${cap.name} (2)` };
            if (photo.files[0]) {
                dialog.allow(false);
                try {
                    other.imageData = await cropper.crop();
                    other.color = await extractAverageColor(other.imageData);
                    other.centred = true;
                } catch (error) {
                    console.error('Error reading the picture:', error);
                    alert('This picture could not be used. Please choose another one.');
                    dialog.allow(true);
                    return;
                }
            }
            if (!dialog.shows(body)) return; // Closed meanwhile
            if (change(caps => splitCap(caps, cap.id, quantity, other))) {
                undo.hide();
                setSelecting(false);
            }
            dialog.close();
        });
        body.innerHTML = `
            <div class="separate-row">
                <img src="${escapeHtml(cap.imageData)}" alt="" class="beercap-thumbnail">
                <span class="cap-tile-name">${escapeHtml(cap.name)}</span>
            </div>
            <div class="form-group">
                <label for="split-quantity" class="form-label">How many of the ${total} are another cap?</label>
                <input type="number" id="split-quantity" class="form-input" min="1" max="${total - 1}" step="1" value="1">
            </div>
            <div class="form-group">
                <label for="split-name" class="form-label">Name of the other cap</label>
                <input type="text" id="split-name" class="form-input" value="${escapeHtml(`${cap.name} (2)`)}">
            </div>
            <div class="form-group">
                <span class="form-label">Its picture (optional)</span>
                <div class="file-input-wrapper">
                    <input type="file" id="split-photo" accept="image/*">
                    <label for="split-photo" class="file-input-label">📷 Choose another picture</label>
                </div>
            </div>
            <div class="split-cropper"></div>
        `;
        const amount = body.querySelector('#split-quantity');
        const photo = body.querySelector('#split-photo');
        const cropper = createCropper(body.querySelector('.split-cropper'));
        photo.addEventListener('change', () => photo.files[0] ? cropper.load(photo.files[0]) : cropper.reset());
        amount.addEventListener('input', () => {
            const quantity = readQuantity(amount);
            dialog.allow(quantity >= 1 && quantity < total);
        });
        dialog.focus();
    }

    async function openDuplicates() {
        const body = dialog.open('Find Duplicates', null);
        body.innerHTML = '<p class="merge-text" role="status">Comparing the pictures…</p><div class="duplicate-groups"></div>';
        dialog.focus();
        const status = body.querySelector('.merge-text');
        const groups = body.querySelector('.duplicate-groups');

        const caps = getBeercaps();
        try {
            const originals = caps.flatMap(cap => originalsOf(cap).map(({ id, imageData }) => ({ id, capId: cap.id, imageData })));
            const summaries = await prepareImages(originals.map(({ imageData }) => imageData));
            const pictures = originals.map(({ imageData, ...picture }) => ({ ...picture, summary: summaries.get(imageData) }))
                .filter(({ summary }) => summary);
            await comparePictures(pictures, compared, {
                onProgress: (part) => { status.textContent = `Comparing the pictures… ${Math.round(part * 100)}%`; },
                isCancelled: () => !dialog.shows(body)
            });
        } catch (error) {
            console.error('Error comparing the library:', error);
            status.textContent = 'The pictures could not be compared.';
            return;
        }
        if (dialog.shows(body)) showGroups();

        function showGroups() {
            const caps = getBeercaps();
            const duplicates = groupDuplicates(caps, compared);
            status.textContent = duplicates.length
                ? 'Choose the picture to keep. You can separate merged caps again later.'
                : 'No duplicates found.';
            groups.replaceChildren(...duplicates.map(({ ids, sure }, i) =>
                createGroup(ids.map(id => caps.find(cap => cap.id === id)), sure, `duplicate-main-${i}`)));
        }

        function createGroup(caps, sure, name) {
            const group = document.createElement('section');
            group.className = 'duplicate-group';
            const canLeaveOut = caps.length > 2;
            group.innerHTML = `
                <h4 class="${sure ? '' : 'unsure'}">${sure ? 'Looks the same' : 'Maybe the same'}</h4>
                ${tiles(caps, suggestMain(caps), name, canLeaveOut)}
                <div class="duplicate-actions">
                    <button type="button" class="btn btn-primary btn-sm">Merge</button>
                    <button type="button" class="btn btn-secondary btn-sm">Not the same</button>
                </div>
            `;
            const [mergeGroup, differ] = group.querySelectorAll('.duplicate-actions button');
            const ids = caps.map(cap => cap.id);
            const included = () => canLeaveOut
                ? [...group.querySelectorAll('.cap-tile-include input:checked')].map(box => box.value) : ids;

            group.addEventListener('change', () => {
                const chosen = included();
                group.querySelectorAll('.cap-tile').forEach(tile => {
                    const radio = tile.querySelector('[type="radio"]');
                    const isIn = chosen.includes(radio.value);
                    tile.classList.toggle('left-out', !isIn);
                    radio.disabled = !isIn;
                    if (!isIn) radio.checked = false;
                });
                if (chosen.length && !chosenMain(group)) {
                    const main = suggestMain(caps.filter(cap => chosen.includes(cap.id)));
                    [...group.querySelectorAll('[type="radio"]')].find(radio => radio.value === main.id).checked = true;
                }
                mergeGroup.disabled = chosen.length < 2;
                mergeGroup.textContent = chosen.length < ids.length && chosen.length > 1 ? `Merge ${chosen.length}` : 'Merge';
            });
            mergeGroup.addEventListener('click', () => {
                const chosen = included();
                const mainId = chosenMain(group);
                const leftOut = ids.filter(id => !chosen.includes(id));
                const before = getBeercaps();
                // What was left out is another cap than the merged one
                const edit = (caps) => {
                    const marked = leftOut.reduce((list, id) => markNotSame(list, [mainId, id]), caps);
                    return mergeCaps(marked, chosen, { mainId });
                };
                if (change(edit)) {
                    undo.show(`Merged ${chosen.length} caps into one.`, () => change(caps => {
                        const undone = undoMerge(caps, mainId, before);
                        return undone && leftOut.reduce((list, id) => unmarkNotSame(list, [mainId, id]), undone);
                    }), showGroups);
                }
                next();
            });
            differ.addEventListener('click', () => {
                change(caps => markNotSame(caps, ids));
                undo.show('Marked as not the same.', () => change(caps => unmarkNotSame(caps, ids)), showGroups);
                next();
            });
            return group;
        }

        /** Show the rest and go on there with the keyboard */
        function next() {
            showGroups();
            (groups.querySelector('.duplicate-actions button') ?? byId('merge-modal-cancel')).focus();
        }
    }

    return { update };
}

function readQuantity(input) {
    return /^\d+$/.test(input.value.trim()) ? Number(input.value) : NaN;
}

/** Pictures of caps to choose one from, and optionally which ones to use at all */
function tiles(caps, main, name, canLeaveOut = false) {
    return `<div class="cap-tiles" role="radiogroup" aria-label="Picture to keep">${caps.map(cap => {
        const id = escapeHtml(cap.id);
        const label = escapeHtml(cap.name);
        return `
            <div class="cap-tile">
                <label title="${label}">
                    <input type="radio" name="${name}" value="${id}" ${cap === main ? 'checked' : ''}>
                    <img src="${escapeHtml(cap.imageData)}" alt="">
                    <span class="cap-tile-name">${label}</span>
                    <span class="cap-tile-count">×${countOf(cap)}</span>
                </label>
                ${canLeaveOut ? `
                <label class="cap-tile-include">
                    <input type="checkbox" value="${id}" checked aria-label="${label} is the same cap"> same
                </label>` : ''}
            </div>`;
    }).join('')}</div>`;
}

const chosenMain = (container) => container.querySelector('.cap-tile [type="radio"]:checked')?.value;

/** The one window for all of this. Its content is replaced each time it opens. */
function createDialog() {
    const modal = byId('merge-modal');
    const confirmBtn = byId('merge-modal-confirm');
    const cancelBtn = byId('merge-modal-cancel');
    let body = null;
    let onConfirm = null;
    let returnTo = null;
    let onToggle = () => {};

    /** Keep the keyboard and screen readers in the window */
    function blockPage(blocked) {
        [...document.body.children].forEach(element => {
            if (element !== modal && element.tagName !== 'SCRIPT') element.inert = blocked;
        });
    }

    function close() {
        if (!body) return;
        body = null;
        modal.classList.remove('active');
        onToggle(false);
        blockPage(false);
        const target = returnTo?.isConnected && returnTo.offsetParent ? returnTo : byId('merge-library-btn');
        target.focus();
    }

    modal.querySelector('form').addEventListener('submit', (e) => {
        e.preventDefault();
        if (body && !confirmBtn.disabled) onConfirm?.();
    });
    byId('merge-modal-close').addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') close();
    });

    return {
        close,
        /** confirmLabel: null for a window that only has a Done button. Returns the empty body to fill. */
        open(title, confirmLabel, confirm = null) {
            returnTo = document.activeElement;
            byId('merge-modal-title').textContent = title;
            confirmBtn.textContent = confirmLabel ?? '';
            confirmBtn.classList.toggle('hidden', !confirmLabel);
            confirmBtn.disabled = !confirmLabel;
            cancelBtn.textContent = confirmLabel ? 'Cancel' : 'Done';
            onConfirm = confirm;
            // A new element, so that no listeners of the last window are left
            const old = byId('merge-modal-body');
            body = old.cloneNode(false);
            old.replaceWith(body);
            modal.classList.add('active');
            if (!confirmLabel) onToggle(true);
            blockPage(true);
            return body;
        },
        /** Put the keyboard into the window; works as soon as it is visible */
        focus() {
            const target = body.querySelector('input:checked, input:not([readonly])') ?? cancelBtn;
            requestAnimationFrame(() => requestAnimationFrame(() => target.focus()));
        },
        allow(allowed) { confirmBtn.disabled = !allowed; },
        /** Whether this body is still the one on the screen */
        shows: (content) => body === content,
        /** Called with whether a window with only a Done button is open */
        set onToggle(callback) { onToggle = callback; }
    };
}

/** Message with an Undo button: at the bottom of the page, or in the footer of the window for duplicates */
function createUndoBar(dialog) {
    const bar = byId('undo-bar');
    const home = bar.parentElement;
    const footer = byId('merge-modal-cancel').parentElement;
    let action = null;
    let after = null;
    let timer = 0;

    function hide() {
        clearTimeout(timer);
        action = null;
        bar.classList.add('hidden');
    }

    dialog.onToggle = (open) => {
        if (open) footer.prepend(bar);
        else {
            home.append(bar);
            after = null; // Only for the window
        }
    };
    byId('undo-close').addEventListener('click', hide);
    byId('undo-btn').addEventListener('click', () => {
        const run = action;
        const refresh = after;
        hide();
        run?.();
        refresh?.();
        (refresh ? byId('merge-modal-cancel') : byId('merge-library-btn')).focus();
    });

    return {
        hide,
        /** undo: takes the change back; onUndone: called after that while the window is still open */
        show(text, undo, onUndone = null) {
            clearTimeout(timer);
            timer = setTimeout(hide, UNDO_TIME);
            action = undo;
            after = onUndone;
            byId('undo-text').textContent = text;
            bar.classList.remove('hidden');
        }
    };
}
