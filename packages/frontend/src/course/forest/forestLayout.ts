import type { ForestIndex, ForestPoint, ForestSequenceEdge } from "./types";
import { getForestPalette } from "./vendor/forestAppearance.js";

type Position = [number, number];
type Grove = { center: Position; radius: Position };
const SLOT_SPACING = 370;
const GROVE_GAP = 160;
// Also covers the small Catmull-Rom bulge beyond the authored control points.
const GROVE_ENVELOPE = 1.12;

/** Presentation-only layout: the source course, membership and edges stay intact. */
export function createForestLayout(index: ForestIndex): ForestIndex {
  const forest = structuredClone(index);
  const chapterOrder = stableOrder(
    forest.clusters.map((chapter) => chapter.id),
    forest.sequences?.cluster ?? [],
  );
  const colorByChapter = new Map(chapterOrder.map((id, i) => [id, getForestPalette(i)]));
  const groveByChapter = new Map<string, Grove>();
  const slotsByChapter = new Map(chapterOrder.map((id) => [
    id, slotsFor(forest.points.filter((point) => point.clusterId === id).length),
  ]));

  // The camera looks from negative world Y: the upper grove is farther away.
  const triangle: Grove[] = [
    { center: [1250, 1120], radius: [660, 490] },
    { center: [2750, 1150], radius: [660, 490] },
    { center: [2000, 2240], radius: [615, 445] },
  ];
  chapterOrder.forEach((id, chapterIndex) => {
    const angle = Math.PI / 2 + chapterIndex * Math.PI * 2 / chapterOrder.length;
    groveByChapter.set(id, chapterOrder.length === 3 ? triangle[chapterIndex]! : {
      center: [2000 + Math.cos(angle) * 850, 1500 + Math.sin(angle) * 720],
      radius: [610, 460],
    });
  });

  // Keep the small-course arrangement stable. Larger chapters gain
  // real ground area instead of compressing more trees into the same ring.
  for (const id of chapterOrder) {
    const slots = slotsByChapter.get(id)!;
    if (slots.length <= 5) continue;
    const grove = groveByChapter.get(id)!;
    const extent = Math.max(...slots.map(([x, y]) => Math.hypot(x, y)));
    // A padded circle contains even diagonal hex slots; organic indentation
    // and the polygon's chords still leave clearance around the outer trees.
    const radius = Math.ceil((extent + 220) / 0.9);
    grove.radius = [Math.max(grove.radius[0], radius), Math.max(grove.radius[1], radius)];
  }
  if (chapterOrder.length === 3 && chapterOrder.some((id) => slotsByChapter.get(id)!.length > 5)) {
    const [left, right, back] = chapterOrder.map((id) => groveByChapter.get(id)!) as [Grove, Grove, Grove];
    const separation = Math.max(1500,
      GROVE_ENVELOPE * (left.radius[0] + right.radius[0]) + GROVE_GAP);
    left.center[0] = 2000 - separation / 2;
    right.center[0] = 2000 + separation / 2;
    back.center[1] = Math.max(2240,
      Math.max(left.center[1] + left.radius[1] * GROVE_ENVELOPE,
        right.center[1] + right.radius[1] * GROVE_ENVELOPE)
      + back.radius[1] * GROVE_ENVELOPE + GROVE_GAP);
  } else if (chapterOrder.length !== 3) {
    packGroves(chapterOrder.map((id) => groveByChapter.get(id)!));
  }

  for (const chapter of forest.clusters) {
    Object.assign(chapter, colorByChapter.get(chapter.id)!);
    const grove = groveByChapter.get(chapter.id)!;
    const members = forest.points.filter((point) => point.clusterId === chapter.id);
    const order = stableOrder(members.map((point) => point.id), forest.sequences?.point ?? []);
    const byId = new Map(members.map((point) => [point.id, point]));
    const ordered = order.map((id) => byId.get(id)!);
    const positions = assignSlots(ordered, slotsByChapter.get(chapter.id)!, forest.sequences?.point ?? []);

    ordered.forEach((point, pointIndex) => {
      const local = positions[pointIndex]!;
      point.pos = [grove.center[0] + local[0], grove.center[1] + local[1]];
      // scene3d turns scale into a 300-unit tree; restrained variation keeps
      // nearby crowns separate without exaggerating importance differences.
      const importance = Math.max(0, Math.min(1, point.importance ?? 0.6));
      point.scale = Math.round((0.91 + importance * 0.22) * 100) / 100;
    });

    const phase = hash(chapter.id) / 0x100000000 * Math.PI * 2;
    chapter.polygon = Array.from({ length: 12 }, (_, step): Position => {
      const angle = step / 12 * Math.PI * 2;
      const organic = 1 + Math.sin(angle * 3 + phase) * 0.045
        + Math.cos(angle * 2 - phase) * 0.025;
      return [
        Math.round(grove.center[0] + Math.cos(angle) * grove.radius[0] * organic),
        Math.round(grove.center[1] + Math.sin(angle) * grove.radius[1] * organic),
      ];
    });
    // Keep the chapter heading attached to the same grove center at every zoom.
    chapter.labelPos = [...grove.center];
  }
  return forest;
}

