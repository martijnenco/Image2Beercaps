// The "Size" block in the generation settings

import { fromMm, parseSizeSettings, switchSizeMode, toMm } from './targetSize.js';

const STORAGE_KEY = 'beercap_target_size';

/**
 * Connect the size inputs to the saved settings
 * @param {Object} options
 * @param {Function} options.getPlan - () => the current mosaic plan (see planMosaic)
 * @param {Function} options.onChange - Called after the user changed a setting
 * @returns {{getSettings: Function, showPlan: Function}} getSettings() returns the settings;
 *     showPlan(plan) shows the resulting size in the inputs that were left empty
 */
export function setupTargetSize({ getPlan, onChange }) {
    let settings = parseSizeSettings(localStorage.getItem(STORAGE_KEY));

    const fields = document.getElementById('size-fields');
    const capsInput = document.getElementById('size-caps');
    const widthInput = document.getElementById('size-width');
    const heightInput = document.getElementById('size-height');
    const diameterInput = document.getElementById('cap-diameter');

    const render = () => {
        const { mode, unit } = settings;
        document.getElementById(`size-mode-${mode === 'length' ? unit : mode}`).checked = true;
        fields.querySelectorAll('[data-size-mode]').forEach(field => {
            field.classList.toggle('hidden', field.dataset.sizeMode !== mode);
        });
        fields.querySelectorAll('.size-unit').forEach(label => { label.textContent = unit; });

        const show = (input, value) => { input.value = Number.isFinite(value) ? value : ''; };
        const length = mm => (mm === null ? null : fromMm(mm, unit));
        show(capsInput, settings.maxCaps);
        show(widthInput, length(settings.maxWidthMm));
        show(heightInput, length(settings.maxHeightMm));
        show(diameterInput, settings.capDiameterMm);
    };

    const change = next => {
        settings = next;
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        } catch (e) {
            console.warn('Could not save the size settings:', e.message);
        }
        onChange();
    };

    // null when empty, NaN when not a number
    const read = input => {
        if (input.validity.badInput) return NaN;
        return input.value === '' ? null : Number(input.value);
    };
    const readLength = input => {
        const value = read(input);
        return value === null ? null : toMm(value, settings.unit);
    };

    document.querySelectorAll('input[name="size-mode"]').forEach(radio => {
        radio.addEventListener('change', () => {
            const next = switchSizeMode(settings, radio.value, getPlan());
            settings = next;
            render();
            change(next);
        });
    });
    capsInput.addEventListener('input', () => change({ ...settings, maxCaps: read(capsInput) }));
    widthInput.addEventListener('input', () => change({ ...settings, maxWidthMm: readLength(widthInput) }));
    heightInput.addEventListener('input', () => change({ ...settings, maxHeightMm: readLength(heightInput) }));
    diameterInput.addEventListener('input', () => change({ ...settings, capDiameterMm: read(diameterInput) }));

    render();

    return {
        getSettings: () => settings,
        showPlan(plan) {
            const usable = plan && !plan.error;
            capsInput.placeholder = usable ? plan.dimensions.totalCells : 'all';
            widthInput.placeholder = usable ? fromMm(plan.widthMm, plan.unit) : 'auto';
            heightInput.placeholder = usable ? fromMm(plan.heightMm, plan.unit) : 'auto';
        }
    };
}
