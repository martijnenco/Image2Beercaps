// Reads the photos of a scan one after the other, sorts their caps into groups and compares these with the library.
// The slow parts are passed in; no DOM access here.

import { createBreather, mostTypical } from './capGrouping.js';
import { coarseDistance, restoreCap } from './capMatcher.js';
import { isSameLayout, isSamePicture, layoutFingerprint } from './photoFingerprint.js';
import { createScanSession } from './scanSession.js';

// Caps that are compared with each other at once; each takes about 1 MB meanwhile
const MAX_AT_ONCE = 300;
// Pictures per group that new caps and library caps are compared with
const VIEWS = 3;
const GROUPS_AT_ONCE = 20;
// Caps of a group among which its picture is chosen
const MAX_TYPICAL = 40;

async function describe(caps) {
    const breathe = createBreather();
    const descriptions = [];
    for (const cap of caps) {
        await breathe();
        descriptions.push(restoreCap(cap.summary));
    }
    return descriptions;
}

/**
 * Start a scan
 * @param {Object} parts
 * @param {function(Blob): Promise<Object>} parts.openPhoto - See photoReader.js
 * @param {function(Array, {photos: Array<number>}): Promise<Array<Array<number>>>} parts.groupCaps - See capGrouping.js
 * @param {function(Array): Promise<Array<{a: number, b: number, score: number}>>} parts.suggestMerges - See
 *   capGrouping.js; gets several caps per group
 * @param {function(Array<{id: string, descriptions: Array}>): Promise<Map>} parts.findInLibrary - Library cap per group
 *   id, as {capId, sure}
 * @param {function(Object): Object|null} parts.findKnown - Whether an earlier scan added a photo, see findScannedPhoto
 * @param {function(): void} parts.onChange - Called after every change of the session or the progress
 * @returns {Object} session: see createScanSession. After changing it, call update().
 */
