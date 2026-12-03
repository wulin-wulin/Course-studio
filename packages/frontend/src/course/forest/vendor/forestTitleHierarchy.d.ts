export function updateForestTitleHierarchy(
  visibleIds: Iterable<string>,
  visibleSince: Map<string, number>,
  now: number,
  delay?: number,
): { readyIds: Set<string>; nextRevealAt: number | null };