function slotsFor(count: number): Position[] {
  // Irregular but evenly spaced clearings, rather than a visibly rigid grid.
  if (count === 1) return [[0, -320]];
  if (count === 2) return [[-210, -30], [210, 45]];
  if (count === 3) return [[-260, -160], [260, -140], [0, 220]];
  if (count === 4) return [[-235, 170], [225, 185], [245, -185], [-220, -195]];
  if (count === 5) return [[-350, 145], [0, 255], [350, 130], [205, -220], [-195, -230]];
  // Concentric hexagonal lattice rings give a true 370-unit minimum distance.
  // The center is deliberately absent, leaving a clearing for the chapter name.
  // Rotate each ring to the nearest previous slot: the sequence walks around
  // one ring and then crosses to its neighbor without jumping across the grove.
  const slots: Position[] = [];
  const directions: Position[] = [[-1, 1], [-1, 0], [0, -1], [1, -1], [1, 0], [0, 1]];
  for (let ring = 1; slots.length < count; ring += 1) {
    let q = ring;
    let r = 0;
    const ringSlots: Position[] = [];
    for (const [dq, dr] of directions) {
      for (let step = 0; step < ring; step += 1) {
        ringSlots.push([SLOT_SPACING * (q + r / 2), SLOT_SPACING * Math.sqrt(3) / 2 * r]);
        q += dq;
        r += dr;
      }
    }
    const previous = slots[slots.length - 1];
    let first = 0;
    if (previous) {
      for (let i = 1; i < ringSlots.length; i += 1) {
        const distance = (p: Position) => Math.hypot(p[0] - previous[0], p[1] - previous[1]);
        if (distance(ringSlots[i]!) < distance(ringSlots[first]!) - 0.001) first = i;
      }
    }
    for (let i = 0; i < ringSlots.length && slots.length < count; i += 1) {
      slots.push(ringSlots[(first + i) % ringSlots.length]!);
    }
  }
  return slots;
}

/** Compact, deterministic woodland clearings without horizontal rows or columns. */
function packGroves(groves: Grove[]): void {
  if (!groves.length) return;
  const placed: Grove[] = [];
  groves.forEach((grove, index) => {
    if (!placed.length) { grove.center = [0, 0]; placed.push(grove); return; }
    let best: Position | null = null;
    let bestCost = Infinity;
    const previous = placed[placed.length - 1]!;
    for (const neighbor of placed) for (let angleIndex = 0; angleIndex < 40; angleIndex++) {
      const angle = angleIndex * Math.PI * 2 / 40 + index * 2.399963;
      const xSpan = (grove.radius[0] + neighbor.radius[0]) * GROVE_ENVELOPE + GROVE_GAP;
      const ySpan = (grove.radius[1] + neighbor.radius[1]) * GROVE_ENVELOPE + GROVE_GAP;
      const point: Position = [neighbor.center[0] + Math.cos(angle) * xSpan * 1.42,
        neighbor.center[1] + Math.sin(angle) * ySpan * 1.42];
      if (placed.some(other => Math.abs(point[0] - other.center[0]) < (grove.radius[0] + other.radius[0]) * GROVE_ENVELOPE + GROVE_GAP
          && Math.abs(point[1] - other.center[1]) < (grove.radius[1] + other.radius[1]) * GROVE_ENVELOPE + GROVE_GAP)) continue;
      const cost = Math.hypot(point[0] / 1.25, point[1])
        + Math.hypot(point[0] - previous.center[0], point[1] - previous.center[1]) * 0.18;
      if (cost < bestCost) { best = point; bestCost = cost; }
    }
    grove.center = best ?? [Math.max(...placed.map(other => other.center[0] + other.radius[0] * GROVE_ENVELOPE))
      + grove.radius[0] * GROVE_ENVELOPE + GROVE_GAP, 0];
    placed.push(grove);
  });
  const centerX = (Math.min(...groves.map(g => g.center[0] - g.radius[0]))
    + Math.max(...groves.map(g => g.center[0] + g.radius[0]))) / 2;
  const centerY = (Math.min(...groves.map(g => g.center[1] - g.radius[1]))
    + Math.max(...groves.map(g => g.center[1] + g.radius[1]))) / 2;
  groves.forEach(grove => { grove.center = [grove.center[0] + 2000 - centerX, grove.center[1] + 1500 - centerY]; });
}

