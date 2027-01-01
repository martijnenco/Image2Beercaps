// The state of a scan with any number of photos: photos, single caps, groups of equal caps and what the user decided.
// No DOM access.
//
// Everything that happens is kept as a list of steps, and the state is the result of applying them in order.
// Undo removes the user's last step and applies the others again. So photos that were read in the meantime stay, and
// all later results are sorted into the groups as if the undone step had never been made.

// Two detections of the same photo are the same cap if their centres are this close (in radii) and their sizes agree
const SAME_PLACE = 0.5;
const SAME_SIZE = 1.25;

const LABELS = {
    merge: 'merging caps',
    split: 'taking out caps',
    move: 'moving caps',
    remove: 'removing caps',
    picture: 'changing the picture',
    leaveOut: 'leaving out caps',
    target: 'choosing where to add a cap',
    apart: 'answering "Different"',
    removePhoto: 'removing a photo',
    count: 'counting or not counting a photo',
    rescan: 'changing the cap size'
};

const without = (list, gone) => list.filter(item => !gone.has(item));
const meets = (set, list) => list.some(item => set.has(item));

/** Give caps that were found again at the same place their old id, so that decisions about them stay */
function reuseIds(old, found, createId) {
    const free = new Set(old);
    return found.map(cap => {
        const { x, y, radius } = cap.circle;
        let best = null;
        let shortest = SAME_PLACE * radius;
        for (const other of free) {
            const size = radius / other.circle.radius;
            const distance = Math.hypot(other.circle.x - x, other.circle.y - y);
            if (distance <= shortest && size < SAME_SIZE && size > 1 / SAME_SIZE) {
                best = other;
                shortest = distance;
            }
        }
        free.delete(best);
        return { ...cap, id: best ? best.id : createId() };
    });
}

/**
 * Start an empty scan
 * @param {Object} [options]
 * @param {function(Object, Object): number} [options.distance] - How different two caps look; decides where a new cap
 *   goes when it fits several groups that the user keeps apart
 * @returns {Object} The session. Its groups are {id, count, caps, photoIds, picture, leftOut, target}: caps are the
 *   counted ones, best picture first; target is null (not decided), 'new' or the id of a library cap.
 */
