// Pure geometry for the cap scanner: working scales, ring scoring, size choice, de-duplication

const ANGLES = 72;
const COS = Float32Array.from({ length: ANGLES }, (_, i) => Math.cos((i / ANGLES) * 2 * Math.PI));
const SIN = Float32Array.from({ length: ANGLES }, (_, i) => Math.sin((i / ANGLES) * 2 * Math.PI));

// An edge pixel belongs to a ring when its gradient points along the ring's radius
const MIN_ALIGNMENT = 0.9;
const MINORITY_WEIGHT = 0.3;

/**
 * Scale an image size down (never up) to fit side and pixel limits
 * @returns {{width: number, height: number, scale: number}} scale = scaled size / original size
 */
export function fitWithin(width, height, { maxSide = Infinity, maxPixels = Infinity } = {}) {
    const scale = Math.min(
        1,
        maxSide / Math.max(width, height),
        Math.sqrt(maxPixels / (width * height))
    );
    return {
        width: Math.max(1, Math.floor(width * scale + 1e-6)),
        height: Math.max(1, Math.floor(height * scale + 1e-6)),
        scale
    };
}

/**
 * Map circles between a scaled copy and its original, including the ellipses of straightened caps
 * @param {Array<{x: number, y: number, radius: number, outline?: Object, face?: Object}>} circles
 * @param {number} factor - Target size / current size
 */
export function scaleCircles(circles, factor) {
    const scaleEllipse = ({ x, y, rx, ry, angle }) =>
        ({ x: x * factor, y: y * factor, rx: rx * factor, ry: ry * factor, angle });
    return circles.map(circle => ({
        ...circle,
        x: circle.x * factor,
        y: circle.y * factor,
        radius: circle.radius * factor,
        ...(circle.outline && { outline: scaleEllipse(circle.outline) }),
        ...(circle.face && { face: scaleEllipse(circle.face) })
    }));
}

// Cap radius as a share of the photo's shorter side at both ends of the cap size slider
const SLIDER_MIN = 0.015;
const SLIDER_MAX = 0.5;

/**
 * Cap radius (px) for a slider position of 0-100; every step changes the size by the same factor
 */
export function sliderToRadius(value, width, height) {
    return Math.min(width, height) * SLIDER_MIN * (SLIDER_MAX / SLIDER_MIN) ** (value / 100);
}

/**
 * Slider position (0-100) for a cap radius in px
 */
export function radiusToSlider(radius, width, height) {
    const value = 100 * Math.log(radius / Math.min(width, height) / SLIDER_MIN) / Math.log(SLIDER_MAX / SLIDER_MIN);
    return Math.round(Math.min(100, Math.max(0, value)));
}

/**
 * Halving scales such that every cap size falls in one small radius range at some scale
 */
export function pyramidScales(width, height, { start = 1, minSide = 90 } = {}) {
    const scales = [start];
    while (Math.min(width, height) * scales[scales.length - 1] / 2 >= minSide) {
        scales.push(scales[scales.length - 1] / 2);
    }
    return scales;
}

/**
 * Unit edge normals from the derivatives of several colour channels. Each pixel uses its strongest
 * channel, so a red cap on an equally bright green cloth still has a rim. Weak edges become zero.
 * @param {Array<{gx: ArrayLike<number>, gy: ArrayLike<number>}>} channels
 * @param {{minStrong: number, maxStrong: number}} limits - Bounds for what counts as a clear edge
 */
export function edgeNormals(channels, width, height, { minStrong, maxStrong }) {
    const nx = new Float32Array(width * height);
    const ny = new Float32Array(width * height);
    const magnitudes = new Float32Array(width * height);
    for (const { gx, gy } of channels) {
        for (let i = 0; i < magnitudes.length; i++) {
            const magnitude = Math.sqrt(gx[i] * gx[i] + gy[i] * gy[i]);
            if (magnitude <= magnitudes[i]) continue;
            magnitudes[i] = magnitude;
            nx[i] = gx[i] / magnitude;
            ny[i] = gy[i] / magnitude;
        }
    }

    // On a busy background only its strongest edges count
    const strong = Math.min(maxStrong, Math.max(minStrong, percentile(magnitudes, 0.85)));
    for (let i = 0; i < magnitudes.length; i++) {
        if (magnitudes[i] < strong / 3) nx[i] = ny[i] = 0;
        magnitudes[i] = Math.min(1, magnitudes[i] / (3 * strong));
    }
    return { nx, ny, weight: magnitudes, width, height };
}

