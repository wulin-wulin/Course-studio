import assert from "node:assert/strict";
import { before, test } from "node:test";
import { build } from "esbuild";
import * as THREE from "three";
import { buildForestVisibilityOrder, selectForestVisibleIds } from "../src/course/forest/vendor/forestVisibility.js";
import { buildForestTreeTypes } from "../src/course/forest/vendor/forestTreeTypes.js";
import { getForestPalette, getFoliageColor } from "../src/course/forest/vendor/forestAppearance.js";
import { createTree } from "../src/course/forest/vendor/tree_factory.js";
import { Scene3D } from "../src/course/forest/vendor/scene3d.js";
import { arrangeOverviewGroves, boxesOverlap, selectUncrowdedLabels } from "../src/course/forest/vendor/forestOverview.js";
import { forestTreeScale } from "../src/course/forest/vendor/forestTreeScale.js";
import { updateForestTitleHierarchy } from "../src/course/forest/vendor/forestTitleHierarchy.js";

let presentation;
before(async () => {
  const result = await build({
    stdin: {
      contents: [
        'export * from "./src/course/forest/forestLayout.ts";',
        'export * from "./src/course/forest/forestTitles.ts";',
        'export * from "./src/course/forest/forestAdapter.ts";',
      ].join("\n"),
      resolveDir: process.cwd(),
    },
    bundle: true, platform: "node", format: "esm", target: "node20", write: false,
  });
  presentation = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
});

function course(sizes = [5, 5, 4]) {
  const clusters = sizes.map((_, i) => ({ id: `c${i}`, title: `Chapter ${i}`, accent: "#123456" }));
  const points = sizes.flatMap((count, c) => Array.from({ length: count }, (_, i) => ({
    id: `c${c}-p${i}`, title: `Topic ${c}.${i}`, clusterId: `c${c}`, pos: [i * 13, c * 17],
    importance: (i % 6) / 6, keyTerms: [`Topic ${c}`], origin: "textbook", videoClipCount: i % 2,
    related: i ? [`c${c}-p${i - 1}`] : [],
  })));
  return { courseId: "regression", clusters, points, sequences: {
    cluster: clusters.slice(1).map((c, i) => ({ fromId: clusters[i].id, toId: c.id })),
    point: points.filter(p => p.related.length).map(p => ({ fromId: p.related[0], toId: p.id })),
  } };
}

function visualPoints(index) {
  return index.points.map(p => ({ ...p, catId: p.clusterId }));
}

test("layout is deterministic and keeps course content, membership, reading order and input intact", () => {
  const input = course();
  const before = structuredClone(input);
  const layout = presentation.createForestLayout(input);
  assert.deepEqual(input, before);
  assert.deepEqual(layout, presentation.createForestLayout(input));
  assert.deepEqual(layout.sequences, input.sequences);
  assert.deepEqual(presentation.buildCourseReadingOrder(layout).map(p => p.id),
    presentation.buildCourseReadingOrder(input).map(p => p.id));
  layout.points.forEach((point, i) => {
    const { pos, scale, ...data } = point;
    const { pos: originalPosition, ...originalData } = input.points[i];
    assert.deepEqual(data, originalData);
    assert.ok(pos.every(Number.isFinite));
    assert.ok(scale > 0);
  });
  assert.equal(new Set(layout.clusters.map(c => c.accent)).size, 3);
  assert.equal(layout.points.length, 14);
});

test("large chapters gain space and separate groves instead of overlapping trees", () => {
  for (const sizes of [[50, 50, 50], [12, 1, 0, 20, 3, 8, 4, 9]]) {
    const layout = presentation.createForestLayout(course(sizes));
    const boxes = [];
    for (const cluster of layout.clusters) {
      const members = layout.points.filter(p => p.clusterId === cluster.id);
      for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
        assert.ok(Math.hypot(members[i].pos[0] - members[j].pos[0], members[i].pos[1] - members[j].pos[1]) >= 350);
      }
      boxes.push({
        minX: Math.min(...cluster.polygon.map(p => p[0])), maxX: Math.max(...cluster.polygon.map(p => p[0])),
        minY: Math.min(...cluster.polygon.map(p => p[1])), maxY: Math.max(...cluster.polygon.map(p => p[1])),
      });
      assert.ok(cluster.labelPos.every(Number.isFinite));
    }
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => {
      assert.ok(a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY);
    }));
  }
  assert.deepEqual(presentation.createForestLayout(course([])).points, []);
});

