// The "Print Template" settings below the output tabs, and printing itself

import { planPrint, describePages, PAPERS } from './printLayout.js';
import { buildPrintPages, neededCaps } from './printPages.js';

const STORAGE_KEY = 'beercap_print';

const DESCRIPTIONS = {
    life: 'Every cap at its real size, with its code, its picture and an arrow at its top. Tape the pages together and ' +
        'put the caps on them. In the print dialog, choose 100% or “Actual size”, not “Fit to page”.',
    compact: 'The same plan scaled down to a few pages, to look at while you place the caps.'
};

/**
 * Connect the print settings
 * @returns {{setMosaic: Function}} setMosaic({grid, codes, layout, capDiameterMm}) sets what is printed
 */
export function setupPrintPlan() {
    const panel = document.getElementById('print-plan');
    const toggleButton = document.getElementById('print-plan-btn');
    const printButton = document.getElementById('print-btn');
    const pageCount = document.getElementById('print-page-count');
    const paperSelect = document.getElementById('print-paper');
    const picturesSelect = document.getElementById('print-pictures');
    const formats = [...panel.querySelectorAll('input[name="print-format"]')];
    const printText = printButton.textContent;

    let mosaic = null;
    let plan = null;
    let printed = null;
    let busy = false;

    const read = () => ({
        format: formats.find(radio => radio.checked).value,
        paper: paperSelect.value,
        pictures: picturesSelect.value
    });

    const update = () => {
        const { format, paper } = read();
        document.getElementById('print-description').textContent = DESCRIPTIONS[format];
        if (!mosaic) return;
        plan = planPrint({
            cols: mosaic.grid[0].length,
            rows: mosaic.grid.length,
            layout: mosaic.layout,
            capDiameterMm: mosaic.capDiameterMm,
            capTypes: neededCaps(mosaic.grid, mosaic.codes).length,
            format,
            paper
        });
        const capSize = format === 'life' ? `\nCap diameter: ${Number(mosaic.capDiameterMm.toFixed(2))} mm` : '';
        pageCount.textContent = describePages(plan, paper) + capSize;
        printButton.disabled = busy || plan.tooManyPages;
    };

    const cleanUp = () => {
        printed?.dispose();
        printed = null;
        document.documentElement.classList.remove('printing-template');
    };

    const print = async () => {
        busy = true;
        update();
        cleanUp();
        const { totalPages, pageWidth, pageHeight } = plan;
        try {
            printed = await buildPrintPages(plan, mosaic, read().pictures, done => {
                printButton.textContent = `Preparing page ${done} of ${totalPages}`;
            });
            // Only while printing the template, so that the reference grid still prints as usual
            const pageStyle = document.createElement('style');
            pageStyle.textContent = `@page { size: ${pageWidth}mm ${pageHeight}mm; margin: 0; }`;
            printed.element.prepend(pageStyle);
            document.body.appendChild(printed.element);
            document.documentElement.classList.add('printing-template');

            // Some browsers report the end of printing while the dialog is still open, so the pages
            // stay until the app is used again
            window.addEventListener('afterprint', () => {
                const events = ['pointermove', 'pointerdown', 'keydown'];
                const finish = () => {
                    events.forEach(name => window.removeEventListener(name, finish, true));
                    cleanUp();
                };
                events.forEach(name => window.addEventListener(name, finish, true));
            }, { once: true });
            window.print();
        } catch (error) {
            console.error('Error preparing the pages:', error);
            cleanUp();
            alert('Could not prepare the pages. Please try again.');
        } finally {
            busy = false;
            printButton.textContent = printText;
            update();
        }
    };

    let saved = {};
    try {
        saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
    } catch {
        // Unreadable settings count as none
    }
    (formats.find(radio => radio.value === saved.format) ?? formats[0]).checked = true;
    if (Object.hasOwn(PAPERS, saved.paper ?? '')) paperSelect.value = saved.paper;
    if (['full', 'faint', 'outline'].includes(saved.pictures)) picturesSelect.value = saved.pictures;
    update();

    [...formats, paperSelect, picturesSelect].forEach(input => input.addEventListener('change', () => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(read()));
        } catch (e) {
            console.warn('Could not save the print settings:', e.message);
        }
        update();
    }));
    toggleButton.addEventListener('click', () => {
        const hidden = panel.classList.toggle('hidden');
        toggleButton.setAttribute('aria-expanded', String(!hidden));
    });
    printButton.addEventListener('click', print);

    return {
        setMosaic(next) {
            mosaic = next;
            update();
        }
    };
}
