// Merging library caps into one entry and taking them apart again. Works on plain lists of caps, no DOM or storage.
//
// A merged entry is an ordinary cap (id, name, imageData, color and the total quantity) with the caps it was made of:
//   merged: [ { id, name, color, quantity, imageData?, ... }, ... ]
// The first original is the main one: the entry has its id and picture. imageData is left out where it is the
// picture of the entry. Entries that are merged again are flattened, so originals never have originals themselves.
//
// Only the entry's quantity changes later, by scans or by hand. The originals follow from it: caps that were added
// count to the main one, caps that were removed are taken from the main one first, then from the next.
//
// notSame: [ids] on a cap lists caps that the user said are different.
//
// Functions that change a list return a new one, or null if it is not possible (e.g. a cap is gone by now).
// They give the same result each time, because the storage applies a change more than once.

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isChannel = (value) => Number.isInteger(value) && value >= 0 && value <= 255;
const isId = (value) => typeof value === 'string' && value !== '';
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const countOf = (cap) => Math.max(0, Number(cap.quantity) || 0);
const sum = (caps) => caps.reduce((total, cap) => total + countOf(cap), 0);
const idList = (value) => Array.isArray(value) ? value.filter(isId) : [];

/** The stored originals that can be used, main one first, or null if there are not at least two */
function storedOriginals(cap) {
    if (!Array.isArray(cap.merged)) return null;
    const ids = new Set();
    const originals = cap.merged.filter(part => {
        const usable = isObject(part) && isId(part.id) && typeof part.name === 'string'
            && ['r', 'g', 'b'].every(channel => Number.isFinite(part.color?.[channel])) && !ids.has(part.id);
        if (usable) ids.add(part.id);
        return usable;
    });
    if (originals.length < 2) return null;
    const main = originals.find(part => part.id === cap.id) ?? originals[0];
    return [main, ...originals.filter(part => part !== main)];
}

/** Change the quantities so that they add up to total: more goes to the first cap, less is taken from the first on */
function spread(caps, total) {
    let change = total - sum(caps);
    return caps.map(cap => {
        const quantity = Math.max(0, countOf(cap) + change);
        change -= quantity - countOf(cap);
        return { ...cap, quantity };
    });
}

/** Fields of a cap without what only an entry has */
function plain({ merged, notSame, ...cap }, notSameIds = []) {
    return notSameIds.length ? { ...cap, notSame: [...new Set(notSameIds)] } : cap;
}

/** An entry made of these originals. base has the entry's own fields. */
function createEntry(base, name, originals) {
    return {
        ...plain(base),
        name,
        quantity: sum(originals),
        merged: originals.map(({ imageData, ...part }) => imageData === base.imageData ? part : { ...part, imageData })
    };
}

/** Give originals another id if it is taken. Only needed for damaged or hand-made data. */
function withFreeIds(originals, taken) {
    const used = new Set(taken);
    return originals.map(cap => {
        let id = cap.id;
        for (let i = 2; used.has(id); i++) id = `${cap.id}_${i}`;
        used.add(id);
        return id === cap.id ? cap : { ...cap, id };
    });
}

const replaceCap = (caps, old, replacement) => caps.flatMap(cap => cap === old ? replacement : [cap]);

/**
 * Whether a cap was made by merging others
 * @param {Object} cap
 * @returns {boolean}
 */
export function isMerged(cap) {
    return storedOriginals(cap) !== null;
}

/**
 * The caps an entry was made of, complete with pictures
 * @param {Object} cap
 * @returns {Array<Object>} Main one first; quantities add up to the entry's. Just the cap if it was never merged.
 */
export function originalsOf(cap) {
    const originals = storedOriginals(cap);
    if (!originals) return [{ ...plain(cap, idList(cap.notSame)), quantity: countOf(cap) }];
    return spread(originals, countOf(cap)).map(part => ({
        ...plain(part, [...idList(part.notSame), ...idList(cap.notSame)]),
        imageData: isText(part.imageData) ? part.imageData : cap.imageData
    }));
}

/**
 * How many caps were added to (or removed from, if negative) an entry since it was merged
 * @param {Object} cap
 * @returns {number}
 */
export function changeSinceMerge(cap) {
    const originals = storedOriginals(cap);
    return originals ? countOf(cap) - sum(originals) : 0;
}

/**
 * Ids of a cap and of the caps it was made of
 * @param {Object} cap
 * @returns {Array<string>}
 */
export function capIds(cap) {
    return [...new Set([cap.id, ...(storedOriginals(cap) ?? []).map(part => part.id)])];
}

/**
 * All different pictures of a cap: its own and those of the caps it was made of
 * @param {Object} cap
 * @returns {Array<string>} Data URLs
 */
export function picturesOf(cap) {
    return [...new Set([cap.imageData, ...originalsOf(cap).map(part => part.imageData)])].filter(isText);
}