test("reveal stages are nested and keep selected and path points available", () => {
  const points = visualPoints(presentation.createForestLayout(course()));
  const orders = buildForestVisibilityOrder(points);
  assert.deepEqual(orders, buildForestVisibilityOrder([...points].reverse()));
  let previous = new Set();
  for (const [ratio, count] of [[0.6, 3], [1, 6], [1.2, 9], [1.5, 12], [2, 14]]) {
    const visible = selectForestVisibleIds(orders, ratio);
    assert.equal(visible.size, count);
    for (const id of previous) assert.ok(visible.has(id));
    previous = visible;
  }
  const last = orders.get("c0").at(-1);
  const retained = selectForestVisibleIds(orders, 0.6, [last, "unknown"]);
  assert.ok(retained.has(last));
  assert.ok(!retained.has("unknown"));
});

test("tree species are balanced within each grove and stable across input order", () => {
  const points = visualPoints(presentation.createForestLayout(course()));
  const orders = buildForestVisibilityOrder(points);
  const types = buildForestTreeTypes(points, orders);
  assert.deepEqual(types, buildForestTreeTypes([...points].reverse()));
  const farCounts = { pine: 0, round: 0, poplar: 0 };
  for (const ids of orders.values()) {
    const counts = { pine: 0, round: 0, poplar: 0 };
    ids.forEach(id => counts[types.get(id)]++);
    ids.slice(0, 2).forEach(id => farCounts[types.get(id)]++);
    assert.ok(Math.max(...Object.values(counts)) - Math.min(...Object.values(counts)) <= 1);
    assert.equal(new Set(ids.slice(0, 3).map(id => types.get(id))).size, 3);
  }
  assert.deepEqual(Object.values(farCounts).sort(), [2, 2, 2]);
});

test("natural soft foliage preserves cluster hues and leaves tree trunks identifiable", () => {
  for (let i = 0; i < 6; i++) {
    const palette = getForestPalette(i);
    const base = new THREE.Color(palette.accent).getHSL({}, THREE.SRGBColorSpace);
    const leaf = new THREE.Color(getFoliageColor(palette.accent)).getHSL({}, THREE.SRGBColorSpace);
    assert.ok(Math.abs(base.h - leaf.h) < 0.01);
    assert.ok(leaf.l >= 0.53 && leaf.l <= 0.67);
    assert.ok(leaf.s <= 0.47);
  }
  for (const treeType of ["pine", "round", "poplar"]) {
    const tree = createTree({ seed: 42, scale: 300, domainColor: getFoliageColor(getForestPalette(0).accent), lod: "high", treeType });
    let trunks = 0, leaves = 0;
    tree.traverse(object => {
      if (!object.isMesh) return;
      if (object.userData.treePart === "trunk") trunks++;
      else if (object.userData.treePart === "foliage") leaves++;
      else assert.fail("Every tree mesh must distinguish trunk from foliage");
    });
    assert.equal(trunks, 1);
    assert.ok(leaves > 0);
    if (treeType === "poplar") {
      const size = new THREE.Box3().setFromObject(tree, true).getSize(new THREE.Vector3());
      assert.ok(size.y > size.x * 2.4);
    }
  }
});

test("titles retain full wording and support old courses plus optional authored stages", () => {
  const title = "工具接口、技能与运行框架";
  assert.equal(presentation.getForestTitleStages(title)[0], "工具接口");
  assert.equal(presentation.getForestTitleStages(title).at(-1), title);
  assert.deepEqual(presentation.getForestTitleStages("有限状态机（FSM）", ["状态机"]),
    ["状态机", "状态机", "有限状态机", "有限状态机（FSM）"]);
  assert.deepEqual(presentation.getForestTitleStages("完整标题", [], ["词", "短标题", "较完整标题"]),
    ["词", "短标题", "较完整标题", "完整标题"]);
  assert.deepEqual(presentation.getForestTitleStages("没有关键词的标题"), Array(4).fill("没有关键词的标题"));
});

