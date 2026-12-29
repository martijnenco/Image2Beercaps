// Small building blocks for the scan window. Text is always set as text, never as HTML.

/**
 * Create an element
 * @param {string} tag
 * @param {Object} [props] - Attributes; class, and handlers like onclick; false, null and undefined are left out
 * @param {...(Node|string|null|false)} children
 * @returns {HTMLElement}
 */
export function el(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
        if (value === false || value === null || value === undefined) continue;
        if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
        else if (name === 'checked') element.checked = value;
        else element.setAttribute(name, value === true ? '' : value);
    }
    element.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return element;
}

/** @returns {string} Such as "1 cap" or "3 caps" */
export function plural(count, one, many = `${one}s`) {
    return `${count} ${count === 1 ? one : many}`;
}

/** Round picture of a cap */
export function capImage(cap, alt = '') {
    return el('img', { class: 'scan-cap-image', src: cap.imageData, alt, draggable: 'false' });
}

/**
 * Tile with a picture that opens something and a box to select it
 * @param {Object} options
 * @param {string} options.key - Stays the same when the tile is drawn again, to keep the keyboard focus
 * @param {Object} options.cap - Cap with the picture
 * @param {string} options.label - What the button does, for screen readers and as tooltip
 * @param {Array<string>} options.lines - Text under the picture
 * @param {function(): void} options.onOpen
 * @param {boolean} [options.selected]
 * @param {function(boolean): void} [options.onSelect] - Without it there is no box
 * @param {string} [options.className]
 * @returns {HTMLElement}
 */
export function capTile({ key, cap, label, lines, onOpen, selected = false, onSelect = null, className = '' }) {
    const tile = el('div', { class: `scan-tile ${className}${selected ? ' selected' : ''}` },
        el('button', { class: 'scan-tile-open', title: label, 'aria-label': label, 'data-key': `open-${key}`, onclick: onOpen },
            capImage(cap),
            ...lines.map((line, i) => el('span', { class: i ? 'scan-tile-note' : 'scan-tile-count' }, line))));
    if (onSelect) {
        tile.append(el('label', { class: 'scan-tile-select', title: 'Select' },
            el('input', {
                type: 'checkbox', checked: selected, 'aria-label': `Select: ${label}`, 'data-key': `select-${key}`,
                onchange: (event) => {
                    tile.classList.toggle('selected', event.target.checked);
                    onSelect(event.target.checked);
                }
            })));
    }
    return tile;
}

/**
 * A photo with circles around caps
 * @param {Object} photo - From the scan session
 * @param {Object} options
 * @param {function(Object): string} options.styleOf - Class for a cap's circle, '' for a plain one, null for no circle
 * @param {function(Object): string} [options.labelOf] - Name of a cap for the button
 * @param {function(Object): void} [options.onChoose] - Makes the circles buttons
 * @returns {HTMLElement}
 */
export function photoWithCaps(photo, { styleOf, labelOf = null, onChoose = null }) {
    const frame = el('div', { class: 'scan-photo-frame', style: `aspect-ratio: ${photo.width} / ${photo.height}` },
        el('img', { src: photo.preview, alt: photo.name }));
    for (const cap of photo.caps) {
        const style = styleOf(cap);
        if (style === null) continue;
        const { x, y, rx, ry, angle } = cap.circle.outline
            ?? { ...cap.circle, rx: cap.circle.radius, ry: cap.circle.radius, angle: 0 };
        const percent = (value, whole) => `${(100 * value / whole).toFixed(3)}%`;
        frame.append(el(onChoose ? 'button' : 'span', {
            class: `scan-mark ${style}`,
            style: `left:${percent(x - rx, photo.width)};top:${percent(y - ry, photo.height)};`
                + `width:${percent(2 * rx, photo.width)};height:${percent(2 * ry, photo.height)};transform:rotate(${angle}rad)`,
            title: labelOf?.(cap), 'aria-label': labelOf?.(cap), 'data-key': onChoose && `mark-${cap.id}`,
            onclick: onChoose && (() => onChoose(cap))
        }));
    }
    return frame;
}

/** Order caps so that similar ones follow each other @param {function(Object, Object): number} distance */
export function similarTogether(items, distance) {
    const rest = [...items];
    const ordered = rest.splice(0, 1);
    while (rest.length) {
        const last = ordered[ordered.length - 1];
        let next = 0;
        let shortest = Infinity;
        rest.forEach((item, i) => {
            const d = distance(last, item);
            if (d < shortest) [next, shortest] = [i, d];
        });
        ordered.push(...rest.splice(next, 1));
    }
    return ordered;
}
