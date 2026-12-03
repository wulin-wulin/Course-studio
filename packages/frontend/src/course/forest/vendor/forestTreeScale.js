/** Far-view compensation, bounded by neighbors; close views use physical size. */
export function forestTreeScale(baseHeight, projectedPixels, ratio, nearestDistance = Infinity) {
    const baseScale = 0.72;
    const emphasis = Math.max(0, Math.min(1, (2.3 - ratio) / 1.18));
    const targetPixels = 24 * emphasis;
    const desired = baseScale * targetPixels / Math.max(0.5, projectedPixels);
    const neighborLimit = nearestDistance / Math.max(1, baseHeight * 0.8);
    return Math.max(baseScale, Math.min(4.5, neighborLimit, desired));
}
