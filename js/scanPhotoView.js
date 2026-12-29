// One photo of the scan: which caps were found, and what to do if that went wrong

import { median, radiusToSlider, sliderToRadius } from './capGeometry.js';
import { capImage, el, photoWithCaps, plural } from './scanParts.js';

/**
 * Why a photo is not counted
 * @param {Object} photo - From the scan session
 * @param {Object} session
 * @returns {string}
 */
export function reasonNotCounted(photo, session) {
    const original = photo.sameAs.find(({ id }) => session.photo(id)?.counted);
    if (original) {
        const name = session.photo(original.id).name;
        return original.kind === 'picture' ? `Same picture as ${name}` : `Shows the same caps in the same places as ${name}`;
    }
    if (photo.known) {
        const date = new Date(photo.known.date).toLocaleDateString(undefined, { dateStyle: 'medium' });
        return `Its caps were already added to your library on ${date}`;
    }
    return 'You chose not to count it';
}

/**
 * @param {Object} ui - From scanWindow.js
 * @param {{id: number, capId: number|null}} view - capId: the chosen cap
 * @returns {{title: string, content: Array<Node>}|null} null if the photo is gone
 */
export function renderPhotoView(ui, view) {
    const { session, scan, act } = ui;
    const all = session.photos();
    const index = all.findIndex(({ id }) => id === view.id);
    const photo = all[index];
    if (!photo) return null;
    const busy = photo.status === 'waiting' || photo.status === 'reading';
    const go = (step) => ui.show({ type: 'photo', id: all[index + step].id, capId: null });
    const step = (by, label, sign) => el('button', {
        class: 'btn btn-secondary btn-sm', 'aria-label': label, title: label, 'data-key': `step${by}`,
        disabled: !all[index + by], onclick: () => go(by)
    }, sign);

    let facts = busy ? 'Looking for caps…' : `${plural(photo.caps.length, 'cap')} found`;
    if (photo.status === 'failed') facts = 'This photo could not be read';
    else if (!busy && !photo.counted) facts = `Not counted. ${reasonNotCounted(photo, session)}.`;

    const current = photo.caps.find(cap => cap.id === view.capId) ?? null;
    const group = current && session.group(session.groupIdOf(current.id));
    const inGroup = new Set(group?.caps.map(cap => cap.id));
    const content = [
        el('div', { class: 'scan-photo-head' },
            all.length > 1 && step(-1, 'Previous photo', '‹'),
            all.length > 1 && step(1, 'Next photo', '›'),
            el('span', { class: 'scan-photo-facts' }, facts),
            photo.status !== 'failed' && el('button', {
                class: 'btn btn-secondary btn-sm', 'data-key': 'count',
                onclick: () => act(() => session.countPhoto(photo.id, !photo.counted),
                    photo.counted ? `${photo.name} is not counted.` : `${photo.name} is counted.`)
            }, photo.counted ? "Don't count" : 'Count anyway'),
            el('button', {
                class: 'btn btn-secondary btn-sm', 'data-key': 'remove-photo',
                onclick: () => act(() => session.removePhoto(photo.id), `Removed ${photo.name}.`)
            }, 'Remove photo'))
    ];
    if (!photo.preview) return { title: photo.name, content };

    const frame = photoWithCaps(photo, {
        styleOf: cap => cap === current ? 'current' : inGroup.has(cap.id) ? 'same' : '',
        labelOf: cap => `Cap ${photo.caps.indexOf(cap) + 1}`,
        onChoose: cap => ui.show({ ...view, capId: cap.id })
    });
    content.push(el('div', { class: 'scan-photo-large' }, frame));

    if (current) {
        content.push(el('div', { class: 'scan-photo-caption' },
            capImage(current, 'The chosen cap'),
            el('div', {},
                group && el('div', {}, group.count > 1
                    ? `${plural(group.count, 'cap')} like this in ${plural(group.photoIds.length, 'photo')}` : 'The only one like this'),
                el('div', { class: 'scan-actions' },
                    group && el('button', {
                        class: 'btn btn-primary btn-sm', 'data-key': 'open-group',
                        onclick: () => ui.open({ type: 'group', id: group.id, capId: current.id, chosen: new Set() })
                    }, group.count > 1 ? 'Show all of them' : 'Show this cap'),
                    el('button', {
                        class: 'btn btn-secondary btn-sm', 'data-key': 'not-a-cap',
                        onclick: () => act(() => session.removeCaps([current.id]), 'Removed 1 cap.')
                    }, 'Not a cap')))));
    } else if (photo.caps.length) {
        content.push(el('p', { class: 'scan-hint' }, 'Choose a circle to see which cap it is.'));
    }

    if (!photo.counted) return { title: photo.name, content };
    const found = photo.capRadius ?? (photo.caps.length ? median(photo.caps.map(cap => cap.circle.radius)) : null);
    const slider = el('input', {
        type: 'range', min: 0, max: 100, disabled: busy, 'data-key': 'cap-size',
        value: found ? radiusToSlider(found, photo.width, photo.height) : 50,
        oninput: () => {
            frame.querySelectorAll('.scan-mark').forEach(mark => mark.remove());
            const radius = sliderToRadius(Number(slider.value), photo.width, photo.height);
            frame.append(el('span', {
                class: 'scan-mark current',
                style: `left:50%;top:50%;width:${200 * radius / photo.width}%;aspect-ratio:1;transform:translate(-50%,-50%)`
            }));
        },
        onchange: () => scan.setCapSize(photo.id, sliderToRadius(Number(slider.value), photo.width, photo.height))
    });
    content.push(
        el('label', { class: 'scan-size' }, el('span', {}, 'Cap size'), slider),
        el('p', { class: 'scan-hint' }, 'Caps missed or circles off? Set the size until the ring matches a cap.'));
    return { title: photo.name, content };
}
