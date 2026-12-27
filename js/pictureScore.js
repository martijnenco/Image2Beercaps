// Scores a finished mosaic as a picture (lower = better), instead of cell by cell.
//
// The score is a sum of terms:
// - tone: the given cost of each cap in its cell. Keeps tones and colors anchored.
// - evenness: error of the mosaic averaged over each cell and the cells around it, so that a cap
//   that is too dark can be balanced by one next to it that is too light. The average doesn't reach
//   across edges of the image: errors on the two sides of an outline must not cancel out.
// - neighbours: error of the difference between touching cells.
// - outlines: error of the difference between the two sides of an edge in the image. Counts by how
//   strong the edge is. Where the sides differ in color but hardly in lightness, color counts more.
//
// Every term except tone is a weighted sum of squared errors of linear combinations of cells.
// Together they are one quadratic function of the errors (cap minus target) of all cells:
// sum of error[i] * Q[i, k] * error[k]. Q is only non-zero for cells close to each other. With the
// products Q * error at hand, the effect of any swap is known without visiting other cells.

import { cellNeighbours } from './geometry.js';

export const PICTURE_WEIGHTS = {
    evenness: 1.5,
    neighbours: 0.1,
    outlines: 0.5
};

// Weight of squared color (a, b) errors in the evenness and neighbours terms; lightness counts 1
const COLOR_WEIGHT = 0.1;
// The same for outlines without any lightness difference
const OUTLINE_COLOR_WEIGHT = 0.5;
// OKLab distance at which an edge in the image gets half of the full outline weight
const EDGE_DISTANCE = 0.1;
// OKLab distance at which cells hardly count as belonging to the same area any more
const AREA_DISTANCE = 0.1;

// Farthest rows / columns that share a term: the outline term combines two touching cells
// and their neighbours
const REACH = 3;
const SPAN = 2 * REACH + 1;
const STENCIL = SPAN * SPAN;
const CENTRE = REACH * SPAN + REACH;

/**
 * Prepare the score for one mosaic
 * @param {Object} picture
 * @param {number} picture.cols - Caps per row
 * @param {number} picture.rows - Number of rows
 * @param {string} picture.layout - 'square' or 'hex'
 * @param {ArrayLike<number>} picture.targets - OKLab color to aim for per cell: L, a, b, L, a, b...
 * @param {ArrayLike<number>} picture.capColors - OKLab color per cap type: L, a, b, L, a, b...
 * @param {ArrayLike<number>} picture.costs - Tone term, indexed [cell * typeCount + type]
 * @param {ArrayLike<number>} [picture.importance] - Weight per cell (default 1)
 * @param {Object} [picture.weights] - Weights of the terms, see PICTURE_WEIGHTS
 * @returns {PictureScore}
 */
export function createPictureScore(picture) {
    return new PictureScore(picture);
}

class PictureScore {
    constructor({ cols, rows, layout, targets, capColors, costs, importance = null, weights = {} }) {
        this.cols = cols;
        this.cellCount = cols * rows;
        this.typeCount = capColors.length / 3;
        this.targets = targets;
        this.capColors = capColors;
        this.costs = costs;
        this.importance = importance || new Float64Array(this.cellCount).fill(1);

        // Q for lightness and for color, as a (2 * REACH + 1)² block of nearby cells per cell
        this.lightness = new Float64Array(this.cellCount * STENCIL);
        this.color = new Float64Array(this.cellCount * STENCIL);
        this.rowOf = new Int32Array(this.cellCount);
        this.colOf = new Int32Array(this.cellCount);
        for (let i = 0; i < this.cellCount; i++) {
            this.rowOf[i] = Math.floor(i / cols);
            this.colOf[i] = i % cols;
        }
        this.neighbours = Array.from({ length: this.cellCount }, (_, i) =>
            cellNeighbours(this.rowOf[i], this.colOf[i], cols, rows, layout).map(n => n.row * cols + n.col));
        this.#addTerms({ ...PICTURE_WEIGHTS, ...weights }, layout === 'hex' ? 6 : 4);

        this.assignment = new Int32Array(this.cellCount).fill(-1);
        this.errors = new Float64Array(this.cellCount * 3);
        this.products = new Float64Array(this.cellCount * 3); // Q * errors
    }