test("renderer retains sequence endpoints at far zoom and hides them again when the layer closes", () => {
  const scene = Object.create(Scene3D.prototype);
  const points = visualPoints(presentation.createForestLayout(course([5])));
  const makeLabel = () => ({ style: {}, dataset: {}, classList: { toggle() {} }, textContent: "" });
  Object.assign(scene, {
    treeMeta: points.map(p => ({ ...p, mesh: new THREE.Group(), label: makeLabel(),
      fullTitle: p.title, titleStages: ["key", "short", "detail", p.title], scale: 1 })),
    _visibilityOrder: buildForestVisibilityOrder(points), _visibleTargetIds: new Set(),
    _learningPathIdSet: new Set(), _sequencePointIds: new Set(), _best: { r: 5000 },
    _state: { r: 5000 }, highGroup: new THREE.Group(), _levelGroup: new THREE.Group(),
    sequenceGroup: new THREE.Group(), layout: { domains: [] }, _updateLabelPositions() {},
  });
  scene._applyVisibility();
  assert.ok(scene.treeMeta.every(point => point.label.style.display === "none"));
  const visibleId = [...scene._visibleTargetIds][0];
  scene.setHover(visibleId);
  scene.setSelected(visibleId);
  assert.ok(scene.treeMeta.every(point => point.label.style.display === "none"));
  scene._state.r = 5000 / 1.2;
  scene._applyVisibility();
  assert.ok(scene.treeMeta.some(point => point.label.style.display !== "none"));
  scene._state.r = 5000;
  scene.setSelected(null);
  scene.setHover(null);
  scene._applyVisibility();
  const hidden = points.filter(p => !scene._visibleTargetIds.has(p.id));
  scene.setSequenceEdges({ cluster: [], point: [{ fromId: hidden[0].id, toId: hidden[1].id }] });
  assert.ok(scene._visibleTargetIds.has(hidden[0].id) && scene._visibleTargetIds.has(hidden[1].id));
  scene._advanceTreeFades(performance.now() + 200);
  scene._syncSequenceVisibility();
  assert.ok(scene.sequenceGroup.children.every(edge => edge.visible));
  scene.setSelected(hidden[0].id);
  scene.clearSequenceEdges();
  scene._advanceTreeFades(performance.now() + 200);
  assert.ok(scene._visibleTargetIds.has(hidden[0].id));
  const faded = scene.treeMeta.find(p => p.id === hidden[1].id);
  assert.equal(faded.targetVisible, false);
  assert.equal(faded.mesh.visible, false);
  assert.equal(faded.label.style.display, "none");
});

test("camera bounds adapt to larger forests and return to the complete overview", () => {
  const scene = Object.create(Scene3D.prototype);
  Object.assign(scene, {
    camera: new THREE.PerspectiveCamera(35, 1.4, 10, 22000),
    layout: { points: [{ pos: [-10000, -10000] }, { pos: [14000, 14000] }], domains: [] },
    _state: { r: 1000, target: { x: 0, y: 0 } }, _updateCamera() {},
  });
  scene._computeBestView();
  scene.resetView();
  assert.equal(scene._state.r, scene._best.r);
  assert.ok(scene._maxRadius > scene._best.r);
  assert.ok(scene.camera.far > scene._maxRadius);
  scene.zoomBy(1 / 1.2);
  assert.ok(scene._state.r > scene._best.r);
});

