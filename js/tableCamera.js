// Pure geometry: how round caps on a flat table look to a camera that is held at an angle

// Crown caps are standardised: 32.1 mm across the crimped rim, 6 mm high, and flat on top.
// The artwork lies on the raised top, so in a tilted photo it is not centred within the rim.
export const CAP_HEIGHT = 0.375;
const TOP_RADIUS = 0.8;

/**
 * Camera looking at a flat table. Table coordinates are scaled so that the table is 1 unit away.
 * @param {Object} view
 * @param {number} view.tiltX - Camera tilt in radians as a vector in the photo that points
 * @param {number} view.tiltY   to the far side of the table; both 0 when looking straight down
 * @param {number} view.focal - Focal length in photo px
 * @param {number} view.centreX - Photo centre in px
 * @param {number} view.centreY
 */
export function createTableCamera({ tiltX, tiltY, focal, centreX, centreY }) {
    const tilt = Math.hypot(tiltX, tiltY);
    const sin = tilt ? Math.sin(tilt) / tilt : 1;
    const nx = -tiltX * sin;
    const ny = -tiltY * sin;
    const nz = Math.cos(tilt);
    // Table axes: the photo's axes turned by the tilt only, so straightening adds no rotation
    const k = 1 / (1 + nz);
    const axisX = [1 - nx * nx * k, -nx * ny * k, -nx];
    const axisY = [-nx * ny * k, 1 - ny * ny * k, -ny];

    return {
        focal,
        level: tilt === 0,
        /** Table position seen at a photo position, or null above the horizon */
        toTable(x, y) {
            const u = (x - centreX) / focal;
            const v = (y - centreY) / focal;
            const depth = nx * u + ny * v + nz;
            if (depth < 0.05) return null;
            const px = u / depth;
            const py = v / depth;
            const pz = 1 / depth;
            return {
                x: axisX[0] * px + axisX[1] * py + axisX[2] * pz,
                y: axisY[0] * px + axisY[1] * py + axisY[2] * pz
            };
        },
        /**
         * Photo position of a point above the table, and the photo's change per table unit there
         * @returns {{x: number, y: number, matrix: number[]}} matrix = [dx/dX, dx/dY, dy/dX, dy/dY]
         */
        toPhoto(x, y, height = 0) {
            const px = nx * (1 - height) + axisX[0] * x + axisY[0] * y;
            const py = ny * (1 - height) + axisX[1] * x + axisY[1] * y;
            const pz = nz * (1 - height) + axisX[2] * x + axisY[2] * y;
            const u = px / pz;
            const v = py / pz;
            const s = focal / pz;
            return {
                x: centreX + focal * u,
                y: centreY + focal * v,
                matrix: [
                    s * (axisX[0] - u * axisX[2]), s * (axisY[0] - u * axisY[2]),
                    s * (axisX[1] - v * axisX[2]), s * (axisY[1] - v * axisY[2])
                ]
            };
        },
        /** 3x3 matrix (row by row) from table to photo coordinates, for warping the photo */
        homography: [
            focal * axisX[0] + centreX * axisX[2], focal * axisY[0] + centreX * axisY[2], focal * nx + centreX * nz,
            focal * axisX[1] + centreY * axisX[2], focal * axisY[1] + centreY * axisY[2], focal * ny + centreY * nz,
            axisX[2], axisY[2], nz
        ]
    };
}

/**
 * The rim (on the table) and the flat top (above it) of a cap in the photo, both as ellipses
 * @param {Object} camera - From createTableCamera
 * @param {number} x - Photo position of the middle of the rim
 * @param {number} y
 * @param {number} radius - Cap radius in table units
 * @returns {{rim: Object, top: Object, face: Object}|null} Each {x, y, matrix}; the matrix maps the unit
 *   circle to the ellipse. face is the whole cap as printed: centred on the top, as wide as the rim.
 */
export function capInPhoto(camera, x, y, radius) {
    const table = camera.toTable(x, y);
    if (!table) return null;
    const ellipse = (height, size) => {
        const point = camera.toPhoto(table.x, table.y, height);
        return { x: point.x, y: point.y, matrix: point.matrix.map(value => value * size) };
    };
    return {
        rim: ellipse(0, radius),
        top: ellipse(CAP_HEIGHT * radius, TOP_RADIUS * radius),
        face: ellipse(CAP_HEIGHT * radius, radius)
    };
}

/**
 * Outermost point of an ellipse in the direction (ux, uy) and how far out it is
 */
export function supportPoint({ x, y, matrix: [a, b, c, d] }, ux, uy) {
    const p = a * ux + c * uy;
    const q = b * ux + d * uy;
    const reach = Math.hypot(p, q);
    return { x: x + (a * p + b * q) / reach, y: y + (c * p + d * q) / reach, distance: ux * x + uy * y + reach };
}

/**
 * Outermost point of a cap's outline in the direction (ux, uy): the rim, or on the far side maybe the top
 */
export function outlinePoint({ rim, top }, ux, uy) {
    const low = supportPoint(rim, ux, uy);
    const high = supportPoint(top, ux, uy);
    return high.distance > low.distance ? high : low;
}

/**
 * Half axes and angle of the ellipse that a 2x2 matrix makes of the unit circle
 * @returns {{x: number, y: number, rx: number, ry: number, angle: number}} rx >= ry, angle of rx in radians
 */
export function toEllipse({ x, y, matrix: [a, b, c, d] }) {
    const xx = a * a + b * b;
    const xy = a * c + b * d;
    const yy = c * c + d * d;
    const middle = (xx + yy) / 2;
    const spread = Math.hypot((xx - yy) / 2, xy);
    return {
        x, y,
        rx: Math.sqrt(middle + spread),
        ry: Math.sqrt(Math.max(0, middle - spread)),
        angle: 0.5 * Math.atan2(2 * xy, xx - yy)
    };
}

/**
 * Single ellipse closest to a cap's outline, which is a blend of the rim and the top
 */
export function outlineEllipse(cap) {
    const { angle } = toEllipse(cap.rim);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const extent = (ux, uy) => {
        const front = outlinePoint(cap, ux, uy).distance;
        const back = -outlinePoint(cap, -ux, -uy).distance;
        return { middle: (front + back) / 2, half: (front - back) / 2 };
    };
    const along = extent(cos, sin);
    const across = extent(-sin, cos);
    return {
        x: along.middle * cos - across.middle * sin,
        y: along.middle * sin + across.middle * cos,
        rx: along.half,
        ry: across.half,
        angle
    };
}

/**
 * Affine map that turns an ellipse into the circle filling a square image. The ellipse is only stretched
 * along its axes, never rotated, so the artwork keeps the direction it has in the photo.
 * @param {{x: number, y: number, rx: number, ry: number, angle: number}} ellipse
 * @param {number} size - Side of the square in px
 * @returns {number[]} [a, b, c, d, e, f] as for CanvasRenderingContext2D.setTransform
 */
export function straightenTransform({ x, y, rx, ry, angle }, size) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const half = size / 2;
    const xx = half * (cos * cos / rx + sin * sin / ry);
    const xy = half * cos * sin * (1 / rx - 1 / ry);
    const yy = half * (sin * sin / rx + cos * cos / ry);
    return [xx, xy, xy, yy, half - xx * x - xy * y, half - xy * x - yy * y];
}
