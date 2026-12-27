// The cap library in memory, with every change written to a backend in order. No DOM or browser storage access.
//
// Changes are plain objects:
//   { type: 'add', cap }, { type: 'update', id, updates }, { type: 'delete', id },
//   { type: 'replace', caps } where caps is an array or a function (current caps) => new caps,
//   { type: 'targetImage', image } where image is a data URL or null
//
// A backend has:
//   load(): Promise<{caps, targetImage}>, loadCaps(): Promise<Array>
//   write(change): Promise<void>  Saves the whole change or nothing; calls must take effect in the order they are made
//   subscribe(callback)           Calls back after another tab has changed the library

/**
 * Apply a change to a list of caps
 * @param {Array} caps - Current caps; not modified
 * @param {Object} change
 * @returns {Array} The resulting caps
 */
export function applyChange(caps, change) {
    switch (change.type) {
        case 'add':
            return [...caps, change.cap];
        case 'update': {
            const index = caps.findIndex(cap => cap.id === change.id);
            return caps.map((cap, i) => i === index ? { ...cap, ...change.updates } : cap);
        }
        case 'delete':
            return caps.filter(cap => cap.id !== change.id);
        case 'replace':
            return typeof change.caps === 'function' ? change.caps(caps) : change.caps;
        default:
            return caps;
    }
}

/**
 * Copy plain data, so that callers cannot modify the library by accident. Image strings are shared, not copied.
 * @param {*} value - JSON-like data
 * @returns {*}
 */
export function copyData(value) {
    if (Array.isArray(value)) return value.map(copyData);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyData(item)]));
}

/**
 * Load the library from a backend and keep it in memory
 * @param {Object} backend - See the top of this file
 * @param {Object} handlers
 * @param {function(): void} handlers.onChange - The library changed other than by a call from this tab:
 *   another tab changed it, or a change could not be saved and was undone
 * @param {function(Array<{error: Error, change: Object}>): void} handlers.onError - Changes could not be saved.
 *   Called once for all changes made in quick succession.
 * @returns {Promise<Object>} The store
 */
export async function createLibraryStore(backend, { onChange, onError }) {
    let changedWhileLoading = false;
    let onOtherTab = () => { changedWhileLoading = true; };
    backend.subscribe(() => onOtherTab());
    const loaded = await backend.load();
    let saved = loaded.caps; // What the backend has
    let current = saved; // The same plus the changes that are still being saved
    let pending = [];
    let failures = [];
    let queue = Promise.resolve(); // Handles results in the order in which the work was started

    let reloading = false;
    let reloadAgain = false;

    function write(change, reportFailure = true) {
        current = applyChange(current, change);
        const entry = { change };
        pending.push(entry);
        // Start now instead of after earlier changes, so that little is lost if the tab closes
        const writing = backend.write(change);
        writing.catch(() => {}); // Handled below, maybe later
        entry.result = queue.then(() => writing).then(() => {
            saved = applyChange(saved, change);
            pending.shift();
            return null;
        }, (error) => {
            pending.shift();
            current = pending.reduce((caps, { change }) => applyChange(caps, change), saved);
            if (reportFailure) failures.push({ error, change });
            return error;
        }).then((error) => {
            if (!pending.length && failures.length) {
                const failed = failures;
                failures = [];
                onChange();
                onError(failed);
            }
            return error;
        });
        queue = entry.result;
        return entry.result;
    }

    function reload() {
        if (reloading) {
            reloadAgain = true;
            return;
        }
        reloading = true;
        const loading = backend.loadCaps();
        loading.catch(() => {});
        queue = queue.then(() => loading).then((caps) => {
            saved = caps;
            current = pending.reduce((list, { change }) => applyChange(list, change), saved);
            onChange();
        }).catch((error) => {
            console.error('Error reading the library after a change in another tab:', error);
        }).then(() => {
            reloading = false;
            if (reloadAgain) {
                reloadAgain = false;
                reload();
            }
        });
    }
    onOtherTab = reload;
    if (changedWhileLoading) reload();

    return {
        targetImage: loaded.targetImage,

        /** @returns {Array} Copy of the caps */
        getCaps: () => copyData(current),

        /** Change the library now and save it in the background; failures go to onError */
        change(change) {
            write(copyChange(change));
        },

        /** Change the library and wait until it is saved. If this rejects, nothing has changed. */
        async changeAndWait(change) {
            const error = await write(copyChange(change), false);
            if (error) throw error;
        },

        /** @returns {boolean} Whether changes are still being saved */
        isSaving: () => pending.length > 0,

        /** Wait for the changes made so far. @returns {Promise<boolean>} Whether all of them were saved */
        async whenSaved() {
            const errors = await Promise.all(pending.map(entry => entry.result));
            return errors.every(error => !error);
        }
    };
}

function copyChange(change) {
    return typeof change.caps === 'function' ? change : copyData(change);
}
