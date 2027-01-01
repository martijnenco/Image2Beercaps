// One group of the scan: all its caps, the photo each comes from, and what can be corrected

import { capImage, capTile, el, photoWithCaps, plural } from './scanParts.js';

/**
 * @param {Object} ui - From scanWindow.js: session, act, open, back, pickGroup, compare
 * @param {{id: string, capId: number|null, chosen: Set<number>}} view - capId: the cap shown in its photo;
 *   chosen: selected caps
 * @returns {{title: string, content: Array<Node>}|null} null if the group is gone
 */
export function renderGroupView(ui, view) {
    const { session, act } = ui;
    const group = session.group(view.id);
    if (!group) return null;
    const inGroup = new Set(group.caps.map(cap => cap.id));
    view.chosen = new Set([...view.chosen].filter(id => inGroup.has(id)));
    const current = group.caps.find(cap => cap.id === view.capId) ?? group.picture;
    view.capId = current.id;
    const photos = new Map(session.photos().map(photo => [photo.id, photo]));
    const photo = photos.get(current.photoId);
    const index = group.caps.indexOf(current);
    const chosen = [...view.chosen];

    const takeOut = el('button', {
        class: 'btn btn-secondary btn-sm', 'data-key': 'take-out', disabled: chosen.length === group.count,
        title: 'They are a different cap: make a new one of them',
        onclick: () => act(() => session.moveCaps(chosen), `Made a new cap of ${plural(chosen.length, 'cap')}.`)
    }, 'Take out');
    const move = el('button', {
        class: 'btn btn-secondary btn-sm', 'data-key': 'move', title: 'They belong to another cap',
        onclick: () => ui.pickGroup({
            title: `Move ${plural(chosen.length, 'cap')} to which cap?`, picture: session.cap(chosen[0]), except: [group.id],
            onPick: (to) => act(() => session.moveCaps(chosen, to), `Moved ${plural(chosen.length, 'cap')}.`)
        })
    }, 'Move to…');
    const remove = el('button', {
        class: 'btn btn-secondary btn-sm', 'data-key': 'remove', title: 'Remove what is not a cap',
        onclick: () => act(() => session.removeCaps(chosen), `Removed ${plural(chosen.length, 'cap')}.`)
    }, 'Not a cap');
    const all = chosen.length === group.count;
    const selectAll = el('button', {
        class: 'btn btn-secondary btn-sm', 'data-key': 'select-all',
        onclick: () => {
            view.chosen = all ? new Set() : new Set(inGroup);
            ui.render();
        }
    }, all ? 'Select none' : 'Select all');

    const content = [
        el('div', { class: 'scan-group-head' },
            capImage(group.picture, 'Picture of this cap'),
            el('div', { class: 'scan-group-facts' },
                el('strong', {}, `${plural(group.count, 'cap')} from ${plural(group.photoIds.length, 'photo')}`),
                group.leftOut && el('span', { class: 'scan-hint' }, 'Left out: not added to your library')),
            el('button', {
                class: 'btn btn-secondary btn-sm', 'data-key': 'merge',
                onclick: () => ui.pickGroup({
                    title: 'Which cap is the same as this one?', picture: group.picture, except: [group.id],
                    onPick: (other) => {
                        let merged = null;
                        act(() => { merged = session.merge([group.id, other]); }, 'Merged into one cap.');
                        ui.show({ ...view, id: merged });
                    }
                })
            }, 'Merge with another cap…'),
            el('button', {
                class: 'btn btn-secondary btn-sm', 'data-key': 'leave-out',
                onclick: () => act(() => session.leaveOut([group.id], !group.leftOut),
                    group.leftOut ? 'It will be added to your library.' : 'Left out. It will not be added to your library.')
            }, group.leftOut ? 'Add it after all' : 'Leave out')),
        el('div', { class: 'scan-group-body' },
            el('div', { class: 'scan-group-photo' },
                photoWithCaps(photo, {
                    styleOf: cap => cap.id === current.id ? 'current' : inGroup.has(cap.id) ? 'same' : null,
                    labelOf: cap => cap.id === current.id ? 'Shown cap' : 'Another one of this cap',
                    onChoose: cap => ui.show({ ...view, capId: cap.id })
                }),
                el('div', { class: 'scan-photo-caption' },
                    capImage(current, 'The cap marked in the photo'),
                    el('div', {},
                        el('div', { class: 'scan-ellipsis' }, `${index + 1} of ${group.count}, in ${photo.name}`),
                        el('div', { class: 'scan-actions' },
                            el('button', {
                                class: 'btn btn-secondary btn-sm', 'data-key': 'open-photo',
                                onclick: () => ui.open({ type: 'photo', id: photo.id, capId: current.id })
                            }, 'Open photo'),
                            current === group.picture ? el('span', { class: 'scan-hint' }, 'This is the picture in your library')
                                : el('button', {
                                    class: 'btn btn-secondary btn-sm', 'data-key': 'use-picture',
                                    onclick: () => act(() => session.setPicture(group.id, current.id), 'Changed the picture.')
                                }, 'Use as picture'))))),
            el('div', { class: 'scan-group-caps' },
                el('p', { class: 'scan-hint' }, group.count > 1
                    ? 'Choose a cap to see it in its photo. Tick caps that do not belong here to take them out.'
                    : 'Only one of these was found. Tick it to move or remove it.'),
                el('div', { class: 'scan-tiles small' }, ...group.caps.map((cap, i) => capTile({
                    key: cap.id, cap, label: `Cap ${i + 1} of ${group.count}, in ${photos.get(cap.photoId).name}`,
                    lines: ['', photos.get(cap.photoId).name],
                    className: cap === current ? 'current ' : '',
                    onOpen: () => ui.show({ ...view, capId: cap.id }),
                    selected: view.chosen.has(cap.id),
                    onSelect: (on) => {
                        if (on) view.chosen.add(cap.id);
                        else view.chosen.delete(cap.id);
                        ui.render();
                    }
                }))))),
    ];
    return {
        title: 'Cap details', content,
        bar: chosen.length ? [
            el('strong', {}, `${chosen.length} selected`), takeOut, move, remove, selectAll
        ] : null
    };
}
