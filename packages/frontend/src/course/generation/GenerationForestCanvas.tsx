import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { ForestCluster } from "@/course/forest/types";
import type { GenerationPointState } from "./types";
import { getForestPalette, getFoliageColor } from "@/course/forest/vendor/forestAppearance.js";
import { buildForestTreeTypes } from "@/course/forest/vendor/forestTreeTypes.js";
import { updateForestTitleHierarchy } from "@/course/forest/vendor/forestTitleHierarchy.js";
import { getForestTitleStages } from "@/course/forest/forestTitles";
import "./generationForestCanvas.css";
// The course forest keeps the low-poly tree factory as an isolated JavaScript module.
// @ts-expect-error The vendor module intentionally has no TypeScript declaration file.
import { createTree } from "@/course/forest/vendor/tree_factory.js";

type GenerationForestCanvasProps = {
  points: GenerationPointState[];
  clusters: ForestCluster[];
  totalPoints: number;
  completed: boolean;
};

type VisualPointStatus = "planned" | "generating" | "grown" | "clustered";

type TreeEntry = {
  pointId: string;
  root: THREE.Object3D;
  growthStartedAt: number;
  revealAt: number;
  revealed: boolean;
  targetPosition: THREE.Vector3;
  targetColor: THREE.Color;
  progressElement: HTMLDivElement | null;
  treeHeight: number;
  treeType: string;
  titleElement: HTMLButtonElement;
  titleStages: string[];
  importance: number;
  clusterId: string;
};

type ClusterPad = {
  root: THREE.Group;
  bornAt: number;
  radius: number;
  titleElement: HTMLDivElement;
};

type PreviewLayout = {
  positions: Map<string, THREE.Vector3>;
  clusterCenters: Map<string, THREE.Vector3>;
  clusterRadii: Map<string, number>;
};

const TREE_COLORS: Record<Exclude<VisualPointStatus, "clustered">, string> = {
  planned: "#a0aca0",
  generating: "#a6ab79",
  grown: "#7aa58a",
};

export function GenerationForestCanvas({
  points,
  clusters,
  totalPoints,
  completed,
}: GenerationForestCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<GenerationForestScene | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const scene = new GenerationForestScene(container);
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.sync(points, clusters, totalPoints, completed);
  }, [clusters, completed, points, totalPoints]);

  return (
    <div
      ref={containerRef}
      className="course-generation__canvas"
      aria-label="正在生长的课程知识森林"
    />
  );
}

