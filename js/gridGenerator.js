// Grid calculation and mosaic generation logic

import { findBestMatch, colorDistance } from './colorUtils.js';
import { chooseGrid } from './geometry.js';
import { sampleCellColors } from './imageSampling.js';
import { runSolverJob } from './solverClient.js';
import { prepareRotation } from './capRotation.js';

/**
 * Calculate the grid that best matches the image's aspect ratio without exceeding the total caps
 * @param {number} totalCaps - Total available beercaps
 * @param {number} imageWidth - Original image width
 * @param {number} imageHeight - Original image height
 * @param {string} layout - 'square' or 'hex'
 * @returns {Object} Grid dimensions {width, height, totalCells, layout}
 */
export function calculateGridDimensions(totalCaps, imageWidth, imageHeight, layout = 'hex') {
    const { cols, rows } = chooseGrid(imageWidth / imageHeight, layout, { maxCaps: totalCaps });
    return { width: cols, height: rows, totalCells: cols * rows, layout };
}

/**
 * Generate mosaic grid from target image and beercap inventory
 * @param {HTMLImageElement} targetImage - Target image element
 * @param {Array} beercaps - Array of beercap objects with color and quantity
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout}
 * @returns {Object} Mosaic result {grid, usageStats}
 */
export function generateMosaic(targetImage, beercaps, gridDimensions) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    
    canvas.width = targetImage.naturalWidth || targetImage.width;
    canvas.height = targetImage.naturalHeight || targetImage.height;
    ctx.drawImage(targetImage, 0, 0);
    
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    
    const cellColors = sampleCellColors(imageData, gridDimensions);
    
    // Create working copy of beercaps with remaining counts
    const inventory = beercaps.map(b => ({
        ...b,
        remaining: b.quantity,
        used: 0
    }));
    
    // Generate grid - 2D array of beercap assignments
    const grid = [];
    
    for (let row = 0; row < gridDimensions.height; row++) {
        const gridRow = [];
        for (let col = 0; col < gridDimensions.width; col++) {
            const targetColor = cellColors[row * gridDimensions.width + col].color;
            
            // Find best matching beercap
            const bestMatch = findBestMatch(targetColor, inventory);
            
            if (bestMatch) {
                bestMatch.remaining--;
                bestMatch.used++;
                gridRow.push({
                    beercapId: bestMatch.id,
                    beercapName: bestMatch.name,
                    beercapColor: bestMatch.color,
                    beercapImage: bestMatch.imageData,
                    targetColor: targetColor,
                    row: row,
                    col: col,
                    angle: 0
                });
            } else {
                // No beercaps available - shouldn't happen if grid sized correctly
                gridRow.push({
                    beercapId: null,
                    beercapName: 'EMPTY',
                    beercapColor: { r: 200, g: 200, b: 200 },
                    beercapImage: null,
                    targetColor: targetColor,
                    row: row,
                    col: col,
                    angle: 0
                });
            }
        }
        grid.push(gridRow);
    }
    
    // Calculate usage statistics
    const usageStats = {
        totalCells: gridDimensions.width * gridDimensions.height,
        beercapUsage: inventory.map(b => ({
            id: b.id,
            name: b.name,
            color: b.color,
            originalQuantity: b.quantity,
            used: b.used,
            remaining: b.remaining
        })).filter(b => b.used > 0 || b.originalQuantity > 0),
        totalUsed: inventory.reduce((sum, b) => sum + b.used, 0),
        totalRemaining: inventory.reduce((sum, b) => sum + b.remaining, 0)
    };
    
    return { grid, usageStats };
}

/**
 * Default cost table: color distance between every cell and every cap type
 * @param {Array} cells - Cells {row, col, color}, row by row
 * @param {Array} beercaps - Array of beercap objects with color
 * @returns {Float64Array} Costs, indexed [cell * beercaps.length + type]
 */
export function buildColorCosts(cells, beercaps) {
    const costs = new Float64Array(cells.length * beercaps.length);
    let k = 0;
    for (const cell of cells) {
        for (const beercap of beercaps) {
            costs[k++] = colorDistance(cell.color, beercap.color);
        }
    }
    return costs;
}