function assignSlots(points: ForestPoint[], slots: Position[], sequence: ForestSequenceEdge[]): Position[] {
  if (points.length < 2) return slots;
  const sequenceKeys = new Set(sequence.map((edge) => pairKey(edge.fromId, edge.toId)));
  const terms = points.map((point) => new Set((point.keyTerms ?? []).map(normalizeTerm).filter(Boolean)));
  const weights = points.map((point, i) => points.map((other, j) => {
    if (i === j) return 0;
    const related = point.related ?? [];
    const otherRelated = other.related ?? [];
    const sharedTerms = [...terms[i]!].filter((term) => terms[j]!.has(term)).length;
    return (sequenceKeys.has(pairKey(point.id, other.id)) ? 4 : 0)
      + (related.includes(other.id) || otherRelated.includes(point.id) ? 1.5 : 0)
      + Math.min(2, sharedTerms) * 0.8;
  }));

  if (points.length > 7) {
    // Bounded pair swaps preserve spacing while bringing related topics closer
    // in larger chapters. Zero-weight chapters retain their source order.
    const assignment = slots.map((_, i) => i);
    const distances = slots.map(a => slots.map(b => Math.hypot(a[0] - b[0], a[1] - b[1])));
    for (let pass = 0; pass < 2; pass++) {
      let improved = false;
      for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
        const a = assignment[i]!, b = assignment[j]!;
        let delta = 0;
        for (let k = 0; k < points.length; k++) {
          if (k === i || k === j) continue;
          const other = assignment[k]!;
          delta += (weights[i]![k]! - weights[j]![k]!)
            * (distances[b]![other]! - distances[a]![other]!);
        }
        if (delta < -0.001) {
          [assignment[i], assignment[j]] = [b, a];
          improved = true;
        }
      }
      if (!improved) break;
    }
    return assignment.map(i => slots[i]!);
  }

  let best = slots.map((_, i) => i);
  let bestScore = Infinity;
  const candidate: number[] = [];
  const occupied = new Set<number>();
  const visit = (score: number) => {
    if (score >= bestScore) return;
    const index = candidate.length;
    if (index === points.length) {
      best = [...candidate];
      bestScore = score;
      return;
    }
    for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
      if (occupied.has(slotIndex)) continue;
      const position = slots[slotIndex]!;
      // Source order is the stable tie-break, never an invented relationship.
      let addition = Math.abs(index - slotIndex) * 0.00001;
      for (let previous = 0; previous < index; previous += 1) {
        const other = slots[candidate[previous]!]!;
        addition += weights[index]![previous]!
          * Math.hypot(position[0] - other[0], position[1] - other[1]);
      }
      occupied.add(slotIndex);
      candidate.push(slotIndex);
      visit(score + addition);
      candidate.pop();
      occupied.delete(slotIndex);
    }
  };
  visit(0);
  return best.map((slotIndex) => slots[slotIndex]!);
}

function stableOrder(ids: string[], edges: ForestSequenceEdge[]): string[] {
  const idsSet = new Set(ids);
  const remaining = new Set(ids);
  const result: string[] = [];
  while (remaining.size > 0) {
    const next = ids.find((id) => remaining.has(id) && !edges.some((edge) => (
      edge.toId === id && edge.fromId !== id && idsSet.has(edge.fromId) && remaining.has(edge.fromId)
    ))) ?? ids.find((id) => remaining.has(id))!;
    result.push(next);
    remaining.delete(next);
  }
  return result;
}

function normalizeTerm(term: string): string {
  return term.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/g, "");
}

function pairKey(first: string, second: string): string {
  return first < second ? `${first}\0${second}` : `${second}\0${first}`;
}

function hash(value: string): number {
  let result = 2166136261;
  for (const character of value) result = Math.imul(result ^ character.charCodeAt(0), 16777619);
  return result >>> 0;
}
