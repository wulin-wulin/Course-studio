import { buildForestVisibilityOrder } from "./forestVisibility.js";

const TYPES = ["pine", "round", "poplar"];
const PERMUTATIONS = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2],
    [1, 2, 0], [2, 0, 1], [2, 1, 0],
];

/** Fixed, balanced species assignment; camera zoom never changes a tree's type. */
export function buildForestTreeTypes(points, visibilityOrder) {
    const orders = visibilityOrder || buildForestVisibilityOrder(points);
    const groups = new Map();
    for (const point of points) {
        const members = groups.get(point.catId) || [];
        members.push(point);
        groups.set(point.catId, members);
    }
    const result = new Map();
    const totalCounts = [0, 0, 0];
    const distantCounts = [0, 0, 0];
    const chapterIds = [...groups.keys()].sort(compareIds);
    for (let chapterIndex = 0; chapterIndex < chapterIds.length; chapterIndex++) {
        const chapterId = chapterIds[chapterIndex];
        const members = groups.get(chapterId);
        const byId = new Map(members.map(point => [point.id, point]));
        const ids = [...new Set(orders.get(chapterId) || [])].filter(id => byId.has(id));
        const known = new Set(ids);
        ids.push(...members.filter(point => !known.has(point.id)).sort((a, b) => compareIds(a.id, b.id)).map(point => point.id));
        const ordered = ids.map(id => byId.get(id));
        const assigned = [];

        // At most six candidates per group, even for a very large chapter.
        // A full group has one of each type; a short tail gives its extras to
        // underrepresented types, balancing both each chapter and the map.
        for (let start = 0; start < ordered.length; start += 3) {
            const group = ordered.slice(start, start + 3);
            let best = null;
            let bestScore = null;
            for (const permutation of PERMUTATIONS) {
                const types = permutation.slice(0, group.length);
                const counts = [...totalCounts];
                const farCounts = [...distantCounts];
                for (let i = 0; i < types.length; i++) {
                    counts[types[i]]++;
                    if (start === 0 && i < 2) farCounts[types[i]]++;
                }
                let proximity = 0;
                group.forEach((point, i) => {
                    for (const previous of assigned) {
                        if (previous.type !== types[i]) continue;
                        const distance = Math.max(140, Math.hypot(
                            point.pos[0] - previous.point.pos[0],
                            point.pos[1] - previous.point.pos[1],
                        ));
                        proximity += (350 / distance) ** 2;
                    }
                });
                const rotation = chapterIndex % 3;
                const tieBreak = types.reduce((score, type, i) => score + ((type - rotation + 3) % 3) * 3 ** (2 - i), 0);
                const score = [spread(counts), start === 0 ? spread(farCounts) : 0, proximity, tieBreak];
                if (bestScore === null || compareScores(score, bestScore) < 0) {
                    best = types;
                    bestScore = score;
                }
            }
            group.forEach((point, i) => {
                const type = best[i];
                result.set(point.id, TYPES[type]);
                totalCounts[type]++;
                if (start === 0 && i < 2) distantCounts[type]++;
                assigned.push({ point, type });
            });
        }
    }
    return result;
}

function spread(counts) {
    return Math.max(...counts) - Math.min(...counts);
}

function compareScores(first, second) {
    for (let i = 0; i < first.length; i++) {
        if (Math.abs(first[i] - second[i]) > 1e-9) return first[i] - second[i];
    }
    return 0;
}

function compareIds(first, second) {
    return String(first).localeCompare(String(second), "en");
}
