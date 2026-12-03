import * as THREE from "three";

export function boxesOverlap(a, b, gap = 20) {
    return a.left < b.right + gap && a.right + gap > b.left
        && a.top < b.bottom + gap && a.bottom + gap > b.top;
}

/** Keep labels at their world anchors. Crowded viewports reveal the rest on zoom. */
export function selectUncrowdedLabels(labels, width, height, gap = 20) {
    const shown = new Set();
    const occupied = [];
    const ordered = [...labels].sort((a, b) => (b.priority || 0) - (a.priority || 0));
    for (const item of ordered) {
        if (item.hidden || item.left < 4 || item.top < 4 || item.right > width - 4 || item.bottom > height - 4) continue;
        if (occupied.some(other => boxesOverlap(item, other, gap))) continue;
        shown.add(item.id);
        occupied.push(item);
    }
    return shown;
}

/** Evaluate the actual perspective projection, moving whole groves only. */
export function arrangeOverviewGroves(groves, width, height, fov = 35, allowReflow = true) {
    if (!groves.length || width < 40 || height < 40) return { offsets: new Map(), radius: null };
    const camera = new THREE.PerspectiveCamera(fov, width / height, 1, 1e7);
    camera.up.set(0, 0, 1);
    const phi = 0.9;
    const baseline = groves.map(g => [...g.center]);
    const origin = baseline.reduce((sum, center) => [sum[0] + center[0] / groves.length, sum[1] + center[1] / groves.length], [0, 0]);
    const groundOverlap = centers => {
        const overlap = new Map();
        centers.forEach((center, i) => centers.slice(i + 1).forEach((other, offset) => {
            const j = i + offset + 1;
            // Groves are translated, never rotated or scaled. Compare their
            // padded ellipse envelopes using separating axes. Simply adding
            // X/Y radii is unsafe when one grove is wide and another is tall.
            const [ax, ay] = groves[i].radius, [bx, by] = groves[j].radius;
            const dx = center[0] - other[0], dy = center[1] - other[1];
            if (Math.abs(dx) >= (ax + bx) * 1.04 || Math.abs(dy) >= (ay + by) * 1.04) return;
            let clearance = -Infinity;
            const axes = [Math.atan2(dy, dx), ...Array.from({ length: 16 }, (_, k) => k * Math.PI / 16)];
            for (const angle of axes) {
                const x = Math.cos(angle), y = Math.sin(angle);
                const gap = Math.abs(dx * x + dy * y)
                    - (Math.hypot(ax * x, ay * y) + Math.hypot(bx * x, by * y)) * 1.04;
                clearance = Math.max(clearance, gap);
                if (clearance >= 0) return;
            }
            overlap.set(`${i}:${j}`, -clearance);
        }));
        return overlap;
    };
    const evaluate = centers => {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        groves.forEach((g, i) => {
            const bounds = g.bounds || [-g.radius[0], g.radius[0], -g.radius[1], g.radius[1]];
            minX = Math.min(minX, centers[i][0] + bounds[0]);
            maxX = Math.max(maxX, centers[i][0] + bounds[1]);
            minY = Math.min(minY, centers[i][1] + bounds[2]);
            maxY = Math.max(maxY, centers[i][1] + bounds[3]);
        });
        const x = (minX + maxX) / 2, y = (minY + maxY) / 2;
        const tan = Math.tan(fov * Math.PI / 360);
        const initial = Math.max((maxY - minY) / (2 * tan), (maxX - minX) / (2 * tan * camera.aspect), 900) * 1.16;
        const corners = [];
        groves.forEach((g, i) => {
            const b = g.bounds || [-g.radius[0], g.radius[0], -g.radius[1], g.radius[1]];
            for (const dx of [b[0], b[1]]) for (const dy of [b[2], b[3]]) {
                for (const z of [0, 260]) corners.push(new THREE.Vector3(centers[i][0] + dx, centers[i][1] + dy, z));
            }
        });
        const setCamera = r => {
            camera.position.set(x, y - r * Math.sin(phi), r * Math.cos(phi));
            camera.lookAt(x, y, 0);
            camera.updateMatrixWorld();
        };
        // Fit the perspective projection itself, including tree height. Using
        // raw ground depth wastes vertical space on a tilted narrow viewport.
        let low = 500, high = initial * 3;
        for (let step = 0; step < 22; step++) {
            const mid = (low + high) / 2;
            setCamera(mid);
            const fits = corners.every(corner => {
                const p = corner.clone().project(camera);
                return p.z > -1 && p.z < 1 && Math.abs(p.x) <= 1 - 32 / width && Math.abs(p.y) <= 1 - 32 / height;
            });
            if (fits) high = mid;
            else low = mid;
        }
        const r = high * 1.04;
        setCamera(r);
        const project = center => {
            const p = new THREE.Vector3(center[0], center[1], 0).project(camera);
            return [(p.x / 2 + 0.5) * width, (-p.y / 2 + 0.5) * height];
        };
        const screenCenters = centers.map(project);
        const boxes = screenCenters.map(([sx, sy], i) => {
            const [w, h] = groves[i].labelSize;
            return { id: groves[i].id, left: sx - w / 2, right: sx + w / 2, top: sy - h / 2, bottom: sy + h / 2 };
        });
        const visible = selectUncrowdedLabels(boxes, width, height).size;
        let collisions = 0;
        boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => { if (boxesOverlap(a, b)) collisions++; }));
        const displacement = centers.reduce((sum, center, i) => sum
            + Math.hypot(center[0] - baseline[i][0], center[1] - baseline[i][1]), 0) / groves.length;
        // Local screen-space corrections use the actual projection Jacobian,
        // so depth and aspect ratio do not turn a small push into a large jump.
        const jacobians = centers.map((center, i) => {
            const px = project([center[0] + 1, center[1]]), py = project([center[0], center[1] + 1]);
            return [px[0] - screenCenters[i][0], py[0] - screenCenters[i][0],
                px[1] - screenCenters[i][1], py[1] - screenCenters[i][1]];
        });
        return { centers, boxes, jacobians, radius: r, overlap: groundOverlap(centers),
            score: [groves.length - visible, collisions, displacement] };
    };
    const better = (a, b) => {
        for (let i = 0; i < a.score.length; i++) {
            if (a.score[i] !== b.score[i]) return a.score[i] < b.score[i];
        }
        return false;
    };
    let best = evaluate(baseline);
    const baselineRadius = best.radius;
    const baselineOverlap = best.overlap;
    const averageRadius = groves.reduce((sum, grove) => sum + Math.hypot(...grove.radius), 0) / groves.length;
    best.score[2] = 2;
    const addsGroundOverlap = candidate => [...candidate.overlap].some(([pair, depth]) => depth > (baselineOverlap.get(pair) || 0) + 1e-8);
    const accept = candidate => {
        // Never shrink the forest into tiny islands just to fit more text.
        // Existing overlaps may remain, but a label adjustment cannot create
        // additional ground collisions.
        if (candidate.radius > baselineRadius * 1.15 || addsGroundOverlap(candidate)) return false;
        candidate.score[2] = candidate.score[2] / averageRadius * 0.25
            + 2 * (candidate.radius / baselineRadius) ** 2;
        if (better(candidate, best)) { best = candidate; return true; }
        return false;
    };
    // Keep the organic baseline whenever possible. On a narrow screen, turn
    // and gently stretch that same constellation instead of making new rows.
    if (allowReflow && (best.score[0] || best.score[1])) {
        const portrait = width < height * 1.15;
        const angles = portrait ? [0, -18, 18, -36, 36, -54, 54, -72, 72] : [0, -15, 15, -30, 30];
        const stretches = portrait ? [[1, 1], [0.92, 1.2], [0.86, 1.4]] : [[1, 1], [1.12, 0.96]];
        if (portrait && groves.length <= 3) stretches.push([0.9, 1.65]);
        const seeds = [best];
        for (const angle of angles) for (const [sx, sy] of stretches) {
            if (angle === 0 && sx === 1 && sy === 1) continue;
            const radians = angle * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
            const centers = baseline.map(center => {
                const x = center[0] - origin[0], y = center[1] - origin[1];
                return [origin[0] + (x * cos - y * sin) * sx, origin[1] + (x * sin + y * cos) * sy];
            });
            const candidate = evaluate(centers);
            if (candidate.radius <= baselineRadius * 1.15 && !addsGroundOverlap(candidate)) {
                accept(candidate);
                seeds.push(candidate);
            }
        }
        // Bounded local avoidance resolves a few long headings without
        // straightening the whole forest or moving any tree within its grove.
        seeds.sort(betterSort);
        for (const seed of seeds.slice(0, 3)) {
            let current = seed;
            for (let step = 0; step < 8 && current.score[0] > 0; step++) {
                const pushes = current.centers.map(() => [0, 0]);
                current.boxes.forEach((a, i) => current.boxes.slice(i + 1).forEach((b, offset) => {
                    if (!boxesOverlap(a, b)) return;
                    const j = i + offset + 1;
                    const dx = (a.left + a.right - b.left - b.right) / 2;
                    const dy = (a.top + a.bottom - b.top - b.bottom) / 2;
                    const moveX = Math.min(a.right - b.left, b.right - a.left) + 22;
                    const moveY = Math.min(a.bottom - b.top, b.bottom - a.top) + 22;
                    const vertical = moveY < moveX * 0.85;
                    const push = vertical ? [0, Math.sign(dy || i - j) * moveY * 0.4]
                        : [Math.sign(dx || i - j) * moveX * 0.4, 0];
                    pushes[i][0] += push[0]; pushes[i][1] += push[1];
                    pushes[j][0] -= push[0]; pushes[j][1] -= push[1];
                }));
                const centers = current.centers.map((center, i) => {
                    const [a, b, c, d] = current.jacobians[i], determinant = a * d - b * c;
                    if (Math.abs(determinant) < 1e-8) return [...center];
                    const [px, py] = pushes[i];
                    const dx = (d * px - b * py) / determinant, dy = (-c * px + a * py) / determinant;
                    const limit = Math.min(...groves[i].radius) * 0.7;
                    const ox = center[0] + dx - seed.centers[i][0], oy = center[1] + dy - seed.centers[i][1];
                    const factor = Math.min(1, limit / Math.max(1, Math.hypot(ox, oy)));
                    return [seed.centers[i][0] + ox * factor, seed.centers[i][1] + oy * factor];
                });
                current = evaluate(centers);
                accept(current);
            }
        }
    }
    return { radius: best.radius,
        offsets: new Map(groves.map((g, i) => [g.id, [best.centers[i][0] - g.center[0], best.centers[i][1] - g.center[1]]])) };
}

function betterSort(a, b) {
    for (let i = 0; i < a.score.length; i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i];
    return 0;
}