/**
 * Likely ring centres: every edge pixel votes for the points one radius away along its normal
 * (a circle Hough transform, kept separate per edge polarity)
 * @param {{nx: Float32Array, ny: Float32Array, width: number, height: number}} edges
 * @returns {Array<{x: number, y: number, votes: number}>} Strongest first
 */
export function findCentres(edges, minRadius, maxRadius, { minVotes, limit = 400 }) {
    const { nx, ny, width, height } = edges;
    const brighter = new Uint16Array(width * height);
    const darker = new Uint16Array(width * height);

    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            const dx = nx[i];
            const dy = ny[i];
            if (dx === 0 && dy === 0) continue;
            for (let r = Math.floor(minRadius); r <= maxRadius; r++) {
                const ox = Math.floor(dx * r + 0.5);
                const oy = Math.floor(dy * r + 0.5);
                if (x + ox >= 0 && x + ox < width && y + oy >= 0 && y + oy < height) brighter[i + oy * width + ox]++;
                if (x - ox >= 0 && x - ox < width && y - oy >= 0 && y - oy < height) darker[i - oy * width - ox]++;
            }
        }
    }

    const votes = new Float32Array(width * height);
    for (let i = 0; i < votes.length; i++) {
        votes[i] = Math.max(brighter[i], darker[i]) + MINORITY_WEIGHT * Math.min(brighter[i], darker[i]);
    }
    const smooth = boxSum(votes, width, height, 2);

    const peaks = [];
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const i = y * width + x;
            const value = smooth[i];
            if (value >= minVotes &&
                value > smooth[i - 1] && value >= smooth[i + 1] &&
                value > smooth[i - width] && value >= smooth[i + width]) {
                peaks.push({ x, y, votes: value });
            }
        }
    }
    peaks.sort((a, b) => b.votes - a.votes);

    const centres = [];
    const gap = minRadius * 0.3;
    for (const peak of peaks) {
        if (centres.length >= limit) break;
        if (!centres.some(c => Math.hypot(c.x - peak.x, c.y - peak.y) < gap)) centres.push(peak);
    }
    return centres;
}

/**
 * Sum of the (2 * reach + 1) square around every value
 */
function boxSum(values, width, height, reach) {
    const rows = new Float32Array(values.length);
    const result = new Float32Array(values.length);
    for (let y = 0; y < height; y++) {
        const start = y * width;
        let sum = 0;
        for (let x = -reach; x < width; x++) {
            if (x + reach < width) sum += values[start + x + reach];
            if (x - reach - 1 >= 0) sum -= values[start + x - reach - 1];
            if (x >= 0) rows[start + x] = sum;
        }
    }
    for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let y = -reach; y < height; y++) {
            if (y + reach < height) sum += rows[(y + reach) * width + x];
            if (y - reach - 1 >= 0) sum -= rows[(y - reach - 1) * width + x];
            if (y >= 0) result[y * width + x] = sum;
        }
    }
    return result;
}

/**
 * How well a ring around (x, y) fits, for every radius up to maxRadius
 * @param {{nx: Float32Array, ny: Float32Array, weight: Float32Array, width: number, height: number}} edges
 * @returns {{support: Float32Array, score: Float32Array}} Indexed by radius in pixels, both 0-1.
 *   support is the share of the ring that lies on a radial edge; score also counts how clear
 *   that edge is, which tells a rim from the soft edge of its shadow.
 */
