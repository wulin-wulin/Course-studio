/** Fixed per-cluster reveal order. Camera changes only select a prefix. */
export function buildForestVisibilityOrder(points) {
    const groups = new Map();
    for (const point of points) {
        const group = groups.get(point.catId) || [];
        group.push(point);
        groups.set(point.catId, group);
    }
    const orders = new Map();
    const tieBreak = (a, b) => String(a.id).localeCompare(String(b.id), "en");
    for (const [clusterId, members] of groups) {
        const remaining = [...members].sort((a, b) => (b.importance || 0) - (a.importance || 0) || tieBreak(a, b));
        const selected = remaining.length ? [remaining.shift()] : [];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        let low = Infinity, high = -Infinity;
        for (const point of members) {
            minX = Math.min(minX, point.pos[0]); maxX = Math.max(maxX, point.pos[0]);
            minY = Math.min(minY, point.pos[1]); maxY = Math.max(maxY, point.pos[1]);
            low = Math.min(low, Number(point.importance) || 0); high = Math.max(high, Number(point.importance) || 0);
        }
        const maxDistance = Math.max(1, Math.hypot(maxX - minX, maxY - minY));
        const spread = Math.max(0.01, high - low);
        // Incremental nearest distances keep large chapters quadratic rather
        // than repeatedly measuring every selected point during each sort.
        const nearest = new Map(remaining.map(point => [point.id, Infinity]));
        while (remaining.length) {
            const last = selected[selected.length - 1];
            let bestIndex = 0;
            let bestScore = -Infinity;
            remaining.forEach((point, i) => {
                const distance = Math.min(nearest.get(point.id),
                    Math.hypot(point.pos[0] - last.pos[0], point.pos[1] - last.pos[1]));
                nearest.set(point.id, distance);
                const score = distance / maxDistance * 0.65
                    + ((Number(point.importance) || 0) - low) / spread * 0.35;
                if (score > bestScore || (score === bestScore && tieBreak(point, remaining[bestIndex]) < 0)) {
                    bestIndex = i;
                    bestScore = score;
                }
            });
            selected.push(remaining.splice(bestIndex, 1)[0]);
        }
        orders.set(clusterId, selected.map(point => point.id));
    }
    return orders;
}

export function selectForestVisibleIds(orders, ratio, retainedIds = []) {
    const visible = new Set();
    const known = new Set();
    for (const ids of orders.values()) {
        // A large grove needs a small stand of trees, rather than the same two
        // pinpoints as a four-topic grove. Reveal order remains a stable prefix.
        const root = Math.sqrt(ids.length);
        const count = ratio < 0.75 ? Math.max(1, Math.min(5, Math.floor(root * 0.55)))
            : ratio < 1.12 ? Math.max(2, Math.min(10, Math.floor(root)))
                : ratio < 1.45 ? Math.max(3, Math.min(16, Math.floor(root * 1.45)))
                    : ratio < 1.85 ? Math.max(4, Math.min(24, Math.floor(root * 1.9))) : Infinity;
        ids.forEach(id => known.add(id));
        ids.slice(0, count).forEach(id => visible.add(id));
    }
    for (const id of retainedIds) if (known.has(id)) visible.add(id);
    return visible;
}