test("overview reflows complete groves for readable centered titles without cumulative drift", () => {
  const input = presentation.createForestLayout(course());
  const before = structuredClone(input);
  for (const [width, height] of [[1100, 600], [700, 480], [460, 500], [360, 480]]) {
    const { layout, data } = presentation.buildSceneInputs(input);
    const scene = Object.create(Scene3D.prototype);
    const labelSizes = [[128, 40], [260, 64], [192, 40]];
    const labels = layout.domains.map((domain, i) => {
      let maxWidth = labelSizes[i][0];
      return { id: domain.id, poly: domain.polygon, pos: domain.label_pos, el: {
        style: { setProperty(name, value) { if (name === "--forest-domain-max-width") maxWidth = parseFloat(value); } },
        get offsetWidth() { return Math.min(labelSizes[i][0], maxWidth); },
        get offsetHeight() { return Math.ceil(labelSizes[i][0] / maxWidth) * labelSizes[i][1]; },
      } };
    });
    Object.assign(scene, {
      layout, data, _baseLayout: structuredClone(layout), _labelEls: labels,
      container: { clientWidth: width, clientHeight: height },
      camera: new THREE.PerspectiveCamera(35, width / height, 10, 1e6),
      _domainObjects: new Map(layout.domains.map(d => [d.id, [new THREE.Group(), new THREE.Group()]])),
      treeMeta: input.points.map(p => ({ id: p.id, catId: p.clusterId, pos: [...p.pos], mesh: new THREE.Group(), originMarker: new THREE.Group() })),
    });
    scene._computeBestView(true);
    const first = structuredClone(layout);
    scene._computeBestView(true);
    assert.deepEqual(layout, first, "Repeated overview must not accumulate offsets");
    assert.deepEqual(input, before, "Presentation layout cannot mutate the source course");
    const best = scene._best;
    scene.camera.up.set(0, 0, 1);
    scene.camera.position.set(best.target.x, best.target.y - best.r * Math.sin(best.phi), best.r * Math.cos(best.phi));
    scene.camera.lookAt(best.target.x, best.target.y, 0);
    scene.camera.updateMatrixWorld();
    const boxes = labels.map(label => {
      const p = new THREE.Vector3(...label.pos, 0).project(scene.camera);
      const x = (p.x / 2 + 0.5) * width, y = (-p.y / 2 + 0.5) * height;
      return { id: label.id, left: x - label.el.offsetWidth / 2, right: x + label.el.offsetWidth / 2,
        top: y - label.el.offsetHeight / 2, bottom: y + label.el.offsetHeight / 2 };
    });
    assert.equal(selectUncrowdedLabels(boxes, width, height).size, 3, `All three titles must fit ${width}x${height}: ${JSON.stringify(boxes)}`);
    boxes.forEach((box, i) => boxes.slice(i + 1).forEach(other => assert.ok(!boxesOverlap(box, other))));
    for (const meta of scene.treeMeta) {
      const original = before.points.find(p => p.id === meta.id);
      const domain = layout.domains.find(d => d.id === meta.catId);
      const originalDomain = before.clusters.find(d => d.id === meta.catId);
      assert.deepEqual(meta.mesh.position.toArray().slice(0, 2), meta.pos);
      assert.deepEqual(meta.originMarker.position.toArray().slice(0, 2), meta.pos);
      assert.deepEqual(meta.pos.map((v, i) => Math.round(v - domain.label_pos[i])),
        original.pos.map((v, i) => Math.round(v - originalDomain.labelPos[i])));
    }
    scene._state = { ...scene._best, r: scene._best.r / 1.4, target: { x: scene._best.target.x + 100, y: scene._best.target.y } };
    const radiusBefore = scene._state.r;
    scene.renderer = { setSize() {} };
    scene._updateCamera = () => {};
    scene.resize(width, height);
    assert.ok(Math.abs(scene._state.r - radiusBefore) < 0.01, "Same-size resize after panning must not jump the camera");
    assert.ok(Math.abs(scene.getZoomInfo().ratio - 1.4) < 0.0001);
    assert.deepEqual(layout, first, "Exploration resize must keep world positions fixed");
  }
});

test("crowded or rotated views keep stable non-overlapping centered labels and restore them when separated", () => {
  const boxes = Array.from({ length: 50 }, (_, i) => ({ id: String(i), left: (i % 10) * 28 + 8,
    right: (i % 10) * 28 + 148, top: Math.floor(i / 10) * 35 + 8, bottom: Math.floor(i / 10) * 35 + 48 }));
  boxes[3].priority = 1;
  const visible = selectUncrowdedLabels(boxes, 400, 300);
  assert.ok(visible.has("3"));
  assert.deepEqual(visible, selectUncrowdedLabels(boxes, 400, 300));
  const shown = boxes.filter(box => visible.has(box.id));
  shown.forEach((a, i) => shown.slice(i + 1).forEach(b => assert.ok(!boxesOverlap(a, b))));
  const separated = boxes.slice(0, 2).map((box, i) => ({ ...box, left: 10 + i * 180, right: 150 + i * 180 }));
  assert.equal(selectUncrowdedLabels(separated, 400, 300).size, 2);
});