export function ringProfile(edges, x, y, minRadius, maxRadius) {
    const { nx, ny, weight, width, height } = edges;
    const last = Math.ceil(maxRadius);
    const first = Math.max(2, Math.floor(minRadius));
    // Per edge polarity: a rim is mostly brighter or mostly darker than the table, texture is a mix
    const brighter = new Float32Array(last + 1);
    const darker = new Float32Array(last + 1);
    const brighterSum = new Float32Array(last + 1);
    const darkerSum = new Float32Array(last + 1);

    for (let a = 0; a < ANGLES; a++) {
        const cos = COS[a];
        const sin = SIN[a];
        // Signed edge weight at the previous two radii; each ring may use its neighbours' edges too
        let before = 0;
        let current = 0;
        for (let r = first - 1; r <= last + 1; r++) {
            const px = Math.floor(x + r * cos + 0.5);
            const py = Math.floor(y + r * sin + 0.5);
            let next = 0;
            if (px >= 0 && py >= 0 && px < width && py < height) {
                const i = py * width + px;
                const alignment = nx[i] * cos + ny[i] * sin;
                if (alignment >= MIN_ALIGNMENT) next = weight[i];
                else if (alignment <= -MIN_ALIGNMENT) next = -weight[i];
            }
            if (r > first) {
                const highest = Math.max(before, current, next);
                const lowest = Math.min(before, current, next);
                if (highest > 0) {
                    brighter[r - 1]++;
                    brighterSum[r - 1] += highest;
                }
                if (lowest < 0) {
                    darker[r - 1]++;
                    darkerSum[r - 1] -= lowest;
                }
            }
            before = current;
            current = next;
        }
    }

    const support = new Float32Array(last + 1);
    const score = new Float32Array(last + 1);
    for (let r = first; r <= last; r++) {
        support[r] = mostlyOneSided(brighter[r], darker[r]);
        score[r] = (support[r] + mostlyOneSided(brighterSum[r], darkerSum[r])) / 2;
    }
    return { support, score };
}

function mostlyOneSided(a, b) {
    return Math.min(1, (Math.max(a, b) + MINORITY_WEIGHT * Math.min(a, b)) / ANGLES);
}

/**
 * Rings around a roughly known centre. The centre is searched within `slack` px, because
 * even a small offset ruins the fit of a sharp ring.
 * @returns {Array<{x: number, y: number, radius: number, support: number, score: number}>}
 *   One entry per local maximum
 */
