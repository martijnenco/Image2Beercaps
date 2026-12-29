// The scan window: photos in, groups of equal caps out. The state is in scanSession.js, the work in photoScan.js.

import { groupCaps, suggestMerges } from './capGrouping.js';
import { coarseDistance } from './capMatcher.js';
import { rgbToHex } from './colorUtils.js';
import { openPhoto, releasePhoto } from './photoReader.js';
import { createPhotoScan } from './photoScan.js';
import { destinationOf, findInLibrary } from './scanMatching.js';
import { findScannedPhoto, forgetScannedPhotos, getScannedPhotos, rememberScannedPhotos } from './scannedPhotos.js';
import { captureFrame, startCamera, stopCamera, stopDetector } from './scanner.js';
import { renderGroupView } from './scanGroupView.js';
import { capImage, capTile, el, photoWithCaps, plural, similarTogether } from './scanParts.js';
import { reasonNotCounted, renderPhotoView } from './scanPhotoView.js';
import { addBeercap, generateId, getBeercaps, updateBeercap, whenSaved } from './storage.js';

// Questions and messages shown before "Show all"
const FEW_QUESTIONS = 4;
const FEW_NOTICES = 3;

const $ = (id) => document.getElementById(id);
const toggle = (id, visible) => $(id).classList.toggle('hidden', !visible);
const lookDifferent = (a, b) => coarseDistance(a.summary, b.summary);

/**
 * Connect the scan window
 * @param {function(): void} onLibraryChanged - Called after caps were added to the library
 * @returns {function(): void} Opens the window
 */
