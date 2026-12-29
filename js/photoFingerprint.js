// Recognizes a photo that was added before: the same picture (renamed, saved again, resized) by a tiny grey copy, and
// a second photo of the same caps by where they lie and what color they have. No DOM access.

const SIDE = 32;
// Largest differences between copies of one picture, in grey levels. The peak notices a single other cap.
const MAX_DIFFERENCE = 2;
const MAX_PEAK = 12;
const MAX_ASPECT_CHANGE = 1.02;

// Fewer caps could lie alike by chance
const MIN_CAPS = 8;
// Share of the caps that must be in both photos
const MIN_SHARED = 0.85;
// Positions are in hundredths of a cap radius. Farthest and typical distance between a cap and its counterpart:
const REACH = 70;
const MAX_ERROR = 16;
// First look: how far around a pair of caps others are checked, and how many attempts are followed up
const NEIGHBOURHOOD = 700;
const FIRST_PAIRS = 6;
const FOLLOWED = 12;

/**
 * @param {{data: Uint8ClampedArray, width: number, height: number}} pixels - Photo or a smaller copy, RGBA
 * @returns {{aspect: number, grey: string}} Small enough to store
 */
export function pictureFingerprint({ data, width, height }) {
    const sums = new Float64Array(SIDE * SIDE);
    const counts = new Float64Array(SIDE * SIDE);
    for (let y = 0, i = 0; y < height; y++) {
        const row = Math.floor(y * SIDE / height) * SIDE;
        for (let x = 0; x < width; x++, i += 4) {
            const cell = row + Math.floor(x * SIDE / width);
            sums[cell] += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            counts[cell]++;
        }
    }
    return { aspect: width / height, grey: btoa(String.fromCharCode(...sums.map((sum, i) => Math.round(sum / (counts[i] || 1))))) };
}

/** How much two pictures differ: {mean, peak} in grey levels */
export function pictureDifference(a, b) {
    const [one, other] = [atob(a.grey), atob(b.grey)];
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < one.length; i++) {
        const difference = Math.abs(one.charCodeAt(i) - other.charCodeAt(i));
        sum += difference;
        peak = Math.max(peak, difference);
    }
    return { mean: sum / one.length, peak };
}

/**
 * Whether two files show the same picture
 * @param {Object} a - Result of pictureFingerprint
 * @param {Object} b
 * @returns {boolean}
 */
export function isSamePicture(a, b) {
    if (Math.max(a.aspect / b.aspect, b.aspect / a.aspect) > MAX_ASPECT_CHANGE || a.grey.length !== b.grey.length) return false;
    const { mean, peak } = pictureDifference(a, b);
    return mean <= MAX_DIFFERENCE && peak <= MAX_PEAK;
}

/**
 * Where the caps lie and their colors, in whole numbers to store
 * @param {Array<{circle: {x: number, y: number, radius: number}, color: {r: number, g: number, b: number}}>} caps
 * @returns {Array<Array<number>>} [x, y, r, g, b] per cap; x and y in hundredths of a cap radius
 */
export function layoutFingerprint(caps) {
    if (caps.length === 0) return [];
    const radii = caps.map(cap => cap.circle.radius).sort((a, b) => a - b);
    const unit = radii[radii.length >> 1] / 100;
    return caps.map(({ circle, color }) => [Math.round(circle.x / unit), Math.round(circle.y / unit), color.r, color.g, color.b]);
}

/** Solve a linear system in place, or return null */
function solve(matrix) {
    const n = matrix.length;
    for (let i = 0; i < n; i++) {
        let pivot = i;
        for (let r = i + 1; r < n; r++) if (Math.abs(matrix[r][i]) > Math.abs(matrix[pivot][i])) pivot = r;
        if (Math.abs(matrix[pivot][i]) < 1e-9) return null;
        [matrix[i], matrix[pivot]] = [matrix[pivot], matrix[i]];
        for (let r = 0; r < n; r++) {
            if (r === i) continue;
            const factor = matrix[r][i] / matrix[i][i];
            for (let k = i; k <= n; k++) matrix[r][k] -= factor * matrix[i][k];
        }
    }
    return matrix.map((row, i) => row[n] / row[i]);
}

/** Least squares fit of a mapping between matched points: affine, or with perspective */
function fitMapping(matches, perspective) {
    const n = perspective ? 8 : 6;
    const system = Array.from({ length: n }, () => new Array(n + 1).fill(0));
    const add = (row, value) => {
        for (let i = 0; i < n; i++) {
            for (let k = 0; k < n; k++) system[i][k] += row[i] * row[k];
            system[i][n] += row[i] * value;
        }
    };
    for (const [p, q] of matches) {
        // In units of about one photo, so that the numbers are of similar size
        const [x, y, u, v] = [p[0] / 1000, p[1] / 1000, q[0] / 1000, q[1] / 1000];
        add(perspective ? [x, y, 1, 0, 0, 0, -u * x, -u * y] : [x, y, 1, 0, 0, 0], u);
        add(perspective ? [0, 0, 0, x, y, 1, -v * x, -v * y] : [0, 0, 0, x, y, 1], v);
    }
    const m = solve(system);
    if (!m) return null;
    const [g, h] = perspective ? [m[6], m[7]] : [0, 0];
    return ([px, py]) => {
        const [x, y] = [px / 1000, py / 1000];
        const w = (g * x + h * y + 1) / 1000;
        return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
    };
}