export function findRingsAround(edges, x, y, { minRadius, maxRadius, minSupport, slack = 4 }) {
    const best = [];
    const tryCentre = (cx, cy, from, to) => {
        const { support, score } = ringProfile(edges, cx, cy, from, to);
        for (let radius = Math.max(2, Math.floor(from)); radius < score.length; radius++) {
            if (!best[radius] || score[radius] > best[radius].score) {
                best[radius] = { x: cx, y: cy, radius, support: support[radius], score: score[radius] };
            }
        }
    };
    tryCentre(x, y, minRadius, maxRadius);
    if (!best.some(ring => ring.support >= minSupport / 2)) return [];
    for (let oy = -slack; oy <= slack; oy += 2) {
        for (let ox = -slack; ox <= slack; ox += 2) {
            if (ox * ox + oy * oy <= slack * slack) tryCentre(x + ox, y + oy, minRadius, maxRadius);
        }
    }

    // On a plateau (an inner ring right next to the rim) the outer end is the better guess
    const peaks = best.filter(({ support, score }, r) =>
        support >= minSupport * 0.8 &&
        score >= (best[r - 1]?.score ?? 0) &&
        score > (best[r + 1]?.score ?? 0));

    for (const { x: cx, y: cy, radius } of peaks) {
        for (const [ox, oy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
            tryCentre(cx + ox, cy + oy, radius, radius);
        }
    }
    return peaks.map(({ radius }) => best[radius]).filter(({ support }) => support >= minSupport);
}

/**
 * Raise faint rings that have a clear ring inside them with the same centre: the rim of a brown cap
 * on a wooden table barely shows, but its printed ring gives the cap away
 * @param {Array<{radius: number, support: number, score: number}>} rings - Rings around one centre
 */
export function addConcentricEvidence(rings) {
    return rings.map(ring => {
        const inside = rings.filter(other => other.radius < 0.93 * ring.radius);
        const support = Math.max(0, ...inside.map(other => other.support));
        const score = Math.max(0, ...inside.map(other => other.score));
        return {
            ...ring,
            support: Math.max(ring.support, (ring.support + support) / 2),
            score: Math.max(ring.score, (ring.score + score) / 2)
        };
    });
}

/**
 * Caps whose rim blends into the table but whose printed ring is unmistakable.
 * They score low, so any cap with a visible rim in the same place wins.
 * @param {Array<{x: number, y: number, radius: number, support: number}>} rings - Rings around one centre
 * @param {number} capRadius - Radius of the other caps in the photo
 */
export function impliedCaps(rings, capRadius) {
    return rings
        .filter(ring => ring.support >= 0.9 && ring.radius < capRadius)
        .map(ring => ({ ...ring, radius: capRadius, support: ring.support * 0.7, score: ring.support * 0.3 }));
}

/**
 * Keep the best scoring circles and drop those that overlap them.
 * Caps lie side by side, so nested rings and near-duplicates always lose to a better circle.
 */
export function removeOverlaps(circles, minGap = 0.8) {
    const kept = [];
    for (const circle of [...circles].sort((a, b) => b.score - a.score)) {
        const overlaps = kept.some(other =>
            Math.hypot(other.x - circle.x, other.y - circle.y) < minGap * (other.radius + circle.radius));
        if (!overlaps) kept.push(circle);
    }
    return kept;
}

/**
 * Pick the cap radius that explains most of the photo with equally sized, non-overlapping rings.
 * Rims are often weaker than the crisp printed rings inside them, so support above
 * `fullSupport` earns nothing extra and the covered area decides.
 * @param {Array<{x: number, y: number, radius: number, support: number}>} rings
 * @returns {number|null}
 */
export function chooseCapRadius(rings, { minSupport = 0.55, fullSupport = 0.8, spread = 0.07 } = {}) {
    const good = rings.filter(ring => ring.support >= minSupport);
    if (good.length === 0) return null;

    const smallest = Math.min(...good.map(ring => ring.radius));
    const largest = Math.max(...good.map(ring => ring.radius));
    const weight = ring => Math.min(1, (ring.support - minSupport) / (fullSupport - minSupport));
    let best = null;

    for (let radius = smallest; radius <= largest * 1.02; radius *= 1.02) {
        const members = removeOverlaps(good.filter(ring => Math.abs(ring.radius / radius - 1) <= spread));
        const total = members.reduce((sum, ring) => sum + weight(ring), 0);
        // Several equal circles are more convincing than a single large one (a plate, a table)
        const score = total * radius * radius * members.length / (members.length + 2);
        if (score > (best?.score ?? 0)) best = { score, members };
    }

    return median(best.members.map(ring => ring.radius));
}

/**
 * Drop circles that stand out from the rest as wrongly sized or poorly supported
 */
export function keepConsistent(circles, { minSupport = 0.6, relativeSupport = 0.65, spread = 0.2 } = {}) {
    if (circles.length === 0) return [];
    const radius = median(circles.map(circle => circle.radius));
    const support = median(circles.map(circle => circle.support));
    return circles.filter(circle =>
        circle.support >= Math.max(minSupport, relativeSupport * support) &&
        Math.abs(circle.radius / radius - 1) <= spread);
}

/**
 * Value below which the given share of a list of non-negative numbers lies (to the nearest 1)
 */
export function percentile(values, share) {
    const histogram = new Uint32Array(2048);
    for (const value of values) histogram[Math.min(2047, value | 0)]++;
    let remaining = share * values.length;
    return histogram.findIndex(count => (remaining -= count) <= 0);
}

/**
 * Median of a list of numbers
 */
export function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
