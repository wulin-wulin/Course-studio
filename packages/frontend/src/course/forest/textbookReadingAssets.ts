import type { TextbookContentBlock, TextbookLearningAsset } from "./types";

type ReadingAssetOptions = {
  blocks: readonly TextbookContentBlock[];
  visibleBlocks: readonly TextbookContentBlock[];
  contentAssets?: readonly TextbookLearningAsset[];
  pointAssets?: readonly TextbookLearningAsset[];
  pointAnimationType?: string;
  pointAnimationTitle?: string;
  pointAnimationSuggestion?: string;
  includeSupport: boolean;
};

const activityTypes = new Set(["exercise", "formative-check", "ordering-check", "quantization-lab"]);
const demonstrationKinds = new Set<TextbookContentBlock["kind"]>([
  "mechanism", "procedure", "worked-example", "example", "table", "figure",
]);

/** Keep activities and demonstrations independent as the visible reading depth changes. */
export function resolveTextbookReadingAssets({
  blocks,
  visibleBlocks,
  contentAssets = [],
  pointAssets = [],
  pointAnimationType,
  pointAnimationTitle,
  pointAnimationSuggestion,
  includeSupport,
}: ReadingAssetOptions) {
  const authored = new Map<string, TextbookLearningAsset>();
  for (const asset of [...contentAssets, ...pointAssets]) {
    if (!authored.has(asset.id)) authored.set(asset.id, asset);
  }

  const assets: TextbookLearningAsset[] = [];
  const pointRuntime = runtimeName(pointAnimationType);
  const explicitRuntimes = new Set([...authored.values()].flatMap((asset) => {
    const runtime = runtimeName(asset.animationType);
    return runtime && !activityTypes.has(asset.type) ? [runtime] : [];
  }));
  const pendingAnimations = new Map<string, TextbookLearningAsset["depth"]>();
  if (pointRuntime && !explicitRuntimes.has(pointRuntime)) pendingAnimations.set(pointRuntime, "core");

  for (const asset of authored.values()) {
    const runtime = runtimeName(asset.animationType);
    if (asset.animationType && (activityTypes.has(asset.type) || !runtime)) {
      const { animationType: _runtime, ...activity } = asset;
      assets.push(activity);
      if (runtime && !explicitRuntimes.has(runtime) && !pendingAnimations.has(runtime)) {
        pendingAnimations.set(runtime, asset.depth);
      }
    } else if (!runtime && asset.type === "animation" && pointRuntime && pendingAnimations.has(pointRuntime)) {
      assets.push({ ...asset, animationType: pointRuntime });
      pendingAnimations.delete(pointRuntime);
      explicitRuntimes.add(pointRuntime);
    } else {
      assets.push(asset);
    }
  }

  const demonstrations: TextbookLearningAsset[] = [];
  const usedIds = new Set(authored.keys());
  for (const [runtime, depth] of pendingAnimations) {
    const suggestion = runtime === pointRuntime ? pointAnimationSuggestion?.trim() : undefined;
    const anchor = demonstrationAnchor(blocks, runtime, suggestion);
    let id = `animation-${runtime}`;
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `animation-${runtime}-${suffix}`;
    usedIds.add(id);
    demonstrations.push({
      id,
      type: "animation",
      anchorBlockId: anchor?.id ?? "",
      animationType: runtime,
      title: runtime === pointRuntime && pointAnimationTitle ? pointAnimationTitle : "交互演示",
      moduleId: anchor?.moduleId,
      depth,
      ...(suggestion ? { fallback: { markdown: suggestion } } : {}),
    });
  }

  const blockOrder = new Map(blocks.map((block, index) => [block.id, { block, index }]));
  const visibleIds = new Set(visibleBlocks.map((block) => block.id));
  const byAnchor = new Map<string, TextbookLearningAsset[]>();
  const unanchored: TextbookLearningAsset[] = [];
  const visibleAssets = [...demonstrations, ...assets].filter((asset) => includeSupport || readingPriority(asset) > 0);
  const selectedAnimations = new Map<string, TextbookLearningAsset>();
  for (const asset of visibleAssets) {
    const runtime = asset.animationType;
    if (!runtime) continue;
    const selected = selectedAnimations.get(runtime);
    if (!selected || readingPriority(asset) > readingPriority(selected)) selectedAnimations.set(runtime, asset);
  }

  for (const asset of visibleAssets) {
    if (asset.animationType && selectedAnimations.get(asset.animationType) !== asset) continue;
    const original = blockOrder.get(asset.anchorBlockId);
    const anchor = visibleIds.has(asset.anchorBlockId)
      ? asset.anchorBlockId
      : nearestVisibleAnchor(original?.index, original?.block.moduleId ?? asset.moduleId, blockOrder, visibleIds);
    if (anchor) {
      const anchored = byAnchor.get(anchor) ?? [];
      anchored.push(asset);
      byAnchor.set(anchor, anchored);
    } else {
      unanchored.push(asset);
    }
  }

  return { byAnchor, unanchored, hasAnimation: selectedAnimations.size > 0 };
}

function runtimeName(value: string | undefined) {
  const name = value?.trim();
  return name && name !== "none" ? name : undefined;
}

function readingPriority(asset: TextbookLearningAsset) {
  if (asset.depth === "core") return 2;
  return asset.depth ? 0 : 1;
}

function nearestVisibleAnchor(
  originIndex: number | undefined,
  moduleId: string | undefined,
  blockOrder: ReadonlyMap<string, { block: TextbookContentBlock; index: number }>,
  visibleIds: ReadonlySet<string>,
) {
  let nearest: string | undefined;
  let nearestInModule: string | undefined;
  let distance = Number.POSITIVE_INFINITY;
  let moduleDistance = Number.POSITIVE_INFINITY;

  // A tie stays with the earlier block so the activity follows the explanation.
  for (const [id, { block, index }] of blockOrder) {
    if (!visibleIds.has(id)) continue;
    const nextDistance = originIndex === undefined ? index : Math.abs(index - originIndex);
    if (originIndex !== undefined && nextDistance < distance) {
      nearest = id;
      distance = nextDistance;
    }
    if (moduleId && block.moduleId === moduleId && nextDistance < moduleDistance) {
      nearestInModule = id;
      moduleDistance = nextDistance;
    }
  }
  return nearestInModule ?? nearest;
}

function demonstrationAnchor(
  blocks: readonly TextbookContentBlock[],
  runtime: string,
  suggestion: string | undefined,
) {
  const candidates = blocks.filter((block) => demonstrationKinds.has(block.kind));
  const terms = readingTerms(`${runtime.replace(/([a-z\d])([A-Z])/g, "$1 $2")} ${suggestion ?? ""}`);
  let best: TextbookContentBlock | undefined;
  let bestScore = -1;
  for (const block of candidates) {
    const title = readingTerms(block.title ?? "");
    const body = readingTerms(block.markdown);
    let score = block.depth === "support" || block.depth === "advanced" ? 0 : 1;
    for (const term of terms) {
      if (title.has(term)) score += 3;
      else if (body.has(term)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = block;
    }
  }
  return best ?? blocks.find((block) => block.kind === "definition" || block.kind === "explanation");
}

function readingTerms(value: string): Set<string> {
  const matches = value.toLowerCase().match(/[a-z\d]{3,}|\p{Script=Han}{2,}/gu) ?? [];
  return new Set(matches.flatMap((text) => {
    if (/^[a-z\d]+$/.test(text)) return [text];
    const characters = Array.from(text);
    return characters.slice(1).map((character, index) => characters[index]! + character);
  }));
}