export function createPhotoScan({ openPhoto, groupCaps, suggestMerges, findInLibrary, findKnown, onChange }) {
    const session = createScanSession({ distance: (a, b) => coarseDistance(a.summary, b.summary) });
    const files = new Map();
    const matches = new Map(); // Views of a group -> library match or null
    let activity = null;
    let running = false;
    let closed = false;
    const stop = new AbortController();
    let total = 0; // Photos to read since the last pause, for the progress
    let finished = 0;

    const viewsOf = (group) => group.caps.slice(0, VIEWS);
    const matchKey = (group) => viewsOf(group).map(cap => cap.id).join();
    const setActivity = (value) => {
        activity = value;
        onChange();
    };

    /** Earlier photos that show the same, by a test on two photos */
    function earlierLike(photoId, kind, test) {
        const all = session.photos();
        return all.slice(0, all.findIndex(({ id }) => id === photoId)).filter(test).map(({ id }) => ({ id, kind }));
    }

    async function read({ id }) {
        session.updatePhoto(id, { status: 'reading' });
        setActivity({ type: 'reading', photoId: id });
        const isWanted = () => {
            if (!closed && session.photo(id)) return true;
            session.updatePhoto(id, { status: 'skipped' }); // Read again if the user takes back that it was removed
            return false;
        };
        let opened = null;
        try {
            opened = await openPhoto(files.get(id));
        } catch (error) {
            console.warn('Photo could not be opened:', error);
        }
        try {
            if (!opened) {
                session.updatePhoto(id, { status: 'failed', reason: 'open' });
                return;
            }
            if (closed) return;
            const { width, height, picture } = opened;
            // Keep the first copies when a photo is read again: they may be on screen
            const copies = session.photoInfo(id).preview ? {} : await opened.makeCopies();
            session.updatePhoto(id, { width, height, picture, ...copies });
            if (!isWanted()) return;
            const same = earlierLike(id, 'picture', other => other.picture && isSamePicture(other.picture, picture));
            session.updatePhoto(id, { sameAs: same, known: findKnown({ picture }) });
            onChange();
            if (!session.photo(id).counted) {
                session.updatePhoto(id, { status: 'skipped' });
                return;
            }

            const caps = await opened.findCaps(session.photo(id).capRadius ?? null);
            if (!isWanted()) return;
            session.setCaps(id, caps);
            const layout = layoutFingerprint(caps);
            const alike = same.length ? [] : earlierLike(id, 'layout', other => other.layout && isSameLayout(other.layout, layout));
            session.updatePhoto(id, {
                status: 'done', layout, sameAs: [...same, ...alike], known: findKnown({ picture, layout })
            });
        } catch (error) {
            console.error('Scan error:', error);
            session.updatePhoto(id, { status: 'failed', reason: 'scan' });
        } finally {
            opened?.close();
        }
    }

    /** Show the progress of sorting, but only when the number changes */
    function showSorted(part) {
        const percent = Math.floor(part * 20) * 5;
        if (!closed && percent !== activity?.percent) setActivity({ type: 'sorting', percent });
    }

    /** The cap that looks most like the others becomes the picture of its group, not one with a reflection */
    async function choosePictures() {
        const breathe = createBreather();
        for (const { caps } of session.groups()) {
            await breathe();
            const some = caps.slice(0, MAX_TYPICAL);
            session.setBest(some[mostTypical(some.map(cap => cap.summary), some.map((_, i) => i))].id);
        }
    }

    async function sort() {
        setActivity({ type: 'sorting', percent: 0 });
        const fresh = session.unsortedCaps().slice(0, MAX_AT_ONCE);
        const caps = [...session.bestCaps(VIEWS), ...fresh].sort((p, q) => q.quality - p.quality);
        const photoIds = [...new Set(caps.map(cap => cap.photoId))];
        const photos = caps.map(cap => photoIds.indexOf(cap.photoId));
        let clusters;
        try {
            clusters = await groupCaps(await describe(caps), { photos, signal: stop.signal, onProgress: showSorted });
        } catch (error) {
            if (closed) return;
            console.error('The caps could not be sorted:', error);
            clusters = caps.map((_, i) => [i]);
        }
        if (closed) return;
        session.sortCaps(clusters.map(cluster => cluster.map(i => caps[i].id)));
        if (session.unsortedCaps().length) return;

        await choosePictures();
        const groups = session.groups();
        const pairs = await suggestMerges(groups.map(group => viewsOf(group).map(cap => cap.summary)));
        session.setSuggestions(pairs.map(({ a, b, score }) => ({ a: groups[a].caps[0].id, b: groups[b].caps[0].id, score })));
    }

    async function compareWithLibrary(groups) {
        setActivity({ type: 'comparing' });
        const some = groups.slice(0, GROUPS_AT_ONCE);
        let found = new Map();
        try {
            const clusters = [];
            for (const group of some) clusters.push({ id: group.id, descriptions: await describe(viewsOf(group)) });
            found = await findInLibrary(clusters);
        } catch (error) {
            console.error('The caps could not be compared with the library:', error);
        }
        some.forEach(group => matches.set(matchKey(group), found.get(group.id) ?? null));
    }

    async function run() {
        if (running) return;
        running = true;
        while (!closed) {
            const photos = session.photos();
            const waiting = photos.filter(photo => photo.status === 'waiting');
            total = Math.max(total, finished + waiting.length);
            if (waiting.length) {
                await read(waiting[0]);
                finished++;
                continue;
            }
            total = 0;
            finished = 0;
            if (session.needsSorting()) {
                await sort();
                continue;
            }
            const unmatched = session.groups().filter(group => !matches.has(matchKey(group)));
            if (!unmatched.length) break;
            await compareWithLibrary(unmatched);
        }
        running = false;
        if (!closed) setActivity(null);
    }

    /** Do what the current state needs: read photos that now count, sort new caps */
    function update() {
        for (const photo of session.photos()) {
            if (photo.counted && photo.status === 'skipped') session.updatePhoto(photo.id, { status: 'waiting' });
        }
        onChange();
        run();
    }

    return {
        session,
        update,

        /** @param {Iterable<File>} added - Read one after the other */
        addFiles(added) {
            for (const file of added) files.set(session.addPhoto({ name: file.name }), file);
            update();
        },

        /** Look for caps of a given size in a photo, instead of the size that was found @param {number} capRadius */
        setCapSize(photoId, capRadius) {
            session.updatePhoto(photoId, { capRadius, status: 'waiting' });
            update();
        },

        /** Drop the photos that were not read yet */
        stopReading() {
            session.photos().filter(({ status }) => status === 'waiting').forEach(photo => {
                if (photo.caps.length) session.updatePhoto(photo.id, { status: 'done' });
                else session.dropPhoto(photo.id);
            });
            total = finished + 1;
            onChange();
        },

        /** Library match of a group: {capId, sure}, null if there is none, undefined while it is looked up */
        matchOf: (group) => matches.get(matchKey(group)),

        /** @returns {{type: string, photo: Object|undefined, step: number, steps: number, percent: number|undefined}|null}
         *   What is going on; percent: finished part of sorting */
        activity: () => activity && {
            ...activity, photo: activity.photoId && session.photo(activity.photoId), step: finished + 1, steps: total
        },

        close() {
            closed = true;
            stop.abort();
        }
    };
}
