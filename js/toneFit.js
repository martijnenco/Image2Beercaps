// Adapts the tones to aim for to what an assignment of caps actually shows

// Number of groups of cells with similar tones
const GROUPS = 10;

/**
 * Smallest change that makes values non-decreasing (pool adjacent violators)
 * @param {Array<number>} values
 * @param {Array<number>} weights
 * @returns {Array<number>} Non-decreasing values with the same weighted average
 */
export function makeMonotone(values, weights) {
    const blocks = [];
    values.forEach((value, i) => {
        let block = { value, weight: weights[i], length: 1 };
        while (blocks.length > 0 && blocks[blocks.length - 1].value > block.value) {
            const last = blocks.pop();
            const weight = last.weight + block.weight;
            block = {
                value: (last.value * last.weight + block.value * block.weight) / weight,
                weight,
                length: last.length + block.length
            };
        }
        blocks.push(block);
    });
    return blocks.flatMap(({ value, length }) => new Array(length).fill(value));
}

/**
 * Move tones towards the average lightness of the caps that cells with such a tone get.
 * Tones only move all together or further apart, never closer to each other: otherwise areas next to
 * each other could end up the same.
 * @param {ArrayLike<number>} tones - Lightness to aim for per cell
 * @param {ArrayLike<number>} shown - Lightness of the cap in each cell (NaN = no cap)
 * @returns {Float64Array} New tone per cell
 */
export function fitTones(tones, shown) {
    const order = Array.from(tones.keys()).filter(i => !Number.isNaN(shown[i])).sort((i, k) => tones[i] - tones[k]);
    if (order.length === 0) return Float64Array.from(tones);

    const groups = [];
    for (let n = 0; n < order.length;) {
        // Cells with the same tone always belong together
        let end = Math.max(n + 1, Math.round((groups.length + 1) * order.length / GROUPS));
        while (end < order.length && tones[order[end]] - tones[order[end - 1]] < 1e-9) end++;
        let tone = 0;
        let light = 0;
        for (let k = n; k < end; k++) {
            tone += tones[order[k]];
            light += shown[order[k]];
        }
        groups.push({ tone: tone / (end - n), light: light / (end - n), count: end - n });
        n = end;
    }
    // Changes that don't decrease with the tone never bring two tones closer
    const changes = makeMonotone(
        groups.map(({ tone, light }) => light - tone),
        groups.map(({ count }) => count)
    );

    // Between the group averages the change is linear, beyond them constant
    return Float64Array.from(tones, tone => {
        let n = 0;
        while (n < groups.length && groups[n].tone < tone) n++;
        if (n === 0) return tone + changes[0];
        if (n === groups.length) return tone + changes[n - 1];
        const share = (tone - groups[n - 1].tone) / (groups[n].tone - groups[n - 1].tone);
        return tone + (1 - share) * changes[n - 1] + share * changes[n];
    });
}