class GenerationForestScene {
  private readonly container: HTMLDivElement;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.1, 1200);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly world = new THREE.Group();
  private readonly treeEntries = new Map<string, TreeEntry>();
  private readonly clusterPads = new Map<string, ClusterPad>();
  private readonly resizeObserver: ResizeObserver;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private readonly groundMaterial = new THREE.MeshStandardMaterial({
    color: "#f5f6ef",
    roughness: 0.94,
    metalness: 0,
  });
  private animationFrame = 0;
  private disposed = false;
  private completed = false;
  private lastFrame = performance.now();
  private selectedId: string | null = null;
  private hoveredId: string | null = null;
  private readonly parentTitleVisibleSince = new Map<string, number>();
  private readonly controlsCleanup: (() => void)[] = [];
  private view = { theta: Math.PI / 2, phi: 0.86, radius: 76, target: new THREE.Vector3() };
  private overviewRadius = 76;
  private userMovedView = false;

  constructor(container: HTMLDivElement) {
    this.container = container;
    this.scene.background = new THREE.Color("#f5f6ef");
    this.scene.fog = new THREE.Fog("#f5f6ef", 160, 420);
    this.camera.position.set(0, 49, 58);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    const hemisphere = new THREE.HemisphereLight("#fffdf7", "#e1e8db", 1.4);
    this.scene.add(hemisphere);
    const sun = new THREE.DirectionalLight("#fff7e9", 1.65);
    this.scene.add(new THREE.AmbientLight("#ffffff", 0.3));
    sun.position.set(-24, 42, 18);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.radius = 4;
    sun.shadow.normalBias = 0.06;
    sun.shadow.camera.left = -55;
    sun.shadow.camera.right = 55;
    sun.shadow.camera.top = 42;
    sun.shadow.camera.bottom = -42;
    this.scene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(220, 72),
      this.groundMaterial
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.04;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const grid = new THREE.GridHelper(110, 22, "#a8bba0", "#cbd8c4");
    grid.position.y = 0.015;
    const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
    for (const material of gridMaterials) {
      material.transparent = true;
      material.opacity = 0.055;
    }
    this.scene.add(grid);
    this.scene.add(this.world);
    this.setupControls();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.animationFrame = window.requestAnimationFrame(this.render);
  }

  sync(
    points: GenerationPointState[],
    clusters: ForestCluster[],
    totalPoints: number,
    completed: boolean
  ) {
    this.completed = completed;
    const pointIds = new Set(points.map((point) => point.id));
    for (const [pointId, entry] of this.treeEntries) {
      if (pointIds.has(pointId)) continue;
      this.removeTreeEntry(entry);
      this.treeEntries.delete(pointId);
    }

    const now = performance.now();
    const previewLayout = clusters.length > 0
      ? buildClusterPreviewLayout(points, clusters)
      : null;
    const accentByCluster = new Map(clusters.map((cluster, index) => [cluster.id, getForestPalette(index).accent]));
    const newPoints = points
      .filter((point) => !this.treeEntries.has(point.id))
      .sort((left, right) => left.order - right.order);
    const treeTypes = newPoints.length ? buildForestTreeTypes(points.map(point => ({
      id: point.id, catId: pointClusterId(point) || "pending", importance: point.importance ?? 0.5,
      pos: [point.order * 350, 0],
    }))) : new Map<string, string>();
    const revealDelayById = new Map(
      newPoints.map((point, index) => [point.id, this.reducedMotion ? 0 : index * 68])
    );

    for (const point of points) {
      const visualStatus = getVisualStatus(point, clusters.length > 0);
      const treeHeight = getTreeHeight(point);
      let entry = this.treeEntries.get(point.id);
      if (!entry) {
        const position = provisionalPosition(point.order, totalPoints);
        const treeType = this.chooseTreeType(treeTypes.get(point.id));
        const tree = createTree({
          seed: hashString(point.id),
          scale: treeHeight,
          domainColor: TREE_COLORS.planned,
          lod: "medium",
          treeType,
        }) as THREE.Object3D;
        tree.position.copy(position);
        tree.scale.setScalar(this.reducedMotion ? 1 : 0.015);
        tree.visible = this.reducedMotion;
        tree.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return;
          child.castShadow = true;
          child.receiveShadow = true;
        });
        this.world.add(tree);
        tree.userData.pointId = point.id;
        const titleElement = document.createElement("button");
        titleElement.type = "button";
        titleElement.className = "course-generation__tree-title";
        titleElement.hidden = true;
        titleElement.title = point.title;
        titleElement.setAttribute("aria-label", `选择知识点：${point.title}`);
        titleElement.onclick = () => { this.selectedId = this.selectedId === point.id ? null : point.id; };
        this.container.appendChild(titleElement);
        entry = {
          pointId: point.id,
          root: tree,
          growthStartedAt: now,
          revealAt: now + (revealDelayById.get(point.id) ?? 0),
          revealed: this.reducedMotion,
          targetPosition: position.clone(),
          targetColor: new THREE.Color(TREE_COLORS.planned),
          progressElement: null,
          treeHeight,
          treeType,
          titleElement,
          titleStages: getForestTitleStages(point.title),
          importance: point.importance ?? 0.5,
          clusterId: pointClusterId(point),
        };
        this.treeEntries.set(point.id, entry);
      }
      entry.titleStages = getForestTitleStages(point.title);
      entry.titleElement.title = point.title;
      entry.titleElement.setAttribute("aria-label", `选择知识点：${point.title}`);
      entry.clusterId = pointClusterId(point);

      const clustered = previewLayout !== null && pointClusterId(point) !== "";
      if (clustered) {
        const target = previewLayout.positions.get(point.id);
        if (target) entry.targetPosition.copy(target);
      } else {
        entry.targetPosition.copy(provisionalPosition(point.order, totalPoints));
      }

      entry.targetColor.set(
        visualStatus === "clustered"
          ? getFoliageColor(accentByCluster.get(pointClusterId(point)) ?? "#7aa58a")
          : TREE_COLORS[visualStatus]
      );
    }

    const visibleProgressIds = new Set(
      points
        .filter((point) => getVisualStatus(point, false) === "generating")
        .sort((left, right) => left.order - right.order)
        .slice(0, 4)
        .map((point) => point.id)
    );
    for (const point of points) {
      const entry = this.treeEntries.get(point.id);
      if (!entry) continue;
      if (visibleProgressIds.has(point.id)) {
        this.syncProgressIndicator(entry, point);
      } else {
        this.removeProgressIndicator(entry);
      }
    }

    this.syncClusterPads(previewLayout, clusters);
    this.frameForest();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    window.cancelAnimationFrame(this.animationFrame);
    this.resizeObserver.disconnect();
    this.controlsCleanup.forEach(cleanup => cleanup());
    for (const entry of this.treeEntries.values()) this.removeTreeEntry(entry);
    this.treeEntries.clear();
    for (const pad of this.clusterPads.values()) {
      pad.titleElement.remove();
      this.world.remove(pad.root);
      disposeObject(pad.root);
    }
    this.clusterPads.clear();
    this.groundMaterial.dispose();
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private syncProgressIndicator(
    entry: TreeEntry,
    point: GenerationPointState
  ) {
    const progress = getPointProgress(point);
    if (!entry.progressElement) {
      const element = document.createElement("div");
      element.className = "course-generation__point-indicator";
      element.innerHTML = `
        <span class="course-generation__point-indicator-title"></span>
        <span class="course-generation__point-indicator-track"><i></i></span>
        <strong></strong>
      `;
      element.setAttribute("role", "progressbar");
      element.setAttribute("aria-valuemin", "0");
      element.setAttribute("aria-valuemax", "100");
      this.container.appendChild(element);
      entry.progressElement = element;
    }

    const element = entry.progressElement;
    element.setAttribute("aria-label", `${point.title} 生成进度`);
    element.setAttribute("aria-valuenow", String(Math.round(progress)));
    const title = element.querySelector<HTMLElement>(".course-generation__point-indicator-title");
    const fill = element.querySelector<HTMLElement>(".course-generation__point-indicator-track i");
    const value = element.querySelector<HTMLElement>("strong");
    if (title) title.textContent = point.title;
    if (fill) fill.style.width = `${progress}%`;
    if (value) value.textContent = `${Math.round(progress)}%`;
  }

  private removeProgressIndicator(entry: TreeEntry) {
    entry.progressElement?.remove();
    entry.progressElement = null;
  }

  private chooseTreeType(preferred?: string) {
    const types = ["pine", "round", "poplar"];
    const counts = types.map(type => [...this.treeEntries.values()].filter(entry => entry.treeType === type).length);
    const least = Math.min(...counts);
    return types.find((type, index) => type === preferred && counts[index] === least)
      ?? types.find((_, index) => counts[index] === least) ?? "pine";
  }

  private syncClusterPads(
    layout: PreviewLayout | null,
    clusters: ForestCluster[]
  ) {
    const clusterIds = new Set(layout ? clusters.map((cluster) => cluster.id) : []);
    for (const [clusterId, pad] of this.clusterPads) {
      if (clusterIds.has(clusterId)) continue;
      this.world.remove(pad.root);
      pad.titleElement.remove();
      disposeObject(pad.root);
      this.clusterPads.delete(clusterId);
    }
    if (!layout) return;

    for (const [clusterIndex, cluster] of clusters.entries()) {
      const palette = getForestPalette(clusterIndex);
      const center = layout.clusterCenters.get(cluster.id);
      const radius = layout.clusterRadii.get(cluster.id);
      if (!center || !radius) continue;

      const existing = this.clusterPads.get(cluster.id);
      if (existing) {
        existing.root.position.set(center.x, 0.02, center.z);
        existing.root.children.forEach(child => child.scale.setScalar(radius / existing.radius));
        existing.titleElement.textContent = cluster.title;
        continue;
      }

      const root = new THREE.Group();
      root.position.set(center.x, 0.02, center.z);
      root.scale.setScalar(this.reducedMotion ? 1 : 0.08);

      const fillMaterial = new THREE.MeshBasicMaterial({
        color: palette.accent,
        transparent: true,
        opacity: this.reducedMotion ? 0.075 : 0,
        depthWrite: false,
      });
      const fill = new THREE.Mesh(new THREE.CircleGeometry(radius, 40), fillMaterial);
      fill.rotation.x = -Math.PI / 2;
      root.add(fill);

      const ringMaterial = new THREE.MeshBasicMaterial({
        color: palette.accent,
        transparent: true,
        opacity: this.reducedMotion ? 0.08 : 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius, radius + 0.055, 64),
        ringMaterial
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.025;
      root.add(ring);
      this.world.add(root);
      const titleElement = document.createElement("div");
      titleElement.className = "course-generation__cluster-title";
      titleElement.hidden = true;
      titleElement.textContent = cluster.title;
      titleElement.style.color = palette.dark;
      titleElement.style.setProperty("--generation-cluster-soft", palette.soft);
      this.container.appendChild(titleElement);
      this.clusterPads.set(cluster.id, {
        root,
        bornAt: performance.now(),
        radius,
        titleElement,
      });
    }
  }

  private resize() {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.frameForest();
  }

  private frameForest() {
    const positions = [...this.treeEntries.values()].map(entry => entry.targetPosition);
    if (!positions.length) return;
    const bounds = new THREE.Box3().setFromPoints(positions);
    const size = bounds.getSize(new THREE.Vector3());
    const halfFov = this.camera.fov * Math.PI / 360;
    this.overviewRadius = Math.max(56, (size.x + 16) / (2 * Math.tan(halfFov) * this.camera.aspect),
      (size.z * 0.76 + 18) / (2 * Math.tan(halfFov))) * 1.15;
    if (this.scene.fog instanceof THREE.Fog) {
      // Keep the whole overview clear, including the farthest chapter and tree crowns.
      this.scene.fog.near = Math.max(160, this.overviewRadius + size.length() / 2 + 12);
      this.scene.fog.far = Math.max(420, this.scene.fog.near + this.overviewRadius * 2.2);
    }
    if (!this.userMovedView) {
      this.view.radius = this.overviewRadius;
      this.view.target.copy(bounds.getCenter(new THREE.Vector3()));
    }
    this.updateCamera();
  }

  private updateCamera() {
    const { radius, phi, theta, target } = this.view;
    this.camera.position.set(target.x + radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi), target.z + radius * Math.sin(phi) * Math.sin(theta));
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
  }

  private setupControls() {
    const canvas = this.renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", "知识森林；拖动平移，右键拖动旋转，滚轮缩放，方向键移动，Home复位");
    let drag: { id: number; x: number; y: number; theta: number; phi: number; target: THREE.Vector3; rotate: boolean; moved: boolean } | null = null;
    const down = (event: PointerEvent) => {
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, theta: this.view.theta,
        phi: this.view.phi, target: this.view.target.clone(), rotate: event.button === 2 || event.ctrlKey || event.metaKey, moved: false };
      canvas.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) { this.hoveredId = this.pickPoint(event.clientX, event.clientY); return; }
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) < 4 && !drag.moved) return;
      drag.moved = true; this.userMovedView = true;
      if (drag.rotate) {
        this.view.theta = drag.theta - dx * 0.005;
        this.view.phi = THREE.MathUtils.clamp(drag.phi - dy * 0.004, 0.38, 1.25);
      } else {
        const scale = this.view.radius / Math.max(250, this.container.clientHeight);
        this.view.target.x = drag.target.x - (dx * Math.sin(drag.theta) + dy * Math.cos(drag.theta)) * scale;
        this.view.target.z = drag.target.z + (dx * Math.cos(drag.theta) - dy * Math.sin(drag.theta)) * scale;
      }
      this.updateCamera();
    };
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      if (!drag.moved && !drag.rotate) this.selectedId = this.pickPoint(event.clientX, event.clientY);
      drag = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    const leave = () => { this.hoveredId = null; };
    const context = (event: Event) => event.preventDefault();
    const wheel = (event: WheelEvent) => {
      event.preventDefault(); this.userMovedView = true;
      this.view.radius = THREE.MathUtils.clamp(this.view.radius * Math.exp(event.deltaY * 0.001), 18, this.overviewRadius * 2.4);
      this.updateCamera();
    };
    const key = (event: KeyboardEvent) => {
      if (!["Home", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "+", "=", "-"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Home") { this.userMovedView = false; this.view.theta = Math.PI / 2; this.view.phi = 0.86; this.frameForest(); return; }
      this.userMovedView = true;
      const step = this.view.radius * 0.04;
      if (event.key === "ArrowLeft") this.view.target.x -= step;
      if (event.key === "ArrowRight") this.view.target.x += step;
      if (event.key === "ArrowUp") this.view.target.z -= step;
      if (event.key === "ArrowDown") this.view.target.z += step;
      if (["+", "=", "-"].includes(event.key)) this.view.radius = THREE.MathUtils.clamp(this.view.radius * (event.key === "-" ? 1.15 : 1 / 1.15), 18, this.overviewRadius * 2.4);
      this.updateCamera();
    };
    canvas.addEventListener("pointerdown", down); canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("pointerleave", leave); canvas.addEventListener("contextmenu", context);
    canvas.addEventListener("wheel", wheel, { passive: false }); canvas.addEventListener("keydown", key);
    this.controlsCleanup.push(() => {
      canvas.removeEventListener("pointerdown", down); canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up); canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("pointerleave", leave); canvas.removeEventListener("contextmenu", context);
      canvas.removeEventListener("wheel", wheel); canvas.removeEventListener("keydown", key);
    });
  }

  private pickPoint(clientX: number, clientY: number) {
    const rect = this.container.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, 1 - (clientY - rect.top) / rect.height * 2), this.camera);
    this.world.updateMatrixWorld();
    const hits = ray.intersectObjects([...this.treeEntries.values()].filter(entry => entry.revealed && entry.root.visible).map(entry => entry.root), true);
    let object = hits[0]?.object;
    while (object) { if (typeof object.userData.pointId === "string") return object.userData.pointId as string; object = object.parent ?? undefined; }
    return null;
  }

  private render = (now: number) => {
    if (this.disposed) return;
    const deltaSeconds = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const positionBlend = this.reducedMotion ? 1 : 1 - Math.exp(-deltaSeconds * 2.25);
    const colorBlend = this.reducedMotion ? 1 : 1 - Math.exp(-deltaSeconds * 3.6);

    for (const entry of this.treeEntries.values()) {
      if (!entry.revealed && now >= entry.revealAt) {
        entry.revealed = true;
        entry.root.visible = true;
        entry.growthStartedAt = now;
      }
      if (!entry.revealed) {
        if (entry.progressElement) entry.progressElement.hidden = true;
        entry.titleElement.hidden = true;
        continue;
      }

      entry.root.position.lerp(entry.targetPosition, positionBlend);
      if (!this.reducedMotion) {
        const progress = Math.min(1, (now - entry.growthStartedAt) / 820);
        if (progress < 1) {
          entry.root.scale.setScalar(Math.max(0.015, easeOutBack(progress)));
        } else if (entry.root.scale.x !== 1) {
          // easeOutBack briefly overshoots 1. Keep animating until the end so
          // every tree settles at its intended scale instead of freezing large.
          entry.root.scale.setScalar(1);
        }
      }
      tintFoliage(entry.root, entry.targetColor, colorBlend);
      this.positionProgressIndicator(entry);
    }

    for (const pad of this.clusterPads.values()) {
      if (this.reducedMotion) continue;
      const progress = Math.min(1, (now - pad.bornAt) / 1_100);
      pad.root.scale.setScalar(easeOutCubic(progress));
      pad.root.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const material = child.material;
        if (material instanceof THREE.MeshBasicMaterial) {
          material.opacity = child.geometry.type === "RingGeometry"
            ? progress * 0.08
            : progress * 0.075;
        }
      });
    }

    this.positionLabels();
    const targetGround = new THREE.Color(this.completed ? "#f3f5ec" : "#f5f6ef");
    this.groundMaterial.color.lerp(targetGround, Math.min(1, deltaSeconds * 1.4));
    this.renderer.render(this.scene, this.camera);
    this.animationFrame = window.requestAnimationFrame(this.render);
  };

  private positionProgressIndicator(entry: TreeEntry) {
    const element = entry.progressElement;
    if (!element) return;
    const position = entry.root.position.clone();
    position.y += entry.treeHeight * Math.max(0.7, entry.root.scale.y) + 1.15;
    position.project(this.camera);
    const onScreen = position.z > -1 && position.z < 1 && Math.abs(position.x) < 1.05 && Math.abs(position.y) < 1.05;
    element.hidden = !onScreen;
    if (!onScreen) return;
    const x = (position.x * 0.5 + 0.5) * this.container.clientWidth;
    const y = (-position.y * 0.5 + 0.5) * this.container.clientHeight;
    element.style.transform =
      `translate3d(${x}px, ${y}px, 0) translate(-50%, -100%)`;
  }

  private positionLabels() {
    const width = this.container.clientWidth, height = this.container.clientHeight;
    const occupied: { left: number; top: number; right: number; bottom: number }[] = [];
    const project = (position: THREE.Vector3) => {
      const p = position.clone().project(this.camera);
      return { x: (p.x * 0.5 + 0.5) * width, y: (-p.y * 0.5 + 0.5) * height,
        visible: p.z > -1 && p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05 };
    };
    for (const entry of this.treeEntries.values()) {
      if (!entry.progressElement || entry.progressElement.hidden) continue;
      const rect = entry.progressElement.getBoundingClientRect(), container = this.container.getBoundingClientRect();
      occupied.push({ left: rect.left - container.left, top: rect.top - container.top, right: rect.right - container.left, bottom: rect.bottom - container.top });
    }
    const selectedClusterId = this.selectedId ? this.treeEntries.get(this.selectedId)?.clusterId : undefined;
    const orderedPads = [...this.clusterPads.entries()].sort(([left], [right]) =>
      Number(right === selectedClusterId) - Number(left === selectedClusterId));
    const visibleClusterTitleIds = new Set<string>();
    for (const [clusterId, pad] of orderedPads) {
      const p = project(pad.root.position);
      pad.titleElement.hidden = !p.visible;
      if (!p.visible) continue;
      const w = pad.titleElement.offsetWidth, h = pad.titleElement.offsetHeight;
      const left = p.x - w / 2;
      const top = p.y - h / 2;
      if (left < 0 || top < 0 || left + w > width || top + h > height) {
        pad.titleElement.hidden = true;
        continue;
      }
      const box = { left: left - 5, top: top - 5, right: left + w + 5, bottom: top + h + 5 };
      if (occupied.some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) {
        pad.titleElement.hidden = true;
        continue;
      }
      pad.titleElement.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      occupied.push(box);
      visibleClusterTitleIds.add(clusterId);
    }
    const { readyIds } = updateForestTitleHierarchy(visibleClusterTitleIds, this.parentTitleVisibleSince, performance.now());
    const ratio = this.overviewRadius / this.view.radius;
    const stage = ratio < 1.28 ? 0 : ratio < 1.45 ? 1 : ratio < 1.85 ? 2 : 3;
    const ranks = new Map<string, number>();
    const entries = [...this.treeEntries.values()].sort((a, b) => {
      const priority = (entry: TreeEntry) => entry.pointId === this.selectedId || entry.pointId === this.hoveredId ? 1 : 0;
      return priority(b) - priority(a) || b.importance - a.importance;
    });
    for (const entry of entries) {
      const priority = entry.pointId === this.selectedId || entry.pointId === this.hoveredId;
      const rank = ranks.get(entry.clusterId) ?? 0;
      ranks.set(entry.clusterId, rank + 1);
      const maxLabels = stage === 0 ? 2 : stage === 1 ? 4 : Infinity;
      const show = ratio >= 1.12 && readyIds.has(entry.clusterId) && entry.revealed
        && !entry.progressElement && (priority || rank < maxLabels);
      entry.titleElement.hidden = !show;
      if (!show) continue;
      const position = entry.root.position.clone();
      position.y += entry.treeHeight * Math.max(0.7, entry.root.scale.y) + 0.5;
      const p = project(position);
      if (!p.visible) { entry.titleElement.hidden = true; continue; }
      const title = entry.titleStages[priority ? 3 : stage] ?? entry.titleStages[3] ?? "";
      if (entry.titleElement.textContent !== title) entry.titleElement.textContent = title;
      entry.titleElement.setAttribute("aria-pressed", String(entry.pointId === this.selectedId));
      entry.titleElement.classList.toggle("is-priority", priority);
      const w = entry.titleElement.offsetWidth, h = entry.titleElement.offsetHeight;
      const candidates = [
        { left: p.x - w / 2, top: p.y - h - 7 }, { left: p.x + 12, top: p.y - h / 2 },
        { left: p.x - w - 12, top: p.y - h / 2 }, { left: p.x - w / 2, top: p.y + 10 },
      ];
      const chosen = candidates.find(box => box.left >= 5 && box.top >= 5 && box.left + w <= width - 5 && box.top + h <= height - 5
        && !occupied.some(other => box.left < other.right && box.left + w > other.left && box.top < other.bottom && box.top + h > other.top));
      if (!chosen && !priority) { entry.titleElement.hidden = true; continue; }
      const left = Math.max(5, Math.min(width - w - 5, (chosen ?? candidates[0]!).left));
      const top = Math.max(5, Math.min(height - h - 5, (chosen ?? candidates[0]!).top));
      entry.titleElement.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      occupied.push({ left: left - 3, top: top - 3, right: left + w + 3, bottom: top + h + 3 });
    }
  }

  private removeTreeEntry(entry: TreeEntry) {
    this.removeProgressIndicator(entry);
    entry.titleElement.remove();
    this.world.remove(entry.root);
    disposeObject(entry.root);
  }
}

