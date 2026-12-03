import type { ForestVisualPoint } from "./forestVisibility.js";
export type ForestTreeType = "pine" | "round" | "poplar";
export function buildForestTreeTypes(points: readonly ForestVisualPoint[], visibilityOrder?: ReadonlyMap<string, readonly string[]>): Map<string, ForestTreeType>;