/** Pairs of points that lie on each other after the mapping, each point at most once */
function matchPoints(a, b, mapping, reach) {
    const near = [];
    a.forEach((p, i) => {
        const [x, y] = mapping(p);
        b.forEach((q, j) => {
            const distance = Math.hypot(q[0] - x, q[1] - y);
            if (distance < reach) near.push({ i, j, distance });
        });
    });
    near.sort((s, t) => s.distance - t.distance);
    const usedA = new Set();
    const usedB = new Set();
    return near.filter(({ i, j }) => {
        if (usedA.has(i) || usedB.has(j)) return false;
        usedA.add(i);
        usedB.add(j);
        return true;
    });
}

/** Rotation, shift and size that map two points exactly */
function similarity([p, q], [s, t]) {
    const [dx, dy, ex, ey] = [q[0] - p[0], q[1] - p[1], t[0] - s[0], t[1] - s[1]];
    const length = dx * dx + dy * dy;
    const cos = (dx * ex + dy * ey) / length;
    const sin = (dx * ey - dy * ex) / length;
    return ([x, y]) => [
        s[0] + cos * (x - p[0]) - sin * (y - p[1]),
        s[1] + sin * (x - p[0]) + cos * (y - p[1])
    ];
}

/**
 * All ways to lay one layout on the other so that most caps coincide
 * @returns {Array<Array<{i: number, j: number, distance: number}>>} Matches per way
 */
function overlays(a, b) {
    const spread = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    // Pairs of caps close to each other, spread over the photo: perspective hardly matters between them
    const firsts = [];
    for (let k = 0; k < FIRST_PAIRS; k++) {
        const p = a[Math.floor((k + 0.5) * a.length / FIRST_PAIRS)];
        const others = a.filter(q => q !== p).sort((s, t) => spread(p, s) - spread(p, t));
        firsts.push([p, others[Math.min(3, others.length - 1)]]);
    }
    const attempts = [];
    for (const [p, q] of firsts) {
        const around = a.filter(point => spread(p, point) < NEIGHBOURHOOD);
        const length = spread(p, q);
        for (const s of b) {
            for (const t of b) {
                const ratio = spread(s, t) / length;
                if (s === t || ratio < 0.65 || ratio > 1.5) continue;
                const mapping = similarity([p, q], [s, t]);
                const count = matchPoints(around, b, mapping, REACH).length;
                attempts.push({ mapping, share: count / around.length });
            }
        }
    }
    attempts.sort((s, t) => t.share - s.share);

    const found = [];
    for (let { mapping } of attempts.slice(0, FOLLOWED * FIRST_PAIRS)) {
        let matches = matchPoints(a, b, mapping, REACH);
        for (let round = 0; round < 8 && mapping; round++) {
            if (matches.length < 4) break;
            const pairs = matches.map(({ i, j }) => [a[i], b[j]]);
            mapping = fitMapping(pairs, round > 2 && matches.length >= 6);
            if (mapping) matches = matchPoints(a, b, mapping, REACH);
        }
        if (matches.length < MIN_SHARED * Math.max(a.length, b.length)) continue;
        const error = Math.sqrt(matches.reduce((sum, { distance }) => sum + distance ** 2, 0) / matches.length);
        if (error <= MAX_ERROR) found.push(matches);
    }
    return found;
}

/** Whether matched caps have the same colors, apart from other light: they fit better than caps at other places */
function colorsAgree(a, b, matches) {
    const gain = [2, 3, 4].map(c => {
        const sum = (points, key) => matches.reduce((total, match) => total + points[match[key]][c], 0);
        return sum(b, 'j') / Math.max(1, sum(a, 'i'));
    });
    const difference = (i, j) => [2, 3, 4].reduce((sum, c, k) => sum + Math.abs(a[i][c] * gain[k] - b[j][c]), 0) / 3;
    const typical = (shift) => {
        const all = matches.map(({ i }, k) => difference(i, matches[(k + shift) % matches.length].j)).sort((p, q) => p - q);
        return all[Math.floor(all.length * 0.7)];
    };
    const shuffled = [1, 2, 3, 5, 7].map(typical).sort((p, q) => p - q)[2];
    const own = typical(0);
    return own < 14 || own < 0.4 * shuffled;
}

/**
 * Whether two photos show the same caps lying in the same places, maybe from another angle
 * @param {Array<Array<number>>} a - Result of layoutFingerprint
 * @param {Array<Array<number>>} b
 * @returns {boolean}
 */
export function isSameLayout(a, b) {
    const [few, many] = [Math.min(a.length, b.length), Math.max(a.length, b.length)];
    if (few < MIN_CAPS || few < MIN_SHARED * many) return false;
    if (!overlays(a, b).some(matches => colorsAgree(a, b, matches))) return false;
    // Caps in neat rows can look the same without being the same: then the layout also fits on itself in another way
    return !overlays(a, a).some(matches => matches.filter(({ i, j }) => i !== j).length > matches.length / 2
        && colorsAgree(a, a, matches));
}