test("large overviews remain organic and compact instead of forming distant rows of headings", () => {
  const index = presentation.createForestLayout(course(Array.from({ length: 23 }, () => 26)));
  const groves = index.clusters.map(c => ({
    id: c.id, center: c.labelPos,
    radius: [Math.max(...c.polygon.map(p => Math.abs(p[0] - c.labelPos[0]))),
      Math.max(...c.polygon.map(p => Math.abs(p[1] - c.labelPos[1])))],
    labelSize: [180, 40],
  }));
  for (const [width, height] of [[1200, 650], [1600, 800]]) {
    const baseline = arrangeOverviewGroves(groves, width, height, 35, false);
    const arranged = arrangeOverviewGroves(groves, width, height);
    assert.ok(arranged.radius <= baseline.radius * 1.15);
    const rows = new Set(groves.map(g => Math.round((g.center[1] + arranged.offsets.get(g.id)[1]) / 80)));
    assert.ok(rows.size >= 16, `Expected scattered groves, found only ${rows.size} rows`);
  }
  const orders = buildForestVisibilityOrder(visualPoints(index));
  const far = selectForestVisibleIds(orders, 0.9);
  assert.ok(far.size >= 100 && far.size < index.points.length / 3);
  for (const id of far) assert.ok(selectForestVisibleIds(orders, 1.2).has(id));
});

test("distant trees remain readable while close or crowded trees keep bounded crowns", () => {
  for (const pixels of [4, 6, 12]) {
    const scale = forestTreeScale(300, pixels, 0.9, 1500);
    const displayedPixels = pixels * scale / 0.72;
    assert.ok(displayedPixels >= 20 && displayedPixels <= 24.1);
    assert.ok(scale <= 4.5);
  }
  assert.equal(forestTreeScale(300, 30, 2.3, 1500), 0.72);
  const crowdedScale = forestTreeScale(300, 4, 0.9, 360);
  assert.ok(crowdedScale * 300 * 0.8 <= 360);
});

test("ground and grove overlays do not compete for depth, while trees can still occlude overlays", () => {
  const scene = Object.create(Scene3D.prototype);
  Object.assign(scene, { mapGroup: new THREE.Group(), _domainObjects: new Map(),
    layout: { domains: [{ id: "grove", color: "#356C40", polygon: [[0, 0], [500, 0], [250, 500]] }] } });
  scene._buildGround();
  scene._buildDomains();
  assert.equal(scene._ground.material.depthWrite, false);
  assert.ok(scene._ground.renderOrder < 0);
  for (const mesh of scene._domainObjects.get("grove")) {
    assert.equal(mesh.material.depthWrite, false);
    assert.equal(mesh.material.depthTest, true);
  }
});

test("each parent leads its children and losing visibility resets only that cluster", () => {
  const since = new Map();
  assert.deepEqual(updateForestTitleHierarchy(["a"], since, 0), { readyIds: new Set(), nextRevealAt: 160 });
  assert.deepEqual(updateForestTitleHierarchy(["a", "b"], since, 160), { readyIds: new Set(["a"]), nextRevealAt: 320 });
  assert.deepEqual(updateForestTitleHierarchy(["b"], since, 320).readyIds, new Set(["b"]));
  assert.equal(since.has("a"), false);
  assert.deepEqual(updateForestTitleHierarchy(["a", "b"], since, 400).readyIds, new Set(["b"]));
  assert.deepEqual(updateForestTitleHierarchy(["a", "b"], since, 560).readyIds, new Set(["a", "b"]));
});