/**
 * The cap whose name and picture are most likely wanted for a merged entry:
 * one with a real name if there is one, then the one with the most caps
 * @param {Array<Object>} caps
 * @returns {Object}
 */
export function suggestMain(caps) {
    const isNamed = (cap) => !/^Scanned Cap \d+$/.test(cap.name);
    return caps.reduce((best, cap) => {
        if (isNamed(cap) !== isNamed(best)) return isNamed(cap) ? cap : best;
        return countOf(cap) > countOf(best) ? cap : best;
    });
}

/**
 * Merge caps into one, at the place of the main one
 * @param {Array<Object>} caps - The library
 * @param {Array<string>} ids - Caps to merge, at least two
 * @param {Object} [options]
 * @param {string} [options.mainId] - Cap whose id and picture the entry gets; default see suggestMain
 * @param {string} [options.name] - Default: name of the main cap
 * @returns {Array<Object>|null} The new library
 */
export function mergeCaps(caps, ids, { mainId, name } = {}) {
    const wanted = new Set(ids);
    const chosen = caps.filter(cap => wanted.has(cap.id));
    if (wanted.size < 2 || chosen.length !== wanted.size) return null;
    const main = mainId === undefined ? suggestMain(chosen) : chosen.find(cap => cap.id === mainId);
    if (!main) return null;

    const originals = [main, ...chosen.filter(cap => cap !== main)].flatMap(originalsOf);
    const entry = createEntry(main, isText(name) ? name.trim() : main.name, withFreeIds(originals, []));
    if (storedOriginals(entry)?.length !== originals.length) return null; // A damaged cap would get lost
    return caps.flatMap(cap => cap === main ? [entry] : wanted.has(cap.id) ? [] : [cap]);
}

/**
 * Undo a merge: the caps come back exactly as they were and where they were.
 * If the entry's quantity changed since, the main cap gets the difference.
 * @param {Array<Object>} caps - The library now
 * @param {string} id - The merged entry
 * @param {Array<Object>} before - The library before the merge
 * @returns {Array<Object>|null} The new library
 */
export function undoMerge(caps, id, before) {
    const entry = caps.find(cap => cap.id === id);
    if (!entry || !isMerged(entry)) return null;
    const ids = new Set(capIds(entry));
    const returning = before.filter(cap => capIds(cap).some(capId => ids.has(capId)));
    const known = new Set(returning.flatMap(capIds));
    if (known.size !== ids.size || [...ids].some(capId => !known.has(capId))) return null; // Merged further since

    const main = returning.find(cap => cap.id === id) ?? returning[0];
    const restored = new Map(spread([main, ...returning.filter(cap => cap !== main)], countOf(entry)).map(cap => [cap.id, cap]));
    const result = caps.filter(cap => cap !== entry);
    before.forEach((cap, i) => {
        if (!restored.has(cap.id)) return;
        // Behind the nearest cap that was in front of it and is still there
        let at = 0;
        for (let k = i - 1; k >= 0 && !at; k--) at = result.findIndex(other => other.id === before[k].id) + 1;
        result.splice(at, 0, restored.get(cap.id));
    });
    return result;
}

/**
 * Take originals out of a merged entry, or take it apart completely
 * @param {Array<Object>} caps - The library
 * @param {string} id - The merged entry
 * @param {Object} [options]
 * @param {Array<string>} [options.take] - Originals to take out; the others stay merged. Default: all
 * @param {Object<string, number>} [options.quantities] - Quantities by id of the original, for any but the main one,
 *   which gets the rest. Default: see the top of this file
 * @returns {Array<Object>|null} The new library
 */
export function separateCap(caps, id, { take, quantities = {} } = {}) {
    const entry = caps.find(cap => cap.id === id);
    if (!entry || !isMerged(entry)) return null;

    let originals = originalsOf(entry).map((part, i) =>
        i > 0 && Object.hasOwn(quantities, part.id) ? { ...part, quantity: quantities[part.id] } : part);
    if (!originals.every(part => isCount(part.quantity))) return null;
    originals[0] = { ...originals[0], quantity: countOf(entry) - sum(originals.slice(1)) };
    if (originals[0].quantity < 0) return null;

    const taken = new Set(take ?? originals.map(part => part.id));
    if (!originals.some(part => taken.has(part.id))) return null;
    const staying = originals.map(part => !taken.has(part.id));
    originals = withFreeIds(originals, caps.filter(cap => cap !== entry).flatMap(capIds));
    let kept = originals.filter((_, i) => staying[i]);
    if (kept.length < 2) kept = [];

    const separate = originals.filter(part => !kept.includes(part));
    const parts = kept.length ? [remainder(entry, originals[0], kept), ...separate] : separate;
    return markNotSame(replaceCap(caps, entry, parts), parts.map(cap => cap.id));
}