function getVisualStatus(
  point: GenerationPointState,
  clustersReady: boolean
): VisualPointStatus {
  if (clustersReady && pointClusterId(point)) return "clustered";
  const status = String(point.status);
  if (status === "generating") return "generating";
  if (status === "grown") return "grown";
  if (status === "clustered") return "clustered";
  return "planned";
}

function getPointProgress(point: GenerationPointState) {
  const candidate = (point as GenerationPointState & { progress?: number }).progress;
  return Number.isFinite(candidate)
    ? Math.max(0, Math.min(100, candidate ?? 0))
    : 0;
}

function pointClusterId(point: GenerationPointState) {
  return typeof point.clusterId === "string" ? point.clusterId : "";
}

function getTreeHeight(point: GenerationPointState) {
  return 3 + (point.scale ?? 1) * 1.15 + (point.importance ?? 0.5) * 0.7;
}

function provisionalPosition(order: number, _total: number) {
  // New nodes append to a fixed sunflower lattice; changing the expected total
  // never moves already planned nodes before the chapter layout is available.
  const angle = order * Math.PI * (3 - Math.sqrt(5));
  const radius = 3 + Math.sqrt(Math.max(0, order) + 0.6) * 3.8;
  return new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius * 0.86);
}

/** Generation snapshots have chapter/order data, but no prerequisite edges yet. */
function buildClusterPreviewLayout(
  points: GenerationPointState[],
  clusters: ForestCluster[]
): PreviewLayout {
  const positions = new Map<string, THREE.Vector3>();
  const clusterCenters = new Map<string, THREE.Vector3>();
  const clusterRadii = new Map<string, number>();
  const localPositions = new Map<string, THREE.Vector3>();
  const membersByCluster = new Map<string, GenerationPointState[]>();
  for (const cluster of clusters) {
    const members = points.filter(point => pointClusterId(point) === cluster.id).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    membersByCluster.set(cluster.id, members);
    let maximumRadius = 5;
    for (const [memberIndex, point] of members.entries()) {
      let offset = memberIndex, radius = 5;
      let capacity = Math.floor(2 * Math.PI * radius / 4.2);
      let ring = 0;
      while (offset >= capacity) {
        offset -= capacity; radius += 4.2; ring++;
        capacity = Math.floor(2 * Math.PI * radius / 4.2);
      }
      const angle = offset / capacity * Math.PI * 2 + ring * 0.43;
      localPositions.set(point.id, new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius));
      maximumRadius = Math.max(maximumRadius, radius);
    }
    clusterRadii.set(cluster.id, maximumRadius + 2.6);
  }
  const columns = Math.max(1, Math.ceil(Math.sqrt(clusters.length * 1.4)));
  const rows = Math.max(1, Math.ceil(clusters.length / columns));
  let largestRadius = 7.6;
  for (const radius of clusterRadii.values()) largestRadius = Math.max(largestRadius, radius);
  const gap = largestRadius * 2 + 6;
  clusters.forEach((cluster, index) => {
    const row = Math.floor(index / columns);
    const rowCount = Math.min(columns, clusters.length - row * columns);
    const column = row % 2 ? rowCount - 1 - index % columns : index % columns;
    const center = new THREE.Vector3((column - (rowCount - 1) / 2) * gap, 0, (row - (rows - 1) / 2) * gap);
    clusterCenters.set(cluster.id, center);
    for (const point of membersByCluster.get(cluster.id) ?? []) positions.set(point.id, localPositions.get(point.id)!.clone().add(center));
  });
  for (const point of points) if (!positions.has(point.id)) positions.set(point.id, provisionalPosition(point.order, points.length));
  return { positions, clusterCenters, clusterRadii };
}

