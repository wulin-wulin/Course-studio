/** Secondary titles follow a continuously visible parent, including after panning. */
export function updateForestTitleHierarchy(visibleIds, visibleSince, now, delay = 160) {
    const visible = new Set(visibleIds);
    for (const id of visibleSince.keys()) if (!visible.has(id)) visibleSince.delete(id);
    const readyIds = new Set();
    let nextRevealAt = null;
    for (const id of visible) {
        if (!visibleSince.has(id)) visibleSince.set(id, now);
        const readyAt = visibleSince.get(id) + delay;
        if (now >= readyAt) readyIds.add(id);
        else nextRevealAt = Math.min(nextRevealAt ?? Infinity, readyAt);
    }
    return { readyIds, nextRevealAt };
}