test("ordinary, hovered, selected and path titles cannot precede a visible parent, including idle frames", () => {
  const element = (width = 80, height = 24) => ({ style: { display: "" }, offsetWidth: width, offsetHeight: height,
    classList: { add() {}, remove() {}, toggle() {} } });
  const scene = Object.create(Scene3D.prototype);
  const camera = new THREE.OrthographicCamera(-500, 500, 300, -300, 1, 2000);
  camera.position.set(0, 0, 1000);
  camera.lookAt(0, 0, 0);
  const parents = ["a", "b"].map(id => ({ id, pos: [-200, 0], el: element(120, 36) }));
  const points = ["a", "b"].map((id, i) => ({ id, catId: id, pos: [-200 + i * 400, -120],
    importance: 1, label: element() }));
  const path = { id: "b", catId: "b", pos: [200, -120], index: 0, el: element() };
  Object.assign(scene, { camera, container: { getBoundingClientRect: () => ({ width: 1000, height: 600 }) },
    _labelEls: parents, treeMeta: points, _pathLabelEls: [path], _hoverId: "b",
    getZoomInfo: () => ({ level: "middle" }), renderer: { render() {} },
    _advanceTreeFades() {}, _advanceTreeScales() {}, _syncSequenceVisibility() {} });
  scene._updateLabelPositions(0);
  assert.equal(parents[0].el.style.visibility, "visible");
  assert.equal(parents[1].el.style.visibility, "hidden");
  assert.ok(points.every(p => p.label.style.visibility === "hidden"));
  scene.render(159);
  assert.ok(points.every(p => p.label.style.visibility === "hidden"));
  scene.render(160);
  assert.equal(points[0].label.style.visibility, "visible");
  assert.equal(points[1].label.style.visibility, "hidden", "Hover must not bypass the hidden parent");
  assert.equal(path.el.style.display, "none");

  scene._selectedId = "b";
  scene._updateLabelPositions(200);
  assert.equal(parents[1].el.style.visibility, "visible");
  assert.ok(points.every(p => p.label.style.visibility === "hidden"));
  assert.equal(path.el.style.display, "none");
  scene.render(360);
  assert.equal(points[1].label.style.visibility, "visible");
  assert.equal(path.el.style.visibility, "visible");

  parents[1].pos = [1000, 0];
  scene._updateLabelPositions(400);
  assert.equal(parents[1].el.style.visibility, "hidden");
  assert.equal(points[1].label.style.visibility, "hidden", "Onscreen child must hide with an offscreen parent");
  assert.equal(path.el.style.display, "none");
  scene.render(560);
  parents[1].pos = [200, 0];
  scene._updateLabelPositions(600);
  assert.equal(points[0].label.style.visibility, "visible", "Other clusters keep their existing reveal state");
  assert.equal(points[1].label.style.visibility, "hidden");
  scene.render(760);
  assert.ok(points.every(p => p.label.style.visibility === "visible"));
  assert.equal(path.el.style.display, "");
});

test("published forest pans and pinches on touch without navigating after a gesture", () => {
  class Surface extends EventTarget {
    style = { touchAction: "", cursor: "",
      getPropertyValue() { return this.touchAction; }, getPropertyPriority() { return ""; },
      setProperty(name, value) { this.touchAction = value; }, removeProperty() { this.touchAction = ""; } };
    captured = new Set();
    setPointerCapture(id) { this.captured.add(id); }
    hasPointerCapture(id) { return this.captured.has(id); }
    releasePointerCapture(id) { this.captured.delete(id); }
    closest() { return null; }
  }
  const surface = new Surface();
  const scene = Object.create(Scene3D.prototype);
  let updates = 0, opened = 0;
  Object.assign(scene, { container: surface, _maxRadius: 8000,
    _best: { theta: -Math.PI / 2, phi: 0.9, r: 4000, target: { x: 0, y: 0 } },
    _computeBestView() {}, _clampTarget: (x, y) => ({ x, y }),
    _updateCamera() { updates++; }, setHover() {}, raycast: () => "topic" });
  scene._setupControls();
  scene.onPointClick(() => opened++);
  const pointer = (type, id, x, y) => {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, { pointerId: id, pointerType: "touch", clientX: x, clientY: y,
      button: 0, buttons: type === "pointerup" ? 0 : 1 });
    surface.dispatchEvent(event);
  };
  assert.equal(surface.style.touchAction, "none");
  pointer("pointerdown", 1, 100, 100);
  pointer("pointermove", 1, 130, 100);
  assert.ok(scene._state.target.x < 0);
  assert.equal(scene._state.r, 4000);
  pointer("pointerdown", 2, 230, 100);
  scene._needsVisRefresh = false;
  pointer("pointermove", 2, 330, 100);
  assert.equal(scene._state.r, 2000, "Spreading fingers must bring the camera closer");
  assert.equal(scene._needsVisRefresh, true, "Pinch must refresh progressive trees and title stages");
  pointer("pointerup", 2, 330, 100);
  const target = { ...scene._state.target };
  pointer("pointermove", 1, 140, 100);
  assert.ok(Math.abs(scene._state.target.x - target.x) < 20, "Remaining finger continues without jumping");
  pointer("pointerup", 1, 140, 100);
  assert.equal(opened, 0);
  pointer("pointerdown", 3, 100, 100);
  pointer("pointerup", 3, 100, 100);
  assert.equal(opened, 1, "A fresh tap still opens the point");
  const count = updates;
  scene.dispose();
  pointer("pointerdown", 4, 100, 100);
  pointer("pointermove", 4, 150, 100);
  assert.equal(updates, count, "Unmount removes gesture listeners");
  assert.equal(surface.style.touchAction, "");
});
