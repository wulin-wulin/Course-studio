export type ForestVisualPoint = {
  id: string;
  catId: string;
  pos: readonly [number, number];
  importance?: number;
};
export function buildForestVisibilityOrder(points: readonly ForestVisualPoint[]): Map<string, string[]>;
export function selectForestVisibleIds(orders: ReadonlyMap<string, readonly string[]>, ratio: number, retainedIds?: Iterable<string | null | undefined>): Set<string>;