/**
 * Generate mosaic using global optimization
 * Finds the assignment of caps to cells with the lowest total cost
 * 
 * @param {HTMLImageElement} targetImage - Target image element
 * @param {Array} beercaps - Array of beercap objects with color and quantity
 * @param {Object} gridDimensions - Grid dimensions {width, height, layout}
 * @param {Function} progressCallback - Optional callback for progress updates
 * @param {Object} [options]
 * @param {Function} [options.buildCosts] - (cells, beercaps, gridDimensions) => cost table (or a promise for one),
 *     laid out like buildColorCosts; any finite numbers, lower = better
 * @param {Function} [options.buildPicture] - (cells, beercaps, gridDimensions) => input of
 *     createPictureScore without costs (or a promise for it). If given, the assignment with the
 *     lowest cost is then improved as a whole picture, see pictureSearch.js
 * @param {boolean} [options.rotateCaps] - Turn each cap to the angle that best continues the image,
 *     and let how well it fits then count when choosing its cell, see rotationSolver.js.
 *     Grid cells hold the angle: degrees, clockwise on screen, 0 = cap image as stored
 * @param {string} [options.costKind] - What the costs are, so that artwork can be added to them:
 *     'distance' (like buildColorCosts) or 'oklab' (like buildLegibilityCosts)
 * @returns {Promise<Object>} Mosaic result {grid, usageStats}
 */