function tintFoliage(
  root: THREE.Object3D,
  targetColor: THREE.Color,
  blend: number
) {
  const foliage = new Set<THREE.MeshStandardMaterial>();
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || child.userData.treePart !== "foliage") return;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) if (material instanceof THREE.MeshStandardMaterial) foliage.add(material);
  });
  if (!root.userData.foliageTonesReady && foliage.size) {
    const tones = [...foliage].map(material => ({ material, lightness: material.color.getHSL({ h: 0, s: 0, l: 0 }).l }));
    const mean = tones.reduce((sum, item) => sum + item.lightness, 0) / tones.length;
    for (const item of tones) item.material.userData.forestLightnessOffset = item.lightness - mean;
    root.userData.foliageTonesReady = true;
  }
  for (const material of foliage) {
    const shadedTarget = targetColor.clone().offsetHSL(0, 0, Number(material.userData.forestLightnessOffset) || 0);
    material.color.lerp(shadedTarget, blend);
    material.emissive.lerp(shadedTarget, blend * 0.025);
    material.emissiveIntensity = 0.05;
  }
}

function disposeObject(root: THREE.Object3D) {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) material.dispose();
  });
}

function hashString(value: string) {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return Math.abs(hash) || 1;
}

function easeOutBack(progress: number) {
  const c1 = 1.35;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(progress - 1, 3) + c1 * Math.pow(progress - 1, 2);
}

function easeOutCubic(progress: number) {
  return 1 - Math.pow(1 - progress, 3);
}