    // Add weight * (sum of factors[n] * error[cells[n]])² to the score
    #addSquare(cells, factors, lightnessWeight, colorWeight) {
        for (let m = 0; m < cells.length; m++) {
            for (let n = 0; n < cells.length; n++) {
                const at = this.#stencilIndex(cells[m], cells[n]);
                const product = factors[m] * factors[n];
                this.lightness[at] += lightnessWeight * product;
                this.color[at] += colorWeight * product;
            }
        }
    }

    #stencilIndex(i, k) {
        const row = this.rowOf[k] - this.rowOf[i];
        const col = this.colOf[k] - this.colOf[i];
        return i * STENCIL + CENTRE + row * SPAN + col;
    }

    // Average over a cell and its neighbours, as far as they belong to the same area of the image
    #findAreas(maxNeighbours) {
        return this.neighbours.map((around, i) => {
            const factors = around.map(k => {
                const { lightness2, color2 } = this.#targetDifference(i, k);
                return Math.exp(-(lightness2 + color2) / AREA_DISTANCE ** 2) / (maxNeighbours + 1);
            });
            // Neighbours that are missing or in another area count as copies of the cell itself,
            // so in total every cell counts the same
            const own = 1 - factors.reduce((sum, factor) => sum + factor, 0);
            return { cells: [i, ...around], factors: [own, ...factors] };
        });
    }

    #targetDifference(i, k) {
        const { targets } = this;
        return {
            lightness2: (targets[i * 3] - targets[k * 3]) ** 2,
            color2: (targets[i * 3 + 1] - targets[k * 3 + 1]) ** 2 +
                (targets[i * 3 + 2] - targets[k * 3 + 2]) ** 2
        };
    }

    #addTerms({ evenness, neighbours, outlines }, maxNeighbours) {
        const { importance } = this;
        const areas = this.#findAreas(maxNeighbours);
        for (let i = 0; i < this.cellCount; i++) {
            const area = areas[i];
            const even = evenness * importance[i];
            this.#addSquare(area.cells, area.factors, even, even * COLOR_WEIGHT);

            for (const k of this.neighbours[i]) {
                if (k < i) continue; // each pair once
                const pair = (importance[i] + importance[k]) / 2;
                const near = neighbours * pair;
                this.#addSquare([i, k], [1, -1], near, near * COLOR_WEIGHT);

                const { lightness2, color2 } = this.#targetDifference(i, k);
                const distance2 = lightness2 + color2;
                if (distance2 === 0) continue;
                const edge = outlines * pair * distance2 / (distance2 + EDGE_DISTANCE ** 2);
                const colorWeight = COLOR_WEIGHT + (OUTLINE_COLOR_WEIGHT - COLOR_WEIGHT) * color2 / distance2;
                this.#addSquare(
                    [...area.cells, ...areas[k].cells],
                    [...area.factors, ...areas[k].factors.map(factor => -factor)],
                    edge,
                    edge * colorWeight
                );
            }
        }
    }

    /**
     * Start from an assignment
     * @param {ArrayLike<number>} assignment - Type per cell, or -1 for a cell without a cap (such
     *     cells count as having no error)
     */
    setAssignment(assignment) {
        this.assignment.fill(-1);
        this.errors.fill(0);
        this.products.fill(0);
        for (let i = 0; i < this.cellCount; i++) {
            const type = assignment[i];
            if (type < 0) continue;
            this.assignment[i] = type;
            for (let c = 0; c < 3; c++) {
                this.errors[i * 3 + c] = this.capColors[type * 3 + c] - this.targets[i * 3 + c];
            }
            this.#addProducts(i, this.errors[i * 3], this.errors[i * 3 + 1], this.errors[i * 3 + 2]);
        }
    }

    #addProducts(cell, dL, dA, dB) {
        const { cols, cellCount, lightness, color, products } = this;
        const row = this.rowOf[cell];
        const col = this.colOf[cell];
        const firstCol = Math.max(-REACH, -col);
        const lastCol = Math.min(REACH, cols - 1 - col);
        for (let r = -REACH; r <= REACH; r++) {
            const base = (row + r) * cols + col;
            if (base < 0 || base - col >= cellCount) continue;
            // Q is symmetric, so this cell's row of Q is also its column
            const at = cell * STENCIL + CENTRE + r * SPAN;
            for (let c = firstCol; c <= lastCol; c++) {
                const k = (base + c) * 3;
                const colorWeight = color[at + c];
                products[k] += lightness[at + c] * dL;
                products[k + 1] += colorWeight * dA;
                products[k + 2] += colorWeight * dB;
            }
        }
    }

    /** @returns {number} Score of the current assignment */
    total() {
        let sum = 0;
        for (let i = 0; i < this.cellCount; i++) {
            const type = this.assignment[i];
            if (type < 0) continue;
            sum += this.importance[i] * this.costs[i * this.typeCount + type];
        }
        for (let n = 0; n < this.errors.length; n++) sum += this.errors[n] * this.products[n];
        return sum;
    }

    /**
     * Change of the score if the cap in a filled cell is replaced
     * @param {number} cell - Cell index
     * @param {number} type - New cap type
     * @returns {number} Negative = better
     */
    replaceDelta(cell, type) {
        const { capColors, products, assignment, costs, typeCount } = this;
        const old = assignment[cell];
        const dL = capColors[type * 3] - capColors[old * 3];
        const dA = capColors[type * 3 + 1] - capColors[old * 3 + 1];
        const dB = capColors[type * 3 + 2] - capColors[old * 3 + 2];
        const own = cell * STENCIL + CENTRE;
        return this.importance[cell] * (costs[cell * typeCount + type] - costs[cell * typeCount + old]) +
            2 * (dL * products[cell * 3] + dA * products[cell * 3 + 1] + dB * products[cell * 3 + 2]) +
            this.lightness[own] * dL * dL + this.color[own] * (dA * dA + dB * dB);
    }

    /**
     * Change of the score if two filled cells swap caps
     * @param {number} i - Cell index
     * @param {number} k - Another cell index
     * @returns {number} Negative = better
     */
    swapDelta(i, k) {
        const typeI = this.assignment[i];
        const typeK = this.assignment[k];
        let delta = this.replaceDelta(i, typeK) + this.replaceDelta(k, typeI);
        const row = this.rowOf[k] - this.rowOf[i];
        const col = this.colOf[k] - this.colOf[i];
        if (row >= -REACH && row <= REACH && col >= -REACH && col <= REACH) {
            const { capColors } = this;
            const at = i * STENCIL + CENTRE + row * SPAN + col;
            const dL = capColors[typeK * 3] - capColors[typeI * 3];
            const dA = capColors[typeK * 3 + 1] - capColors[typeI * 3 + 1];
            const dB = capColors[typeK * 3 + 2] - capColors[typeI * 3 + 2];
            delta -= 2 * (this.lightness[at] * dL * dL + this.color[at] * (dA * dA + dB * dB));
        }
        return delta;
    }

    /**
     * Replace the cap in a filled cell
     * @param {number} cell - Cell index
     * @param {number} type - New cap type
     */
    replace(cell, type) {
        const { capColors, errors, assignment } = this;
        const old = assignment[cell];
        const dL = capColors[type * 3] - capColors[old * 3];
        const dA = capColors[type * 3 + 1] - capColors[old * 3 + 1];
        const dB = capColors[type * 3 + 2] - capColors[old * 3 + 2];
        assignment[cell] = type;
        errors[cell * 3] += dL;
        errors[cell * 3 + 1] += dA;
        errors[cell * 3 + 2] += dB;
        this.#addProducts(cell, dL, dA, dB);
    }

    /**
     * Swap the caps of two filled cells
     * @param {number} i - Cell index
     * @param {number} k - Another cell index
     */
    swap(i, k) {
        const typeI = this.assignment[i];
        this.replace(i, this.assignment[k]);
        this.replace(k, typeI);
    }
}
