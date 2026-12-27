// Improves a mosaic as a whole picture by swapping caps between cells and using spare caps

import { createPictureScore } from './pictureScore.js';
import { fitTones } from './toneFit.js';
import { solveByType } from './typeSolver.js';

// Random moves per cell, and the most for one mosaic
const MOVES_PER_CELL = 4000;
const MAX_MOVES = 16e6;

// Most moves tried in the final pass over all pairs of cells
const MAX_FINAL_MOVES = 60e6;

// Moves that worsen the score by about "temperature" are still often accepted. It falls from
// the first to the second share of the average score per cell.
const START_TEMPERATURE = 0.3;
const END_TEMPERATURE = 0.003;

// Rounds of adapting the tones to the caps
const TONE_ROUNDS = 2;

const PROGRESS_STEPS = 100;
const SOLVER_PROGRESS_SHARE = 0.2;
const SEED = 1;

/** Small random number generator (mulberry32), so that the same input gives the same mosaic */
function createRandom(seed) {
    let state = seed | 0;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Improve an assignment by simulated annealing: random moves, at first also some that make the
 * picture worse, then only improvements. Never returns anything with a worse score than the start.
 * Cells without a cap stay empty.
 *
 * @param {Object} problem
 * @param {Object} problem.picture - See createPictureScore
 * @param {ArrayLike<number>} problem.capacities - Available caps per type
 * @param {ArrayLike<number>} problem.assignment - Type per cell to start from, -1 = no cap
 * @param {number} [problem.seed] - Seed for the random moves
 * @param {number} [problem.moves] - Number of random moves
 * @param {Function} [problem.onProgress] - Called with the finished fraction (0 to 1)
 * @returns {{assignment: Int32Array, startScore: number, score: number}} Improved assignment
 */
export function improvePicture({ picture, capacities, assignment, seed = SEED, moves = null, onProgress = () => {} }) {
    const score = createPictureScore(picture);
    score.setAssignment(assignment);
    const startScore = score.total();
    let best = Int32Array.from(assignment);
    let bestScore = startScore;

    const spare = Array.from(capacities);
    const filled = [];
    assignment.forEach((type, cell) => {
        if (type < 0) return;
        spare[type]--;
        filled.push(cell);
    });
    const types = spare.map((_, type) => type).filter(type => capacities[type] > 0);
    if (filled.length < 2 || types.length < 2 || !(startScore > 0)) {
        onProgress(1);
        return { assignment: best, startScore, score: startScore };
    }

    const random = createRandom(seed);
    const pick = list => list[Math.floor(random() * list.length)];

    // Cells per type, to find a partner for a wanted type
    const current = score.assignment;
    const members = spare.map(() => []);
    const position = new Int32Array(current.length);
    const addMember = cell => {
        const list = members[current[cell]];
        position[cell] = list.length;
        list.push(cell);
    };
    const removeMember = cell => {
        const list = members[current[cell]];
        const last = list.pop();
        if (last !== cell) {
            list[position[cell]] = last;
            position[last] = position[cell];
        }
    };
    filled.forEach(addMember);

    const replace = (cell, type) => {
        removeMember(cell);
        spare[current[cell]]++;
        spare[type]--;
        score.replace(cell, type);
        addMember(cell);
    };
    const swap = (i, k) => {
        removeMember(i);
        removeMember(k);
        score.swap(i, k);
        addMember(i);
        addMember(k);
    };
    const keepIfBest = () => {
        const total = score.total();
        if (total < bestScore) {
            bestScore = total;
            best = Int32Array.from(current);
        }
    };

    const moveCount = moves ?? Math.min(MAX_MOVES, filled.length * MOVES_PER_CELL);
    const perCell = startScore / filled.length;
    const cooling = Math.log(END_TEMPERATURE / START_TEMPERATURE);
    const stepLength = Math.max(1, Math.ceil(moveCount / PROGRESS_STEPS));
    for (let done = 0; done < moveCount;) {
        const temperature = perCell * START_TEMPERATURE * Math.exp(cooling * done / moveCount);
        const stepEnd = Math.min(moveCount, done + stepLength);
        for (; done < stepEnd; done++) {
            const cell = pick(filled);
            // Choosing the type first gives scarce caps as many chances as abundant ones
            const type = done % 2 ? pick(types) : current[pick(filled)];
            if (type === current[cell]) continue;
            const useSpare = spare[type] > 0 && (members[type].length === 0 || random() < 0.5);
            if (!useSpare && members[type].length === 0) continue;
            const partner = useSpare ? -1 : pick(members[type]);
            const delta = useSpare ? score.replaceDelta(cell, type) : score.swapDelta(cell, partner);
            if (delta <= 0 || random() < Math.exp(-delta / temperature)) {
                if (useSpare) replace(cell, type);
                else swap(cell, partner);
            }
        }
        keepIfBest();
        onProgress(0.9 * done / moveCount);
    }

    // Make the best move of each cell until nothing improves any more
    const tolerance = 1e-9 * perCell;
    let left = MAX_FINAL_MOVES;
    for (let improved = true; improved && left > 0;) {
        improved = false;
        for (const cell of filled) {
            if (left <= 0) break;
            left -= filled.length + types.length;
            let bestDelta = -tolerance;
            let bestType = -1;
            let partner = -1;
            for (const type of types) {
                if (spare[type] <= 0 || type === current[cell]) continue;
                const delta = score.replaceDelta(cell, type);
                if (delta < bestDelta) {
                    bestDelta = delta;
                    bestType = type;
                }
            }
            for (const other of filled) {
                if (current[other] === current[cell]) continue;
                const delta = score.swapDelta(cell, other);
                if (delta < bestDelta) {
                    bestDelta = delta;
                    partner = other;
                }
            }
            if (partner >= 0) swap(cell, partner);
            else if (bestType >= 0) replace(cell, bestType);
            else continue;
            improved = true;
        }
    }
    keepIfBest();
    onProgress(1);
    return { assignment: best, startScore, score: bestScore };
}

/**
 * Same problem, but with tones that the caps can show better: in turn, assign the caps cell by cell
 * and move the tones towards what the caps show
 * @param {Object} problem - See solvePicture
 * @returns {Object} Problem with new costs and picture.targets
 */
export function adaptTones(problem) {
    const { costs, cellCount, typeCount, picture } = problem;
    const { targets, capColors } = picture;
    const original = Float64Array.from({ length: cellCount }, (_, i) => targets[i * 3]);
    let adapted = problem;
    for (let round = 0; round < TONE_ROUNDS; round++) {
        const assignment = solveByType(adapted);
        const shown = Array.from(assignment, type => type < 0 ? NaN : capColors[type * 3]);
        const tones = fitTones(original, shown);
        const newTargets = Float64Array.from(targets);
        const newCosts = Float64Array.from(costs);
        for (let i = 0; i < cellCount; i++) {
            newTargets[i * 3] = tones[i];
            // Costs may contain more than lightness, so only replace that part
            for (let j = 0; j < typeCount; j++) {
                newCosts[i * typeCount + j] +=
                    (tones[i] - capColors[j * 3]) ** 2 - (original[i] - capColors[j * 3]) ** 2;
            }
        }
        adapted = { ...problem, costs: newCosts, picture: { ...picture, targets: newTargets } };
    }
    return adapted;
}

/**
 * Adapt the tones, solve cell by cell, then improve the result as a whole picture. The score that is
 * improved is the one of the problem returned by adaptTones.
 * @param {Object} problem - Input of solveByType, plus picture
 * @param {Object} problem.picture - Input of createPictureScore, without costs
 * @returns {Int32Array} Type index per cell, or -1 for a cell without a cap
 */
export function solvePicture({ onProgress = () => {}, ...problem }) {
    const { costs, cellCount, typeCount, capacities, picture } = adaptTones(problem);
    const assignment = solveByType({
        costs, cellCount, typeCount, capacities,
        onProgress: fraction => onProgress(fraction * SOLVER_PROGRESS_SHARE)
    });
    return improvePicture({
        picture: { ...picture, costs },
        capacities,
        assignment,
        onProgress: fraction => onProgress(SOLVER_PROGRESS_SHARE + fraction * (1 - SOLVER_PROGRESS_SHARE))
    }).assignment;
}
