// Shows how to turn the caps in the reference grid and the legend.
// Angles are always given to people as whole degrees clockwise, 0 = the cap as pictured in the legend.

/**
 * Angle as shown to people
 * @param {number} [angle] - Angle of a grid cell in degrees, clockwise
 * @returns {number} Whole degrees, 0 to 359
 */
export function wholeDegrees(angle) {
    return ((Math.round(angle || 0) % 360) + 360) % 360;
}

/**
 * Instruction for one cap
 * @param {number} [angle] - Angle of a grid cell in degrees, clockwise
 * @returns {string} For example "turn 105° clockwise"; empty for a cap that isn't turned
 */
export function describeAngle(angle) {
    const degrees = wholeDegrees(angle);
    return degrees ? `turn ${degrees}° clockwise` : '';
}

/**
 * Whether any cap in the grid is turned
 * @param {Array} grid - 2D grid of beercap assignments
 * @returns {boolean}
 */
export function hasTurnedCaps(grid) {
    return grid.some(row => row.some(cell => wholeDegrees(cell.angle) !== 0));
}

/**
 * Mark in every turned cell of the reference table where the cap's top goes.
 * The panel around the table gets the class "has-turned-caps" if there are any,
 * which shows the explanation and the tops in the legend.
 * @param {HTMLElement} container - Element that holds the reference table
 * @param {Array} grid - 2D grid of beercap assignments
 */
export function markTurnedCaps(container, grid) {
    container.closest('.tab-panel').classList.toggle('has-turned-caps', hasTurnedCaps(grid));

    // Lets the print styles scale wide grids to the page
    container.style.setProperty('--columns', grid[0].length);

    const rows = container.querySelectorAll('tr:not(:first-child)');
    grid.forEach((row, rowIndex) => {
        const cells = rows[rowIndex].querySelectorAll('td:not(.spacer)');
        row.forEach((cell, colIndex) => {
            const instruction = describeAngle(cell.angle);
            if (!instruction) return;
            const mark = document.createElement('span');
            mark.className = 'cap-top-mark';
            mark.style.transform = `rotate(${wholeDegrees(cell.angle)}deg)`;
            cells[colIndex].appendChild(mark);
            cells[colIndex].title += `, ${instruction}`;
        });
    });
}

/**
 * Add each cap's picture to the legend, upright as stored
 * @param {HTMLElement} container - Element that holds the legend items
 * @param {Array} legend - Result of generateLegend, in the order of the items
 */
export function addLegendPictures(container, legend) {
    const items = container.querySelectorAll('.legend-item');
    legend.forEach(({ imageData }, i) => {
        if (!imageData) return;
        const picture = document.createElement('span');
        picture.className = 'legend-picture';
        const image = document.createElement('img');
        image.alt = '';
        image.addEventListener('error', () => picture.remove());
        image.src = imageData;
        picture.appendChild(image);
        items[i].querySelector('.legend-code').after(picture);
    });
}
