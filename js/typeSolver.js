// Exact assignment of mosaic cells to cap types (transportation problem)

const PROGRESS_STEPS = 100;

/**
 * Assign one cap type to every cell so that the total cost is as low as possible,
 * without using any type more often than its capacity.
 *
 * Cells are added one at a time. Each one takes the cheapest chain of moves
 * "new cell takes type A, a cell on A moves to B, ..." that ends at a type with a
 * free cap (Dijkstra over the types, with potentials). The cheapest cell to move
 * between each pair of types is cached, so the search never visits single caps.
 *
 * If there are fewer caps than cells, all caps are used and the cells left over
 * are chosen so that the total cost of the filled cells is minimal.
 *
 * @param {Object} problem
 * @param {ArrayLike<number>} problem.costs - Finite costs, row-major: costs[cell * typeCount + type]
 * @param {number} problem.cellCount - Number of cells
 * @param {number} problem.typeCount - Number of cap types
 * @param {ArrayLike<number>} problem.capacities - Available caps per type (integers >= 0)
 * @param {Function} [problem.onProgress] - Called with the finished fraction (0 to 1)
 * @returns {Int32Array} Type index per cell, or -1 for a cell without a cap
 */
export function solveByType({ costs, cellCount, typeCount, capacities, onProgress = null }) {
    validate(costs, cellCount, typeCount, capacities);
    const result = new Int32Array(cellCount).fill(-1);

    // Keep only the types that can be used
    const typeIds = [];
    let totalCapacity = 0;
    for (let j = 0; j < typeCount; j++) {
        if (capacities[j] > 0) {
            typeIds.push(j);
            totalCapacity += capacities[j];
        }
    }
    if (cellCount === 0 || typeIds.length === 0) {
        if (onProgress) onProgress(1);
        return result;
    }

    // On a shortage, a free "no cap" type takes exactly the cells that cannot be filled
    const free = typeIds.map(j => capacities[j]);
    if (totalCapacity < cellCount) {
        typeIds.push(-1);
        free.push(cellCount - totalCapacity);
    }

    const T = typeIds.length;
    const cost = new Float64Array(cellCount * T);
    for (let i = 0; i < cellCount; i++) {
        for (let j = 0; j < T; j++) {
            if (typeIds[j] >= 0) cost[i * T + j] = costs[i * typeCount + typeIds[j]];
        }
    }

    const potential = new Float64Array(T);
    const assigned = new Int32Array(cellCount); // compacted type per cell
    const members = Array.from({ length: T }, () => []); // cells per type
    const position = new Int32Array(cellCount); // index of a cell in its members list

    // Cheapest move from type a to type b: extra cost and the cell to move.
    // Cell -1 means unknown; it is looked up only when the search needs it.
    const moveCost = new Float64Array(T * T);
    const moveCell = new Int32Array(T * T).fill(-1);

    const dist = new Float64Array(T);
    const from = new Int32Array(T); // previous type in the chain, -1 = the new cell
    const done = new Uint8Array(T);
    const visited = new Int32Array(T);

    const add = (cell, type) => {
        assigned[cell] = type;
        position[cell] = members[type].length;
        members[type].push(cell);
        const row = cell * T;
        const base = type * T;
        const own = cost[row + type];
        for (let k = 0; k < T; k++) {
            if (moveCell[base + k] >= 0 && cost[row + k] - own < moveCost[base + k]) {
                moveCost[base + k] = cost[row + k] - own;
                moveCell[base + k] = cell;
            }
        }
    };

    const remove = (cell) => {
        const type = assigned[cell];
        const list = members[type];
        const last = list.pop();
        if (last !== cell) {
            list[position[cell]] = last;
            position[last] = position[cell];
        }
        const base = type * T;
        for (let k = 0; k < T; k++) {
            if (moveCell[base + k] === cell) moveCell[base + k] = -1;
        }
    };

    const findCheapestMove = (type, target) => {
        const list = members[type];
        let best = Infinity;
        let bestCell = -1;
        for (let n = 0; n < list.length; n++) {
            const row = list[n] * T;
            const extra = cost[row + target] - cost[row + type];
            if (extra < best) {
                best = extra;
                bestCell = list[n];
            }
        }
        moveCost[type * T + target] = best;
        moveCell[type * T + target] = bestCell;
    };

    const progressEvery = Math.max(1, Math.ceil(cellCount / PROGRESS_STEPS));

    for (let cell = 0; cell < cellCount; cell++) {
        for (let k = 0; k < T; k++) {
            dist[k] = cost[cell * T + k] - potential[k];
        }
        from.fill(-1);
        done.fill(0);
        let visitedCount = 0;
        let end = -1;

        while (true) {
            // Nearest type; on a tie prefer one with a free cap
            let near = -1;
            for (let k = 0; k < T; k++) {
                if (done[k]) continue;
                if (near < 0 || dist[k] < dist[near] ||
                    (dist[k] === dist[near] && free[k] > 0 && free[near] === 0)) {
                    near = k;
                }
            }
            if (free[near] > 0) {
                end = near;
                break;
            }

            done[near] = 1;
            visited[visitedCount++] = near;
            const base = near * T;
            const offset = dist[near] + potential[near];
            for (let k = 0; k < T; k++) {
                if (done[k]) continue;
                if (moveCell[base + k] < 0) findCheapestMove(near, k);
                const d = offset + moveCost[base + k] - potential[k];
                if (d < dist[k]) {
                    dist[k] = d;
                    from[k] = near;
                }
            }
        }

        for (let n = 0; n < visitedCount; n++) {
            potential[visited[n]] += dist[visited[n]] - dist[end];
        }

        // Apply the chain from its end back to the new cell
        free[end]--;
        let type = end;
        while (from[type] >= 0) {
            const moved = moveCell[from[type] * T + type];
            remove(moved);
            add(moved, type);
            type = from[type];
        }
        add(cell, type);

        if (onProgress && (cell + 1) % progressEvery === 0 && cell + 1 < cellCount) {
            onProgress((cell + 1) / cellCount);
        }
    }

    for (let i = 0; i < cellCount; i++) {
        result[i] = typeIds[assigned[i]];
    }
    if (onProgress) onProgress(1);
    return result;
}

function validate(costs, cellCount, typeCount, capacities) {
    if (!Number.isInteger(cellCount) || cellCount < 0 || !Number.isInteger(typeCount) || typeCount < 0) {
        throw new RangeError('cellCount and typeCount must be integers >= 0');
    }
    if (costs.length !== cellCount * typeCount) {
        throw new RangeError(`Expected ${cellCount * typeCount} costs, got ${costs.length}`);
    }
    if (capacities.length !== typeCount) {
        throw new RangeError(`Expected ${typeCount} capacities, got ${capacities.length}`);
    }
    for (let j = 0; j < typeCount; j++) {
        if (!Number.isInteger(capacities[j]) || capacities[j] < 0) {
            throw new RangeError('Capacities must be integers >= 0');
        }
    }
    for (let i = 0; i < costs.length; i++) {
        if (!Number.isFinite(costs[i])) throw new RangeError('Costs must be finite numbers');
    }
}