export function setupScanWindow(onLibraryChanged) {
    const modal = $('scan-modal');
    const body = $('scan-body');
    let scan = null;
    let session = null;
    let views = []; // Opened on top of the overview
    let selected = new Set();
    let showAll = new Set(); // Lists the user has expanded
    let order = 'count';
    let cameraPhotos = 0;
    let scanned = [];
    let tiles = new Map(); // Drawn tiles by group, so that pictures don't flicker
    let drawPending = false;

    // ---------------------------------------------------------------- Starting and closing

    function start() {
        views = [];
        selected = new Set();
        showAll = new Set();
        tiles = new Map();
        cameraPhotos = 0;
        if (getBeercaps().length === 0) forgetScannedPhotos();
        scanned = getScannedPhotos();
        scan = createPhotoScan({
            openPhoto, groupCaps, suggestMerges, onChange: render,
            findInLibrary: (clusters) => findInLibrary(clusters, getBeercaps()),
            findKnown: (photo) => findScannedPhoto(scanned, photo)
        });
        session = scan.session;
        setStatus('');
        render();
    }

    function stop() {
        closeCamera();
        if (!scan) return;
        scan.close();
        stopDetector();
        session.allPhotoInfos().forEach(releasePhoto);
        scan = null;
        session = null;
    }

    const hasWork = () => session.photos().some(photo => photo.status !== 'failed');

    function close() {
        if (scan && hasWork() && !confirm('Close the scan? The caps are not in your library yet.')) return;
        stop();
        modal.classList.remove('active');
        $('scan-beercaps-btn').focus();
    }

    // ---------------------------------------------------------------- Photos in

    function addFiles(files) {
        if (files.length === 0) return;
        views = [];
        scan.addFiles(files);
    }

    async function openCamera() {
        toggle('scan-camera-area', true);
        toggle('scan-photo-area', false);
        try {
            const video = $('scan-video');
            await startCamera(video);
            if (!scan || $('scan-camera-area').classList.contains('hidden')) stopCamera(video);
        } catch {
            closeCamera();
            alert('Could not access camera. Please check permissions.');
        }
    }

    function closeCamera() {
        stopCamera($('scan-video'));
        toggle('scan-camera-area', false);
        if (session) render();
    }

    function takePhoto() {
        const video = $('scan-video');
        if (!video.srcObject || !video.videoWidth) return;
        const current = scan;
        captureFrame(video).toBlob((blob) => {
            if (!blob || scan !== current) return;
            cameraPhotos++;
            addFiles([new File([blob], `Camera photo ${cameraPhotos}`, { type: blob.type })]);
            setStatus(`Took photo ${cameraPhotos}.`);
        }, 'image/jpeg', 0.95);
    }

    // ---------------------------------------------------------------- What the views use

    function setStatus(text) {
        $('scan-status').textContent = text;
    }

    const ui = {
        get session() { return session; },
        get scan() { return scan; },
        /** Change the session */
        act(change, message) {
            change();
            setStatus(message);
            scan.update();
        },
        render: () => render(),
        /** Open a view on top, or replace the one on top */
        open(view) {
            if (views.length) views[views.length - 1].scroll = body.scrollTop;
            else views.scroll = body.scrollTop;
            views.push(view);
            render();
            body.scrollTop = 0;
            $('scan-back').focus();
        },
        show(view) {
            views[views.length - 1] = view;
            render();
        },
        back() {
            views.pop();
            render();
            body.scrollTop = (views.length ? views[views.length - 1].scroll : views.scroll) ?? 0;
        },
        /** Let the user choose a group @param {{title, picture, except: Array<string>, onPick}} options */
        pickGroup(options) {
            ui.open({ type: 'pick', ...options });
        }
    };

    function renderPicker({ title, picture, except, onPick }) {
        const groups = session.groups().filter(({ id }) => !except.includes(id))
            .map(group => ({ group, distance: lookDifferent(group.picture, picture) })).sort((p, q) => p.distance - q.distance);
        return {
            title,
            content: [
                el('div', { class: 'scan-group-head' }, capImage(picture),
                    el('p', { class: 'scan-hint' }, 'The most similar caps come first. You can undo this.')),
                el('div', { class: 'scan-tiles' }, ...groups.map(({ group }) => capTile({
                    key: group.id, cap: group.picture, label: `Choose this cap (${group.count} found)`, lines: [`${group.count}×`],
                    onOpen: () => {
                        views.pop();
                        onPick(group.id);
                    }
                })))
            ]
        };
    }

    // ---------------------------------------------------------------- Drawing

    /** Draw once per frame, however many changes there are */
    function render() {
        if (drawPending) return;
        drawPending = true;
        queueMicrotask(() => {
            drawPending = false;
            if (session) draw();
        });
    }

    const viewTypes = { group: renderGroupView, photo: renderPhotoView, pick: (_, view) => renderPicker(view) };

    function draw() {
        const focused = document.activeElement?.dataset?.key;
        let drawn = null;
        while (views.length && !(drawn = viewTypes[views[views.length - 1].type](ui, views[views.length - 1]))) views.pop();

        toggle('scan-back', drawn);
        toggle('scan-overview', !drawn);
        toggle('scan-detail', drawn);
        $('scan-title').textContent = drawn?.title ?? 'Scan Beercaps';
        if (drawn) $('scan-detail').replaceChildren(...drawn.content);
        else drawOverview();
        const bar = drawn ? drawn.bar : selectionBar();
        toggle('scan-selection', bar);
        $('scan-selection').replaceChildren(...bar ?? []);
        drawFooter(Boolean(drawn));

        if (focused && document.activeElement?.dataset?.key !== focused) {
            modal.querySelector(`[data-key="${CSS.escape(focused)}"]:not(:disabled)`)?.focus({ preventScroll: true });
        }
    }

    function drawOverview() {
        const photos = session.photos();
        const camera = !$('scan-camera-area').classList.contains('hidden');
        modal.classList.toggle('empty', photos.length === 0);
        toggle('scan-photo-area', photos.length === 0 && !camera);
        toggle('scan-photos-section', photos.length > 0);
        drawProgress();
        drawPhotos(photos);
        drawNotices(photos);
        drawQuestions();
        drawGroups();
    }

    function drawProgress() {
        const activity = scan.activity();
        toggle('scan-progress', activity);
        if (!activity) return;
        const { type, photo, step, steps, percent = 100 } = activity;
        const texts = {
            reading: `Reading photo ${step} of ${steps}${photo ? `: ${photo.name}` : ''}`,
            sorting: 'Sorting the caps: same ones together…',
            comparing: 'Comparing with your library…'
        };
        $('scan-progress-text').textContent = texts[type];
        $('scan-progress-fill').style.width = `${type === 'reading' ? 100 * (step - 0.5) / steps : percent}%`;
        $('scan-progress-fill').classList.toggle('working', type !== 'reading');
        toggle('scan-stop-btn', type === 'reading' && steps > step);
    }

    const statusTexts = { waiting: 'Waiting', reading: 'Reading…', skipped: 'Not counted', failed: 'Not readable' };

    function drawPhotos(photos) {
        const counted = photos.filter(photo => photo.counted && photo.status === 'done');
        $('scan-photos-title').textContent = photos.length === 1 ? 'Photo' : `Photos (${photos.length})`;
        $('scan-photos').classList.toggle('single', photos.length === 1);
        // Once there are caps to look at, one row of photos is enough
        const isShort = photos.length > 4 && session.totals().groups > 0 && !showAll.has('photos');
        $('scan-photos').classList.toggle('row', isShort);
        toggle('scan-all-photos-btn', isShort);
        $('scan-photos').replaceChildren(...photos.map(photo => {
            const isCounted = photo.counted || photo.status === 'waiting' || photo.status === 'reading';
            const status = photo.status === 'done' ? (photo.counted ? plural(photo.caps.length, 'cap') : 'Not counted')
                : statusTexts[photo.status];
            const picture = photo.thumb
                ? photoWithCaps({ ...photo, preview: photo.thumb, name: '' }, { styleOf: () => '' })
                : el('div', { class: 'scan-photo-frame empty' }, photo.status === 'failed' ? '⚠️' : '🖼️');
            return el('div', { class: `scan-photo ${photo.status}${isCounted ? '' : ' uncounted'}` },
                el('button', {
                    class: 'scan-photo-open', title: `Open ${photo.name}`, 'data-key': `photo-${photo.id}`,
                    disabled: !photo.thumb, onclick: () => ui.open({ type: 'photo', id: photo.id, capId: null })
                }, picture, el('span', { class: 'scan-ellipsis' }, photo.name), el('span', { class: 'scan-photo-status' }, status)),
                photo.status !== 'reading' && el('button', {
                    class: 'scan-photo-remove', 'aria-label': `Remove ${photo.name}`, title: 'Remove this photo',
                    onclick: () => ui.act(() => session.removePhoto(photo.id), `Removed ${photo.name}.`)
                }, '×'));
        }));
        $('scan-photos-hint').textContent = counted.length === 0 ? ''
            : photos.length === 1 ? 'Caps missed or circles off? Open the photo to check it.'
                : 'Open a photo to check which caps were found in it.';
    }

    function drawNotices(photos) {
        const notices = [];
        const failed = photos.filter(photo => photo.status === 'failed');
        if (failed.length) {
            const names = failed.slice(0, 3).map(photo => photo.name).join(', ') + (failed.length > 3 ? ` and ${failed.length - 3} more` : '');
            notices.push(el('div', { class: 'scan-notice error' },
                el('span', {}, `Could not read ${names}. Try JPEG or PNG.`),
                el('button', {
                    class: 'btn btn-secondary btn-sm', 'data-key': 'drop-failed',
                    onclick: () => {
                        failed.forEach(photo => session.dropPhoto(photo.id));
                        scan.update();
                    }
                }, 'OK')));
        }
        for (const photo of photos.filter(({ status, caps, counted }) => status === 'done' && counted && !caps.length)) {
            notices.push(el('div', { class: 'scan-notice' },
                el('span', {}, `No caps found in ${photo.name}. Set the cap size, or try a photo with better light and contrast.`),
                el('button', {
                    class: 'btn btn-secondary btn-sm', onclick: () => ui.open({ type: 'photo', id: photo.id, capId: null })
                }, 'Set cap size')));
        }
        // Those the user left out need no message
        const copies = photos.filter(photo => !photo.counted && photo.choice === null && ['skipped', 'done'].includes(photo.status));
        const list = showAll.has('notices') ? copies : copies.slice(0, FEW_NOTICES);
        for (const photo of list) {
            notices.push(el('div', { class: 'scan-notice' },
                el('img', { src: photo.thumb, alt: '', class: 'scan-notice-image' }),
                el('span', {}, el('strong', {}, `${photo.name} is not counted. `), `${reasonNotCounted(photo, session)}.`),
                el('button', {
                    class: 'btn btn-secondary btn-sm', 'data-key': `count-${photo.id}`,
                    onclick: () => ui.act(() => session.countPhoto(photo.id, true), `${photo.name} is counted.`)
                }, 'Count anyway')));
        }
        if (copies.length > list.length) notices.push(expander('notices', `Show all ${copies.length} photos that are not counted`));
        $('scan-notices').replaceChildren(...notices);
    }

    function expander(list, text) {
        return el('button', {
            class: 'btn btn-secondary btn-sm', 'data-key': `expand-${list}`,
            onclick: () => {
                showAll.add(list);
                render();
            }
        }, text);
    }

    function drawQuestions() {
        const pairs = session.suggestions();
        toggle('scan-questions', pairs.length > 0);
        const list = showAll.has('questions') ? pairs : pairs.slice(0, FEW_QUESTIONS);
        $('scan-questions').replaceChildren(
            el('div', { class: 'scan-section-head' }, el('h4', {}, `Same cap? (${pairs.length})`)),
            el('p', { class: 'scan-hint' }, 'These look alike, but the scanner is not sure. If you do not answer, they stay separate.'),
            // Keys by position: after an answer, the keyboard focus is on the next question
            el('div', { class: 'scan-questions-list' }, ...list.map(({ a, b }, index) => {
                const [one, other] = [session.group(a), session.group(b)];
                const side = (group) => capTile({
                    key: `question-${group.id}`, cap: group.picture, label: `Look at this cap (${group.count} found)`,
                    lines: [`${group.count}×`], onOpen: () => openGroup(group)
                });
                return el('div', { class: 'scan-question' },
                    el('div', { class: 'scan-question-caps' }, side(one), side(other)),
                    el('div', { class: 'scan-actions' },
                        el('button', {
                            class: 'btn btn-secondary btn-sm', 'data-key': `same-${index}`,
                            onclick: () => ui.act(() => session.merge([a, b]), 'Merged into one cap.')
                        }, '✓ Same'),
                        el('button', {
                            class: 'btn btn-secondary btn-sm', 'data-key': `different-${index}`,
                            onclick: () => ui.act(() => session.keepApart(a, b), 'They stay separate.')
                        }, '✗ Different')));
            })),
            pairs.length > list.length ? expander('questions', `Show all ${pairs.length}`) : '');
    }

    function openGroup(group) {
        ui.open({ type: 'group', id: group.id, capId: null, chosen: new Set() });
    }

    function drawGroups() {
        const beercaps = getBeercaps();
        let groups = session.groups();
        selected = new Set(groups.map(({ id }) => id).filter(id => selected.has(id)));
        if (order === 'similar' && groups.length > 2) {
            groups = similarTogether(groups, (a, b) => lookDifferent(a.picture, b.picture));
        }
        const sections = { unsure: [], new: [], existing: [] };
        const manyPhotos = session.totals().photos > 1;
        const kept = new Map();
        for (const group of groups) {
            const match = scan.matchOf(group);
            const { cap, isNew } = destinationOf(group, match, beercaps);
            const signature = [group.count, group.photoIds.length, manyPhotos, group.picture.id, group.leftOut,
                selected.has(group.id), cap?.id, cap?.name, isNew].join('|');
            const old = tiles.get(group.id);
            const tile = old?.signature === signature ? old.tile : groupTile(group, cap, isNew, manyPhotos);
            kept.set(group.id, { signature, tile });
            sections[!cap ? 'new' : match?.capId === cap.id && match.sure ? 'existing' : 'unsure'].push(tile);
        }
        tiles = kept;

        const section = (type, title, hint, className) => sections[type].length === 0 ? null
            : el('section', { class: 'scan-section' },
                el('h4', { class: `scan-section-title ${type}` }, `${title} (${sections[type].length})`),
                hint && el('p', { class: 'scan-hint' }, hint),
                el('div', { class: className }, ...sections[type]));
        const { caps } = session.totals();
        const sorting = el('select', { class: 'scan-order', 'aria-label': 'Order of the caps', 'data-key': 'order' },
            el('option', { value: 'count' }, 'Most frequent first'),
            el('option', { value: 'similar' }, 'Similar ones together'));
        sorting.value = order;
        sorting.addEventListener('change', () => {
            order = sorting.value;
            render();
        });
        $('scan-results').replaceChildren(...groups.length === 0 ? [] : [
            el('div', { class: 'scan-section-head' },
                el('h4', {}, `${plural(groups.length, 'different cap')}, ${caps} in total`),
                groups.length > 2 && sorting),
            el('p', { class: 'scan-hint' }, 'Open a cap to see where each one was found. Tick caps to merge them or to leave them out.'),
            section('unsure', '❓ Maybe in your library', "Is it the same cap as in your library? If you don't choose, it becomes a new cap.", 'scan-matches'),
            section('new', '🆕 New caps', '', 'scan-tiles'),
            section('existing', '📦 In your library already', '', 'scan-matches')
        ].filter(Boolean));
    }

    function groupTile(group, cap, isNew, manyPhotos) {
        const tile = capTile({
            key: group.id, cap: group.picture,
            label: `Show all ${plural(group.count, 'cap')}`,
            lines: [`${group.count}×`, group.leftOut ? 'left out' : manyPhotos && `in ${plural(group.photoIds.length, 'photo')}`],
            className: group.leftOut ? 'left-out' : '',
            onOpen: () => openGroup(group),
            selected: selected.has(group.id),
            onSelect: (on) => {
                if (on) selected.add(group.id);
                else selected.delete(group.id);
                render();
            }
        });
        if (!cap) return tile;

        const choice = (value, text, checked) => el('label', { title: text },
            el('input', {
                type: 'radio', name: `scan-choice-${group.id}`, value, checked, disabled: group.leftOut, 'data-key': `${value}-${group.id}`,
                onchange: () => ui.act(() => session.setTarget(group.id, value === 'new' ? 'new' : cap.id),
                    value === 'new' ? 'It becomes a new cap.' : `It is added to ${cap.name}.`)
            }),
            el('span', {}, text));
        return el('div', { class: `scan-match${group.leftOut ? ' left-out' : ''}` }, tile,
            el('div', { class: 'scan-match-library' },
                el('img', {
                    class: 'scan-cap-image', src: cap.imageData, alt: cap.name, style: `background-color: ${rgbToHex(cap.color)}`
                }),
                el('span', { class: 'scan-tile-note' }, 'in library')),
            el('div', { class: 'scan-match-choice', role: 'radiogroup', 'aria-label': 'Where to add this cap' },
                choice('existing', `Add to ${cap.name}`, !isNew),
                choice('new', 'New cap', isNew)));
    }

    function selectionBar() {
        const groups = session.groups().filter(({ id }) => selected.has(id));
        if (groups.length === 0) return null;
        const ids = groups.map(({ id }) => id);
        const leave = groups.some(group => !group.leftOut);
        const done = (change, message) => () => {
            selected.clear();
            ui.act(change, message);
        };
        return [
            el('strong', {}, `${groups.length} selected`),
            el('button', {
                class: 'btn btn-primary btn-sm', 'data-key': 'merge-selected', disabled: groups.length < 2,
                title: groups.length < 2 ? 'Tick at least two caps' : '',
                onclick: done(() => session.merge(ids), `Merged ${groups.length} caps into one.`)
            }, groups.length < 2 ? 'Merge (tick another one)' : 'Merge into one'),
            el('button', {
                class: 'btn btn-secondary btn-sm', 'data-key': 'leave-selected',
                onclick: done(() => session.leaveOut(ids, leave), leave
                    ? `Left out ${plural(groups.length, 'cap')}. They will not be added to your library.` : 'They will be added to your library.')
            }, leave ? 'Leave out' : 'Add after all'),
            el('button', {
                class: 'btn btn-secondary btn-sm', 'data-key': 'select-none',
                onclick: () => {
                    selected.clear();
                    render();
                }
            }, 'Cancel')
        ];
    }

    function drawFooter(inView) {
        const { addedCaps, addedGroups } = session.totals();
        const label = session.undoLabel();
        const undo = $('scan-undo-btn');
        undo.disabled = !label;
        undo.title = label ? `Undo ${label}` : 'Nothing to undo';
        $('scan-reset-btn').disabled = session.photos().length === 0;
        toggle('scan-reset-btn', !inView);
        const add = $('scan-add-btn');
        const activity = scan.activity();
        toggle('scan-add-btn', !inView);
        add.disabled = addedGroups === 0 || Boolean(activity);
        add.textContent = addedGroups === 0 ? 'Add to library' : `Add ${plural(addedCaps, 'cap')} to library`;
        add.title = activity ? 'Wait until the scan is finished' : '';
    }

    // ---------------------------------------------------------------- Into the library

    async function addToLibrary() {
        const beercaps = getBeercaps();
        const names = new Set(beercaps.map(({ name }) => name));
        let number = 0;
        let added = 0;
        let merged = 0;
        for (const group of session.groups()) {
            if (group.leftOut) continue;
            // The library cap may have been deleted in another tab since the scan
            const { cap, isNew } = destinationOf(group, scan.matchOf(group), beercaps);
            if (!isNew) {
                const { quantity } = getBeercaps().find(({ id }) => id === cap.id);
                updateBeercap(cap.id, { quantity: quantity + group.count });
                merged++;
                continue;
            }
            do number++; while (names.has(`Scanned Cap ${number}`));
            addBeercap({
                id: generateId(), name: `Scanned Cap ${number}`, color: group.picture.color, imageData: group.picture.imageData,
                quantity: group.count
            });
            added++;
        }
        const { addedCaps } = session.totals();
        rememberScannedPhotos(session.photos().filter(photo => photo.counted && photo.caps.length));
        onLibraryChanged();
        stop();
        modal.classList.remove('active');
        if (!await whenSaved()) return;

        const parts = [added && plural(added, 'new cap type'), merged && `more of ${plural(merged, 'type')} you already had`];
        alert(`Added ${plural(addedCaps, 'cap')} to your library: ${parts.filter(Boolean).join(' and ')}.`);
    }

    // ---------------------------------------------------------------- Events

    const input = $('scan-photo-input');
    input.addEventListener('change', () => {
        const files = [...input.files];
        input.value = ''; // So that the same files can be chosen again
        addFiles(files);
    });
    $('scan-choose-btn').addEventListener('click', () => input.click());
    $('scan-all-photos-btn').addEventListener('click', () => {
        showAll.add('photos');
        render();
    });
    $('scan-more-btn').addEventListener('click', () => input.click());
    modal.querySelectorAll('.scan-camera-btn').forEach(button => button.addEventListener('click', openCamera));
    $('scan-capture-btn').addEventListener('click', takePhoto);
    $('scan-camera-done').addEventListener('click', closeCamera);
    $('scan-stop-btn').addEventListener('click', () => scan.stopReading());
    $('scan-back').addEventListener('click', ui.back);
    $('scan-modal-close').addEventListener('click', close);
    $('scan-add-btn').addEventListener('click', addToLibrary);
    $('scan-reset-btn').addEventListener('click', () => {
        if (hasWork() && !confirm('Remove all photos and start over?')) return;
        stop();
        start();
    });
    const undo = () => ui.act(() => session.undo(), 'Undone.');
    $('scan-undo-btn').addEventListener('click', undo);
    modal.addEventListener('click', (event) => {
        if (event.target === modal && !hasWork()) close();
    });
    document.addEventListener('keydown', (event) => {
        if (!session) return;
        if (event.key === 'Escape') {
            if (views.length) ui.back();
            else if (selected.size) {
                selected.clear();
                render();
            } else close();
        } else if (event.key === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && session.undoLabel()) {
            event.preventDefault();
            undo();
        }
    });

    // Photos can be dropped anywhere on the window
    const isFiles = (event) => event.dataTransfer?.types.includes('Files');
    modal.addEventListener('dragover', (event) => {
        if (!isFiles(event)) return;
        event.preventDefault();
        modal.classList.add('dropping');
    });
    modal.addEventListener('dragleave', (event) => {
        if (!modal.contains(event.relatedTarget)) modal.classList.remove('dropping');
    });
    modal.addEventListener('drop', (event) => {
        if (!isFiles(event)) return;
        event.preventDefault();
        modal.classList.remove('dropping');
        addFiles([...event.dataTransfer.files]);
    });

    return () => {
        start();
        modal.classList.add('active');
        setTimeout(() => $('scan-choose-btn').focus(), 50); // Hidden elements can't have the focus
    };
}