export async function generateMosaicOptimized(targetImage, beercaps, gridDimensions, progressCallback = null, { buildCosts = buildColorCosts, buildPicture = null, rotateCaps = false, costKind = 'distance' } = {}) {
    // Helper to yield control to the browser for UI updates
    const yieldToUI = () => new Promise(resolve => setTimeout(resolve, 0));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    
    canvas.width = targetImage.naturalWidth || targetImage.width;
    canvas.height = targetImage.naturalHeight || targetImage.height;
    ctx.drawImage(targetImage, 0, 0);
    
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    
    const numCells = gridDimensions.width * gridDimensions.height;
    
    // Step 1: Extract target colors for all cells
    if (progressCallback) {
        progressCallback('Analyzing image colors...', 10);
        await yieldToUI();
    }
    
    const cellColors = sampleCellColors(imageData, gridDimensions);
    
    // Step 2: Cost of every cap type in every cell
    if (progressCallback) {
        progressCallback('Comparing caps...', 20);
        await yieldToUI();
    }
    
    const capacities = beercaps.map(b => Math.max(0, Math.ceil(Number(b.quantity) || 0)));
    const totalCaps = capacities.reduce((sum, count) => sum + count, 0);
    if (totalCaps < numCells) {
        console.warn(`Not enough beercaps: ${totalCaps} available, ${numCells} needed`);
    }
    
    const costs = await buildCosts(cellColors, beercaps, gridDimensions);
    const picture = buildPicture ? await buildPicture(cellColors, beercaps, gridDimensions) : null;
    
    // Step 3: Assignment, as a beercap index per cell
    if (progressCallback) {
        progressCallback('Optimizing assignments...', 30);
        await yieldToUI();
    }
    
    const rotation = rotateCaps ? await prepareRotation(imageData, gridDimensions, beercaps, costKind) : null;
    const jobName = rotation ? 'solveWithRotation' : picture ? 'solvePicture' : 'solveByType';
    const solution = await runSolverJob(jobName, {
        costs,
        cellCount: numCells,
        typeCount: beercaps.length,
        capacities,
        ...(picture && { picture }),
        ...(rotation && { rotation })
    }, fraction => {
        if (progressCallback) {
            progressCallback('Optimizing assignments...', 30 + Math.round(fraction * 50));
        }
    });
    const assignments = rotation ? solution.assignment : solution;
    const angles = rotation ? solution.angles : null;
    
    // Step 4: Build the grid from assignments
    if (progressCallback) {
        progressCallback('Building mosaic grid...', 90);
        await yieldToUI();
    }
    
    // Track usage per beercap
    const usageCount = new Map();
    beercaps.forEach(b => usageCount.set(b.id, 0));
    
    const grid = [];
    for (let row = 0; row < gridDimensions.height; row++) {
        const gridRow = [];
        for (let col = 0; col < gridDimensions.width; col++) {
            const cellIndex = row * gridDimensions.width + col;
            const cap = beercaps[assignments[cellIndex]];
            
            if (cap) {
                usageCount.set(cap.id, (usageCount.get(cap.id) || 0) + 1);
                
                gridRow.push({
                    beercapId: cap.id,
                    beercapName: cap.name,
                    beercapColor: cap.color,
                    beercapImage: cap.imageData,
                    targetColor: cellColors[cellIndex].color,
                    row: row,
                    col: col,
                    angle: angles ? angles[cellIndex] : 0
                });
            } else {
                // Fallback for unassigned cells
                gridRow.push({
                    beercapId: null,
                    beercapName: 'EMPTY',
                    beercapColor: { r: 200, g: 200, b: 200 },
                    beercapImage: null,
                    targetColor: cellColors[cellIndex].color,
                    row: row,
                    col: col,
                    angle: 0
                });
            }
        }
        grid.push(gridRow);
    }
    
    // Step 5: Calculate usage statistics
    if (progressCallback) {
        progressCallback('Calculating statistics...', 95);
        await yieldToUI();
    }
    
    const usageStats = {
        totalCells: numCells,
        beercapUsage: beercaps.map(b => ({
            id: b.id,
            name: b.name,
            color: b.color,
            originalQuantity: b.quantity,
            used: usageCount.get(b.id) || 0,
            remaining: b.quantity - (usageCount.get(b.id) || 0)
        })).filter(b => b.used > 0 || b.originalQuantity > 0),
        totalUsed: Array.from(usageCount.values()).reduce((sum, count) => sum + count, 0),
        totalRemaining: beercaps.reduce((sum, b) => sum + b.quantity, 0) - 
                        Array.from(usageCount.values()).reduce((sum, count) => sum + count, 0)
    };
    
    // Calculate total color error for comparison
    let totalError = 0;
    for (let i = 0; i < numCells; i++) {
        const cap = beercaps[assignments[i]];
        if (cap) {
            totalError += colorDistance(cellColors[i].color, cap.color);
        }
    }
    usageStats.totalColorError = totalError;
    usageStats.avgColorError = totalError / numCells;
    
    if (progressCallback) {
        progressCallback('Complete!', 100);
        await yieldToUI();
    }
    
    return { grid, usageStats };
}

/**
 * Create a unique ID to beercap code mapping for the reference grid
 * @param {Array} beercaps - Array of beercap objects
 * @returns {Map} Map of beercap ID to short code
 */
export function createBeercapCodes(beercaps) {
    const codes = new Map();
    
    beercaps.forEach((beercap, index) => {
        // Create a short code like A, B, C... AA, AB, etc.
        let code = '';
        let n = index;
        do {
            code = String.fromCharCode(65 + (n % 26)) + code;
            n = Math.floor(n / 26) - 1;
        } while (n >= 0);
        
        codes.set(beercap.id, code);
    });
    
    return codes;
}

/**
 * Convert grid to CSV format
 * @param {Array} grid - 2D grid of beercap assignments
 * @param {Map} codes - Beercap ID to code mapping
 * @returns {string} CSV string
 */
export function gridToCSV(grid, codes) {
    const rows = grid.map(row => 
        row.map(cell => codes.get(cell.beercapId) || '-').join(',')
    );
    return rows.join('\n');
}

/**
 * Generate legend for beercap codes
 * @param {Array} beercaps - Array of beercap objects
 * @param {Map} codes - Beercap ID to code mapping
 * @returns {Array} Array of {code, name, color} objects
 */
export function generateLegend(beercaps, codes) {
    return beercaps.map(b => ({
        code: codes.get(b.id),
        name: b.name,
        color: b.color,
        imageData: b.imageData
    }));
}

