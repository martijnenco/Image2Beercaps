// Export and Import buttons of the cap library

import { getBeercaps, replaceBeercaps, isStorageFullError } from './storage.js';
import { exportLibrary, readLibraryFile, planImport, LibraryFileError, MAX_FILE_SIZE } from './libraryTransfer.js';

/**
 * Connect the export and import controls
 * @param {function(): void} onLibraryChanged - Called after an import has been saved
 */
export function setupLibraryTransfer(onLibraryChanged) {
    const modal = document.getElementById('import-modal');
    const importBtn = document.getElementById('import-library-btn');
    const fileInput = document.getElementById('import-library-input');
    const confirmBtn = document.getElementById('import-confirm');
    let incoming = null;

    const close = () => {
        modal.classList.remove('active');
        incoming = null;
    };

    document.getElementById('export-library-btn').addEventListener('click', handleExport);
    importBtn.addEventListener('click', () => fileInput.click());
    document.getElementById('import-modal-close').addEventListener('click', close);
    document.getElementById('import-cancel').addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });

    fileInput.addEventListener('change', async () => {
        const file = fileInput.files[0];
        if (!file) return;

        importBtn.disabled = true;
        try {
            if (file.size > MAX_FILE_SIZE) throw new LibraryFileError('The file is too large.');
            incoming = await readLibraryFile(new Uint8Array(await file.arrayBuffer()));
            showSummary(file.name, await getBeercaps(), incoming);
            modal.classList.add('active');
        } catch (e) {
            reportError('Nothing was imported.', e);
        } finally {
            importBtn.disabled = false;
            fileInput.value = ''; // So that the same file can be chosen again
        }
    });

    confirmBtn.addEventListener('click', async () => {
        if (!incoming) return;
        const mode = modal.querySelector('input[name="import-mode"]:checked').value;
        confirmBtn.disabled = true;
        try {
            // Plan again with the stored library: it may have changed in another tab since the summary
            const library = incoming;
            await replaceBeercaps(current => planImport(current, library, mode).caps);
            close();
            onLibraryChanged();
        } catch (e) {
            reportError('Nothing was imported and your library is unchanged.', e);
        } finally {
            confirmBtn.disabled = false;
        }
    });
}

async function handleExport() {
    try {
        const caps = await getBeercaps();
        if (caps.length === 0) {
            alert('Your library is empty, so there is nothing to export.');
            return;
        }
        const now = new Date();
        const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
        const link = document.createElement('a');
        link.download = `beercap-library-${day}.zip`;
        link.href = URL.createObjectURL(new Blob([exportLibrary(caps, now)], { type: 'application/zip' }));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000); // Some browsers start the download late
    } catch (e) {
        reportError('The library could not be exported.', e);
    }
}

function showSummary(fileName, existing, incoming) {
    const merge = planImport(existing, incoming, 'merge');
    const setText = (id, text) => { document.getElementById(id).textContent = text; };

    setText('import-overview', `${fileName} has ${countCaps(incoming)}. Your library has ${countCaps(existing)}.`);
    setText('import-merge-summary', [
        merge.added.length ? `Adds ${countCaps(merge.added)}.` : 'Adds nothing new.',
        merge.kept.length ? `${countTypes(merge.kept)} already in your library: kept as is, quantities do not change.` : ''
    ].join(' '));
    setText('import-replace-summary', existing.length
        ? `Removes all ${countCaps(existing)} in your library and uses the ${countCaps(incoming)} from the file.`
        : `Uses the ${countCaps(incoming)} from the file.`);
    document.querySelector('input[name="import-mode"][value="merge"]').checked = true;
}

function countTypes(caps) {
    return `${caps.length} cap ${caps.length === 1 ? 'type' : 'types'}`;
}

function countCaps(caps) {
    const total = caps.reduce((sum, cap) => sum + (cap.quantity || 0), 0);
    return `${countTypes(caps)} (${total} ${total === 1 ? 'cap' : 'caps'})`;
}

function reportError(outcome, e) {
    let reason = 'Something went wrong. Please try again.';
    if (e instanceof LibraryFileError) {
        reason = e.message;
    } else if (isStorageFullError(e)) {
        reason = "There is not enough room in this browser's storage.";
    } else {
        console.error(outcome, e);
    }
    alert(`${outcome}\n\n${reason}`);
}