/** The entry with only some of its originals */
function remainder(entry, main, kept) {
    if (kept[0] === main) return createEntry({ ...entry, id: main.id }, entry.name, kept);
    const hasOwnName = entry.name !== main.name;
    return createEntry(kept[0], hasOwnName ? entry.name : kept[0].name, kept);
}

/**
 * Split a number of caps off an entry, as another cap
 * @param {Array<Object>} caps - The library
 * @param {string} id - The entry
 * @param {number} quantity - How many; at least one has to stay
 * @param {Object} cap - The other cap: a new id, a name, and imageData and color if it has another picture
 * @returns {Array<Object>|null} The new library
 */
export function splitCap(caps, id, quantity, cap) {
    const entry = caps.find(other => other.id === id);
    if (!entry || !isCount(quantity) || quantity < 1 || quantity >= countOf(entry)) return null;
    if (caps.some(other => capIds(other).includes(cap.id))) return null;
    const other = { ...plain(entry), ...cap, quantity };
    return markNotSame(replaceCap(caps, entry, [{ ...entry, quantity: countOf(entry) - quantity }, other]), [id, cap.id]);
}

/**
 * Remember that caps are all different from each other
 * @param {Array<Object>} caps - The library
 * @param {Array<string>} ids
 * @returns {Array<Object>} The new library
 */
export function markNotSame(caps, ids) {
    const others = caps.filter(cap => ids.includes(cap.id));
    return caps.map(cap => {
        // Noted on the first one of each pair
        const later = others.slice(others.indexOf(cap) + 1);
        if (!others.includes(cap) || !later.length) return cap;
        return { ...cap, notSame: [...new Set([...idList(cap.notSame), ...later.flatMap(capIds)])] };
    });
}

/**
 * Forget again that caps are different from each other
 * @param {Array<Object>} caps - The library
 * @param {Array<string>} ids
 * @returns {Array<Object>} The new library
 */
export function unmarkNotSame(caps, ids) {
    const forget = new Set(caps.filter(cap => ids.includes(cap.id)).flatMap(capIds));
    const clean = (cap) => Array.isArray(cap.notSame)
        ? plainNotSame(cap, idList(cap.notSame).filter(id => !forget.has(id))) : cap;
    return caps.map(cap => {
        if (!ids.includes(cap.id)) return cap;
        const cleaned = clean(cap);
        return isMerged(cap) ? { ...cleaned, merged: cap.merged.map(part => isObject(part) ? clean(part) : part) } : cleaned;
    });
}

function plainNotSame({ notSame, ...cap }, ids) {
    return ids.length ? { ...cap, notSame: ids } : cap;
}

/**
 * Whether the user said that two caps, or caps they were made of, are different
 * @param {Object} one
 * @param {Object} other
 * @returns {boolean}
 */
export function isMarkedNotSame(one, other) {
    const marks = (cap, ids) => originalsOf(cap).some(part => part.notSame?.some(id => ids.includes(id)));
    return marks(one, capIds(other)) || marks(other, capIds(one));
}

/**
 * The part of a cap that is not in a library yet, for an import
 * @param {Object} cap
 * @param {Set<string>} ids - Ids that are in the library, see capIds
 * @returns {Object|null} The cap itself, an entry with fewer originals, a single original, or null if all are there
 */
export function withoutKnown(cap, ids) {
    if (!capIds(cap).some(id => ids.has(id))) return cap;
    const originals = originalsOf(cap);
    const missing = originals.filter(part => !ids.has(part.id));
    if (missing.length === 0 || !isMerged(cap)) return null;
    return missing.length === 1 ? missing[0] : remainder(cap, originals[0], missing);
}

/**
 * Check merge data that comes from a file. What is damaged is left out; the entry and its quantity stay.
 * @param {Object} cap
 * @param {function(string): (string|null)} checkPicture - Gets a data URL, returns a safe one or null.
 *   An original without a usable picture gets the one of the entry.
 * @returns {Object} The cap with clean merged and notSame fields, or without them
 */
export function repairMergeData(cap, checkPicture) {
    const repaired = plain(cap, idList(cap.notSame));
    const originals = storedOriginals(cap)?.filter(({ id, name, color, quantity }) => id.length <= 200 && isText(name)
        && isCount(quantity) && isChannel(color.r) && isChannel(color.g) && isChannel(color.b));
    if (originals?.length > 1) {
        repaired.merged = originals.map(({ imageData, ...part }) => {
            const picture = isText(imageData) ? checkPicture(imageData) : null;
            const clean = plain({ ...part, name: part.name.slice(0, 1000) }, idList(part.notSame));
            delete clean['__proto__']; // JSON can carry this as an ordinary field
            return picture ? { ...clean, imageData: picture } : clean;
        });
    }
    return repaired;
}