export function createScanSession({ distance = null } = {}) {
    let steps = [];
    let nextId = 1;
    let suggested = [];
    let isStale = false; // Whether caps came back that were missing when others were compared
    const best = new Set(); // Caps that show their group best
    const details = new Map(); // Photo id -> what is known about the photo; not affected by undo
    const createId = () => nextId++;

    let photos; // Photo id -> {id, choice}
    let caps; // Cap id -> cap
    let groups; // Group id -> {id, caps: ids, picture, leftOut, target, edited}
    let apart; // Pairs of cap sets that must not share a group: {a, b}

    const groupOf = (capId) => [...groups.values()].find(group => group.caps.includes(capId));
    const areApart = (one, other) => apart.some(({ a, b }) => (meets(a, one.caps) && meets(b, other.caps))
        || (meets(b, one.caps) && meets(a, other.caps)));

    /** Take caps out of all groups; empty groups disappear */
    function detach(ids) {
        for (const group of groups.values()) {
            group.caps = without(group.caps, ids);
            if (ids.has(group.picture)) group.picture = null;
            if (group.caps.length === 0) groups.delete(group.id);
        }
    }

    function addGroup(id, capIds, extra = {}) {
        groups.set(id, { id, caps: capIds, picture: null, leftOut: false, target: null, edited: false, ...extra });
    }

    function join(home, others) {
        const all = [home, ...others];
        const targets = new Set(all.map(group => group.target).filter(Boolean));
        home.target = targets.size === 1 ? [...targets][0] : null;
        home.leftOut = all.every(group => group.leftOut);
        for (const other of others) {
            home.caps = [...home.caps, ...other.caps];
            groups.delete(other.id);
        }
        // What was kept apart is now together because the user said so
        const together = new Set(home.caps);
        for (const pair of apart) {
            if (meets(pair.b, home.caps)) pair.a = new Set(without([...pair.a], together));
        }
        apart = apart.filter(({ a, b }) => a.size && b.size);
    }

    const apply = {
        photo({ id }) {
            photos.set(id, { id, choice: null });
        },
        caps({ photoId, caps: found }) {
            const kept = new Set(found.map(cap => cap.id));
            const gone = [...caps.values()].filter(cap => cap.photoId === photoId && !kept.has(cap.id)).map(cap => cap.id);
            gone.forEach(id => caps.delete(id));
            detach(new Set(gone));
            found.forEach(cap => caps.set(cap.id, { ...cap, photoId }));
        },
        rescan(step) {
            apply.caps(step);
        },
        removePhoto({ photoId }) {
            apply.caps({ photoId, caps: [] });
            photos.delete(photoId);
        },
        count({ photoId, value }) {
            photos.get(photoId).choice = value;
        },
        /** Sort new caps in. Groups never fall apart here, and those the user worked on don't join others. */
        sort({ id, clusters }) {
            for (const cluster of clusters) {
                const members = cluster.filter(capId => caps.has(capId));
                const fresh = members.filter(capId => !groupOf(capId));
                const votes = new Map();
                for (const capId of members) {
                    const group = groupOf(capId);
                    if (group) votes.set(group, (votes.get(group) ?? 0) + 1);
                }
                const homes = [...votes.keys()].sort((p, q) => votes.get(q) - votes.get(p));
                for (let i = 0; i < homes.length; i++) {
                    for (const other of homes.slice(i + 1)) {
                        if (homes[i].edited || other.edited || areApart(homes[i], other)) continue;
                        join(homes[i], [other]);
                        homes.splice(homes.indexOf(other), 1);
                    }
                }
                if (homes.length === 0) {
                    if (fresh.length) addGroup(`${id}-${fresh[0]}`, fresh);
                } else {
                    const choices = homes.map(home => ({ home, known: members.filter(capId => home.caps.includes(capId)) }));
                    for (const capId of fresh) nearest(capId, choices).caps.push(capId);
                }
            }
        },
        merge({ ids, into }) {
            const home = groups.get(into);
            join(home, ids.filter(id => id !== into).map(id => groups.get(id)));
            home.edited = true;
        },
        /** Take caps out of their groups, into a new group or another one */
        split({ id, capIds, to }) {
            const moved = new Set(capIds);
            const sources = [...groups.values()].filter(group => meets(moved, group.caps));
            sources.forEach(group => { group.edited = true; });
            apart = apart.map(({ a, b }) => ({ a: new Set(without([...a], moved)), b: new Set(without([...b], moved)) }))
                .filter(({ a, b }) => a.size && b.size);
            for (const group of sources) {
                const left = without(group.caps, moved);
                if (left.length && group.id !== to) apart.push({ a: new Set(moved), b: new Set(left) });
            }
            const home = to && groups.get(to);
            if (home) {
                detach(new Set(without(capIds, new Set(home.caps))));
                home.caps = [...home.caps, ...without(capIds, new Set(home.caps))];
                home.edited = true;
            } else {
                detach(moved);
                addGroup(`${id}-${capIds[0]}`, [...capIds], { edited: true });
            }
        },
        move(step) {
            apply.split(step);
        },
        remove({ capIds }) {
            const gone = new Set(capIds);
            detach(gone);
            capIds.forEach(id => caps.delete(id));
        },
        apart({ a, b }) {
            for (const id of [a, b]) groups.get(id).edited = true;
            apart.push({ a: new Set(groups.get(a).caps), b: new Set(groups.get(b).caps) });
        },
        picture({ id, capId }) {
            Object.assign(groups.get(id), { picture: capId, edited: true });
        },
        leaveOut({ ids, value }) {
            ids.forEach(id => Object.assign(groups.get(id), { leftOut: value, edited: true }));
        },
        target({ id, value }) {
            Object.assign(groups.get(id), { target: value, edited: true });
        }
    };

    function nearest(capId, choices) {
        if (choices.length === 1 || !distance) return choices[0].home;
        const cap = caps.get(capId);
        const best = choices.map(({ home, known }) => ({
            home, distance: Math.min(...known.map(id => distance(cap, caps.get(id))))
        }));
        return best.sort((p, q) => p.distance - q.distance)[0].home;
    }

    function replay() {
        photos = new Map();
        caps = new Map();
        groups = new Map();
        apart = [];
        steps.forEach(step => apply[step.type](step));
    }

    function perform(step) {
        steps.push({ id: createId(), ...step });
        apply[step.type](steps[steps.length - 1]);
    }
    const decide = (type, values) => perform({ type, user: true, ...values });

    replay();

    /** Whether the caps of a photo count. Copies of a counted photo don't, unless the user wants it. */
    function isCounted(photoId) {
        const photo = photos.get(photoId);
        if (!photo) return false;
        const { sameAs, known, status } = details.get(photoId);
        if (status === 'failed') return false;
        return photo.choice ?? (!known && !sameAs.some(({ id }) => isCounted(id)));
    }

    function describeGroup(group, counted) {
        const visible = group.caps.map(id => caps.get(id)).filter(cap => counted.has(cap.photoId))
            .sort((p, q) => best.has(q.id) - best.has(p.id) || (q.quality ?? 0) - (p.quality ?? 0));
        return {
            id: group.id,
            caps: visible,
            count: visible.length,
            photoIds: [...photos.keys()].filter(id => visible.some(cap => cap.photoId === id)),
            picture: visible.find(cap => cap.id === group.picture) ?? visible[0],
            leftOut: group.leftOut,
            target: group.target
        };
    }

    const countedPhotos = () => new Set([...photos.keys()].filter(isCounted));

    const session = {
        /**
         * Add a photo that still has to be read
         * @param {Object} info - Anything about the photo, such as {name}
         * @returns {number} Photo id
         */
        addPhoto(info) {
            const id = createId();
            details.set(id, { status: 'waiting', sameAs: [], known: null, ...info });
            perform({ type: 'photo', id });
            return id;
        },

        /**
         * Note something about a photo; not undone by undo
         * @param {number} photoId
         * @param {Object} changes - status: 'waiting', 'reading', 'skipped', 'done' or 'failed'; sameAs: [{id, kind}]
         *   earlier photos that show the same; known: set if an earlier scan already added this photo to the library
         */
        updatePhoto(photoId, changes) {
            if (details.has(photoId)) Object.assign(details.get(photoId), changes);
        },

        /**
         * Set the caps found in a photo. Replaces those of an earlier try; caps at the same place keep their id and group.
         * @param {number} photoId
         * @param {Array<{circle: {x: number, y: number, radius: number}, quality: number}>} found - More properties
         *   are kept. The caps with the highest quality are used as pictures.
         */
        setCaps(photoId, found) {
            if (!photos.has(photoId)) return;
            const old = [...caps.values()].filter(cap => cap.photoId === photoId);
            const step = { photoId, caps: reuseIds(old, found, createId) };
            if (steps.some(({ type, photoId: id }) => type === 'caps' && id === photoId)) decide('rescan', step);
            else perform({ type: 'caps', ...step });
        },

        /**
         * Sort caps into groups by the result of a comparison. The user's decisions win.
         * @param {Array<Array<number>>} clusters - Ids of caps that look the same; may contain caps that have a group
         */
        sortCaps(clusters) {
            perform({ type: 'sort', clusters });
            isStale = false;
        },

        /** @param {Array<{a: number, b: number, score: number}>} pairs - Caps whose groups may be the same */
        setSuggestions(pairs) {
            suggested = pairs;
        },

        /** Use this cap as the picture of its group, unless the user chooses another one. Not a step to undo. */
        setBest(capId) {
            groupOf(capId)?.caps.forEach(id => best.delete(id));
            best.add(capId);
        },

        /** Merge groups. The largest one keeps its picture. @returns {string} Id of the merged group */
        merge(ids) {
            const all = [...new Set(ids)].filter(id => groups.has(id));
            const into = all.sort((p, q) => groups.get(q).caps.length - groups.get(p).caps.length)[0];
            if (all.length > 1) decide('merge', { ids: all, into });
            return into;
        },

        /**
         * Take caps out of their group; they are not sorted back into it later
         * @param {Array<number>} capIds
         * @param {string|null} [to] - Group to put them in; a new one if omitted
         * @returns {string} Id of the group they are in now
         */
        moveCaps(capIds, to = null) {
            const known = capIds.filter(id => caps.has(id));
            if (known.length === 0) return to;
            decide(to ? 'move' : 'split', { capIds: known, to });
            return groupOf(known[0]).id;
        },

        /** Remove caps that are none */
        removeCaps(capIds) {
            const known = capIds.filter(id => caps.has(id));
            if (known.length) decide('remove', { capIds: known });
        },

        /** Two groups are different, whatever a comparison says */
        keepApart(a, b) {
            if (groups.has(a) && groups.has(b) && a !== b) decide('apart', { a, b });
        },
        setPicture(id, capId) {
            if (groups.get(id)?.caps.includes(capId)) decide('picture', { id, capId });
        },
        leaveOut(ids, value = true) {
            const known = ids.filter(id => groups.has(id) && groups.get(id).leftOut !== value);
            if (known.length) decide('leaveOut', { ids: known, value });
        },
        /** @param {string|null} value - 'new' or the id of the library cap to add the group to */
        setTarget(id, value) {
            if (groups.has(id)) decide('target', { id, value });
        },
        removePhoto(photoId) {
            if (photos.has(photoId)) decide('removePhoto', { photoId });
        },
        /** Remove a photo that was not read; not a step to undo */
        dropPhoto(photoId) {
            if (photos.has(photoId)) perform({ type: 'removePhoto', photoId });
        },
        /** Count the caps of a photo or not, whether it is a copy or not */
        countPhoto(photoId, value) {
            if (photos.has(photoId)) decide('count', { photoId, value });
        },

        /** @returns {string|null} What undo takes back */
        undoLabel() {
            const last = steps.findLast(step => step.user);
            return last ? LABELS[last.type] : null;
        },
        /** Take back the user's last step */
        undo() {
            const index = steps.findLastIndex(step => step.user);
            if (index < 0) return;
            isStale ||= steps.slice(index).some(step => step.type === 'sort');
            steps.splice(index, 1);
            replay();
        },

        /** @returns {Array<Object>} {id, counted, choice, caps, ...details} in the order they were added */
        photos() {
            const all = [...caps.values()];
            return [...photos.values()].map(({ id, choice }) => ({
                ...details.get(id), id, choice, counted: isCounted(id), caps: all.filter(cap => cap.photoId === id)
            }));
        },
        photo: (photoId) => session.photos().find(({ id }) => id === photoId) ?? null,
        /** @returns {Object} The details of a photo, also of a removed one */
        photoInfo: (photoId) => details.get(photoId),
        /** @returns {Array<Object>} The details of all photos, also of removed ones */
        allPhotoInfos: () => [...details.values()],
        cap: (capId) => caps.get(capId) ?? null,

        /** @returns {Array<Object>} Groups with counted caps, largest first */
        groups() {
            const counted = countedPhotos();
            return [...groups.values()].map(group => describeGroup(group, counted)).filter(({ count }) => count > 0)
                .sort((p, q) => q.count - p.count);
        },
        group: (id) => groups.has(id) ? session.groups().find(group => group.id === id) ?? null : null,
        groupIdOf: (capId) => groupOf(capId)?.id ?? null,

        /** @returns {Array<Object>} Counted caps that have no group yet */
        unsortedCaps() {
            const counted = countedPhotos();
            const sorted = new Set([...groups.values()].flatMap(group => group.caps));
            return [...caps.values()].filter(cap => counted.has(cap.photoId) && !sorted.has(cap.id));
        },

        /** @returns {boolean} Whether caps have to be compared: new ones, or groups that were not compared yet */
        needsSorting: () => isStale || session.unsortedCaps().length > 0,

        /** @returns {Array<Object>} The best pictures of every group, to compare new caps with; also uncounted ones */
        bestCaps(perGroup) {
            return [...groups.values()].flatMap(group => describeGroup(group, new Set(photos.keys())).caps.slice(0, perGroup));
        },

        /** @returns {Array<{a: string, b: string, score: number}>} Pairs of groups to ask about, likeliest first */
        suggestions() {
            const visible = new Set(session.groups().filter(group => !group.leftOut).map(({ id }) => id));
            const pairs = new Map();
            for (const { a, b, score } of [...suggested].sort((p, q) => q.score - p.score)) {
                const one = groupOf(a);
                const other = groupOf(b);
                if (!one || !other || one === other || !visible.has(one.id) || !visible.has(other.id)) continue;
                const key = [one.id, other.id].sort().join();
                if (!pairs.has(key) && !areApart(one, other)) pairs.set(key, { a: one.id, b: other.id, score });
            }
            return [...pairs.values()];
        },

        /** @returns {{caps: number, groups: number, photos: number, addedCaps: number, addedGroups: number}} */
        totals() {
            const all = session.groups();
            const added = all.filter(group => !group.leftOut);
            const sum = (list) => list.reduce((total, { count }) => total + count, 0);
            return {
                caps: sum(all), groups: all.length, photos: new Set(all.flatMap(({ photoIds }) => photoIds)).size,
                addedCaps: sum(added), addedGroups: added.length
            };
        }
    };
    return session;
}
