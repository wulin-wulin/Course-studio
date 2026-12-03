/**
 * 知识森林 3D 场景：稳定布局、逐级展开树木与标题。
 */

import * as THREE from "three";
import { createTree } from "./tree_factory.js";
import { getFoliageColor } from "./forestAppearance.js";
import { buildForestVisibilityOrder, selectForestVisibleIds } from "./forestVisibility.js";
import { buildForestTreeTypes } from "./forestTreeTypes.js";
import { arrangeOverviewGroves, selectUncrowdedLabels } from "./forestOverview.js";
import { forestTreeScale } from "./forestTreeScale.js";
import { updateForestTitleHierarchy } from "./forestTitleHierarchy.js";

const CANVAS_W = 4000, CANVAS_H = 3000;
// 日间色调（我的世界式明亮白天）
const HORIZON_COLOR = 0xf5f6ef;  // 与首页一致的淡白底色（同时作 clearColor 兜底）
const ZENITH_COLOR = 0xfffdf7;   // 顶部微暖白
const GROUND_COLOR = 0xf5f6ef;   // 地面改为协调淡白色
const GROUND_RADIUS = 18000;     // 圆盘地面半径（跟随相机，永远延伸到地平线、形成干净圆形天际线）
const PHI_MAX = 1.50;            // 俯仰角上限：接近 π/2，配合抬头视线可仰望天空

export class Scene3D {
    constructor(container, layout, data) {
        this.container = container;
        this.layout = layout;
        this.data = data;
        this._baseLayout = structuredClone(layout);
        this._domainObjects = new Map();

        this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.setSize(container.clientWidth, container.clientHeight);
        this.renderer.setClearColor(HORIZON_COLOR);
        this.renderer.shadowMap.enabled = true;          // 阳光投影，给场景体积感
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.domElement.style.cssText = "position:absolute;top:0;left:0;";
        container.appendChild(this.renderer.domElement);

        this.scene = new THREE.Scene();
        // 不用雾：靠「跟随相机的大圆盘地面 + 天空球」自然形成干净的开放世界圆形天际线
        this.camera = new THREE.PerspectiveCamera(35, container.clientWidth / container.clientHeight, 10, 22000);
        // 世界是 Z 朝上（地面 z=0，相机高度 cz=r·cos(phi)）；相机 up 必须用 +Z，
        // 否则绕竖直轴自由旋转方位角(theta)时会退化/翻滚，水平朝向转不顺/看似没变。
        this.camera.up.set(0, 0, 1);
        this.camera.position.set(CANVAS_W / 2, CANVAS_H / 2 + 1500, 2000);
        this.camera.lookAt(CANVAS_W / 2, CANVAS_H / 2, 0);

        // 白天日光：半球光给户外天/地自然补光 + 投影暖白阳光 + 少量环境光
        // （半球/环境压低一点，让阳光阴影读得出来、场景有立体感而不发平）
        this.scene.add(new THREE.HemisphereLight(0xfffdf7, 0xe1e8db, 1.1));
        this.scene.add(new THREE.AmbientLight(0xffffff, 0.48));
        const sun = new THREE.DirectionalLight(0xfff7e9, 0.95);
        sun.position.set(CANVAS_W / 2 + 1900, CANVAS_H / 2 - 2700, 4400);
        sun.target.position.set(CANVAS_W / 2, CANVAS_H / 2, 0);
        this.scene.add(sun.target);
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        sun.shadow.bias = -0.0006;
        sun.shadow.radius = 5;
        sun.shadow.normalBias = 0.8;
        const sc = sun.shadow.camera;
        sc.near = 200; sc.far = 9000; sc.left = -2700; sc.right = 2700; sc.top = 2700; sc.bottom = -2700;
        this.scene.add(sun);

        // 天空 + 云（在地图之前建，渲染顺序最底）
        this._buildSky();
        this._buildClouds();

        // 地图
        this.mapGroup = new THREE.Group(); this.scene.add(this.mapGroup);
        this._buildGround();
        this._buildDomains();

        // Category 索引
        this._catPolygons = [];
        for (const c of this.data.index.categories) {
            const lc = this.layout.categories.find(l => l.id === c.id);
            if (lc && lc.polygon) this._catPolygons.push({ id: c.id, poly: lc.polygon });
        }

        // 域标签（DOM overlay，必须在 _buildTrees 之前创建）
        this._labelLayer = document.createElement("div");
        this._labelLayer.style.cssText = "position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:1;";
        container.appendChild(this._labelLayer);
        this._labelEls = [];
        this._buildLabels();

        // 3D 树
        this.highGroup = new THREE.Group(); this.scene.add(this.highGroup);
        // 教材点与模型扩展点共用原有树形，仅以克制的树根光环区分来源。
        // 单环表示教材原有，暖色双环表示模型扩展；旧课程不带 origin 时不绘制。
        this.originMarkerGroup = new THREE.Group(); this.scene.add(this.originMarkerGroup);
        this.treeMeta = []; this._buildTrees();
        this._visibilityOrder = buildForestVisibilityOrder(this.treeMeta);
        this._visibleTargetIds = new Set();
        this._visibilityInitialized = false;

        // Level sprites 层
        this._levelGroup = new THREE.Group(); this.scene.add(this._levelGroup);
        this._currentLevel = -1;

        // 高亮
        this.highlightGroup = new THREE.Group(); this.scene.add(this.highlightGroup);
        this.highlightGroup.visible = false;

        // 学习路径：独立图层，便于生成/清空虚线和编号标记，不干扰树与簇边界。
        this.learningPathGroup = new THREE.Group(); this.scene.add(this.learningPathGroup);
        this._learningPathIds = [];
        this._learningPathIdSet = new Set();
        this._sequencePointIds = new Set();
        this._pathLabelEls = [];

        // 课程顺序关系与临时“学习路径”是两套数据。顺序层只负责展示后端
        // 保存的簇间/点间有向边，因此切换它不会改变标签或相机状态。
        this.sequenceGroup = new THREE.Group(); this.scene.add(this.sequenceGroup);

        this._needsVisRefresh = true;
        this._hoverId = null;
        this._selectedId = null;
        this._batchLabelIds = new Set();
        this._showAllTreeLabels = false;
        this._forceFullLabelsForRefresh = false;
        this._onCameraChange = null;
        this._setupControls();
    }

    /* ============ 天空 / 云 ============ */
    _buildSky() {
        // 跟随相机的大天空球，按世界 Z 方向做天顶→地平线渐变
        const geo = new THREE.SphereGeometry(15000, 32, 16);
        const mat = new THREE.ShaderMaterial({
            side: THREE.BackSide, depthWrite: false, fog: false,
            uniforms: {
                topColor: { value: new THREE.Color(ZENITH_COLOR) },
                bottomColor: { value: new THREE.Color(HORIZON_COLOR) },
            },
            vertexShader: `
                varying vec3 vDir;
                void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
            `,
            fragmentShader: `
                uniform vec3 topColor; uniform vec3 bottomColor; varying vec3 vDir;
                void main() {
                    float h = clamp(vDir.z * 0.5 + 0.5, 0.0, 1.0);  // 世界 Z 仰角 0..1
                    float t = pow(h, 0.55);                          // 蓝色偏上、地平线更浅
                    gl_FragColor = vec4(mix(bottomColor, topColor, t), 1.0);
                }
            `,
        });
        this._sky = new THREE.Mesh(geo, mat);
        this._sky.renderOrder = -1;
        this.scene.add(this._sky);
    }

    _makeCloudTexture() {
        const c = document.createElement("canvas"); c.width = c.height = 128;
        const ctx = c.getContext("2d");
        // 由几团柔和白斑叠成蓬松云
        for (const [bx, by, br] of [[54, 70, 34], [78, 64, 30], [64, 78, 38], [40, 64, 24], [90, 76, 22]]) {
            const g = ctx.createRadialGradient(bx, by, 2, bx, by, br);
            g.addColorStop(0, "rgba(255,255,255,0.95)");
            g.addColorStop(0.6, "rgba(255,255,255,0.55)");
            g.addColorStop(1, "rgba(255,255,255,0)");
            ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
        }
        const t = new THREE.CanvasTexture(c);
        t.needsUpdate = true;
        return t;
    }

    _buildClouds() {
        const tex = this._makeCloudTexture();
        this._clouds = [];
        const N = 20;
        for (let i = 0; i < N; i++) {
            // 云挂在「跟随相机的地平线环」上：固定方位角 + 低仰角 + 远距离，
            // 这样相机始终看向地面注视点时，云稳定地出现在地平线上方的天空带里（任意朝向都有）。
            const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false, opacity: 0.95 }));
            const sc = 2200 + ((i * 433) % 2600);
            s.scale.set(sc, sc * 0.5, 1);
            s.userData.az = (i * 2.39996) % (Math.PI * 2);           // 方位角（黄金角铺开）
            s.userData.el = 0.04 + ((i * 311) % 1000) / 1000 * 0.42; // 仰角 ~2°..26°（贴地平线到中高空，抬头时也有云）
            s.userData.dist = 9000 + ((i * 547) % 3500);             // 远距离（< 天空球 15000）
            this.scene.add(s);
            this._clouds.push(s);
        }
    }

    /* ============ 地图 ============ */
    _buildGround() {
        // 用「圆盘」而非方形平面：没有直边 / 直角，远端从任意方向都均匀雾化融入地平线，
        // 形成连续的开放世界式圆形天际线（不再是会露出方块边的方形地面）。
        const g = new THREE.Mesh(
            new THREE.CircleGeometry(GROUND_RADIUS, 96),
            new THREE.MeshLambertMaterial({
                color: GROUND_COLOR,
                emissive: 0xf5f6ef,
                emissiveIntensity: 0.38,
                side: THREE.DoubleSide,
                depthWrite: false,
            })
        );
        g.position.set(CANVAS_W / 2, CANVAS_H / 2, -0.5);
        g.receiveShadow = true;    // 承接树的投影
        g.renderOrder = -0.5;
        this._ground = g;          // render() 里跟随相机 xy，使地面始终延伸到地平线
        this.mapGroup.add(g);
    }

    // 凸包顶点 → 闭合 Catmull-Rom 平滑曲线（重采样为多点），让簇边界圆润不生硬
    _smoothPolygon(pts, samples = 72) {
        const v = pts.map(p => new THREE.Vector3(p[0], p[1], 0));
        const curve = new THREE.CatmullRomCurve3(v, true, "catmullrom", 0.5);
        return curve.getPoints(samples); // Vector3[]（首尾相接、闭合平滑）
    }

    _buildDomains() {
        for (const dom of this.layout.domains) {
            const pts = dom.polygon;
            if (pts.length < 3) continue;
            const smooth = this._smoothPolygon(pts);
            // 填充与描边用同一条平滑轮廓，边界吻合、无尖角
            const shape = new THREE.Shape();
            shape.moveTo(smooth[0].x, smooth[0].y);
            for (let i = 1; i < smooth.length; i++) shape.lineTo(smooth[i].x, smooth[i].y);
            shape.closePath();
            const geo = new THREE.ShapeGeometry(shape);
            const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: dom.color, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, fog: false }));
            fill.position.z = 0; this.mapGroup.add(fill);
            const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(smooth), new THREE.LineBasicMaterial({ color: dom.color, transparent: true, opacity: 0.24, depthWrite: false, fog: false }));
            edge.position.z = 0.02; this.mapGroup.add(edge);
            this._domainObjects.set(dom.id, [fill, edge]);
        }
    }

    _buildLabels() {
        for (const dom of this.layout.domains) {
            const d = this.data.domById[dom.id];
            if (!d) continue;
            // 簇色来自数据，任意取值都可能与深色底牌撞色：文字统一用浅色，
            // 簇色只画成色点。样式（含与 --font-sans 一致的字体）见 courseForest.css。
            const el = document.createElement("div");
            el.className = "forest-domain-label";
            el.style.visibility = "hidden";
            const swatch = document.createElement("i");
            swatch.style.backgroundColor = dom.color;
            el.append(swatch, d.name_zh);
            this._labelLayer.appendChild(el);
            this._labelEls.push({ id: dom.id, el, poly: dom.polygon, pos: dom.label_pos });
        }
    }

    _updateLabelPositions(now = performance.now()) {
        this.camera.updateMatrixWorld();
        const rect = this.container.getBoundingClientRect();
        const v3 = new THREE.Vector3();
        const domainBoxes = [];
        const domainPlacements = [];
        // 一级标题始终锚在簇的世界中心，不因缩放、碰撞避让而漂到边缘。
        // 一级标题优先占位；极窄或自由旋转的视角再做稳定筛选，避免文字重叠。
        // 先统一读尺寸、算位置，最后再写样式，避免读写交替反复触发布局。
        for (const lbl of this._labelEls) {
            let sx = 0, sy = 0;
            if (Array.isArray(lbl.pos) && lbl.pos.length >= 2) {
                v3.set(lbl.pos[0], lbl.pos[1], 0);
                v3.project(this.camera);
                sx = (v3.x * 0.5 + 0.5) * rect.width;
                sy = (-v3.y * 0.5 + 0.5) * rect.height;
            } else {
                const n = lbl.poly.length;
                for (const pt of lbl.poly) {
                    v3.set(pt[0], pt[1], 0);
                    v3.project(this.camera);
                    sx += (v3.x * 0.5 + 0.5) * rect.width;
                    sy += (-v3.y * 0.5 + 0.5) * rect.height;
                }
                sx /= n; sy /= n;
            }
            const off = !Number.isFinite(sx) || !Number.isFinite(sy)
                || v3.z < -1 || v3.z > 1
                || sx < -200 || sx > rect.width + 200 || sy < -200 || sy > rect.height + 200;
            const w = lbl.el.offsetWidth, h = lbl.el.offsetHeight;
            const selected = this.treeMeta.find(m => m.id === this._selectedId);
            domainPlacements.push({ id: lbl.id, el: lbl.el, x: sx, y: sy, hidden: off,
                left: sx - w / 2, top: sy - h / 2, right: sx + w / 2, bottom: sy + h / 2,
                priority: selected?.catId === lbl.id ? 1 : 0 });
        }
        const shown = selectUncrowdedLabels(domainPlacements, rect.width, rect.height);
        for (const p of domainPlacements) {
            p.el.style.left = p.x + "px";
            p.el.style.top = p.y + "px";
            p.el.style.visibility = shown.has(p.id) ? "visible" : "hidden";
            if (shown.has(p.id)) domainBoxes.push({ left: p.left - 8, top: p.top - 8, right: p.right + 8, bottom: p.bottom + 8 });
        }
        // Each chapter must be visible first. A newly revealed chapter gets a
        // brief lead before its children, even when zooming directly to detail.
        this._primaryTitleVisibleSince ??= new Map();
        const hierarchy = updateForestTitleHierarchy(shown, this._primaryTitleVisibleSince, now);
        this._readyTitleClusterIds = hierarchy.readyIds;
        this._nextTitleRevealAt = hierarchy.nextRevealAt;
        // 树标签：避开知识簇标题和已经摆好的树标签；悬停标签优先尝试多个方位
        const occupied = [...domainBoxes];
        const labelOrder = [...this.treeMeta].sort((a, b) => {
            const priority = m => m.id === this._hoverId ? 3 : m.id === this._selectedId ? 2 : 0;
            return priority(b) - priority(a) || b.importance - a.importance;
        });
        for (const m of labelOrder) {
            if (!m.label || m.label.style.display === "none") continue;
            if (!this._readyTitleClusterIds.has(m.catId)) {
                m.label.style.visibility = "hidden";
                continue;
            }
            v3.set(m.pos[0], m.pos[1], 0);
            v3.project(this.camera);
            const sx = (v3.x * 0.5 + 0.5) * rect.width;
            const sy = (-v3.y * 0.5 + 0.5) * rect.height;
            if (v3.z < -1 || v3.z > 1 || sx < -40 || sx > rect.width + 40 || sy < -40 || sy > rect.height + 40) {
                m.label.style.visibility = "hidden";
                continue;
            }
            this._placeTreeLabel(m, sx, sy, rect, occupied);
        }
        this._updatePathLabelPositions(rect);
    }

    _boxesOverlap(a, b) {
        return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    }

    _overlapArea(a, b) {
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return w > 0 && h > 0 ? w * h : 0;
    }

    _candidateLabelBox(el, sx, sy, placement) {
        const w = el.offsetWidth || 72;
        const h = el.offsetHeight || 22;
        const gap = placement.gap || 18;
        let left = sx + placement.x * gap;
        let top = sy + placement.y * gap;
        if (placement.anchorX === "center") left -= w / 2;
        if (placement.anchorX === "right") left -= w;
        if (placement.anchorY === "center") top -= h / 2;
        if (placement.anchorY === "bottom") top -= h;
        return { left, top, right: left + w, bottom: top + h };
    }

    _placeTreeLabel(m, sx, sy, rect, occupied) {
        const el = m.label;
        const hovered = m.id === this._hoverId || m.id === this._selectedId;
        const placements = hovered
            ? [
                { x: 1, y: -1, anchorX: "left", anchorY: "bottom", cls: "place-ne" },
                { x: -1, y: -1, anchorX: "right", anchorY: "bottom", cls: "place-nw" },
                { x: 1, y: 1, anchorX: "left", anchorY: "top", cls: "place-se" },
                { x: -1, y: 1, anchorX: "right", anchorY: "top", cls: "place-sw" },
            ]
            : [
                { x: 1, y: -1, anchorX: "left", anchorY: "bottom", gap: 14, cls: "place-ne" },
                { x: -1, y: -1, anchorX: "right", anchorY: "bottom", gap: 14, cls: "place-nw" },
                { x: 1, y: 1, anchorX: "left", anchorY: "top", gap: 14, cls: "place-se" },
                { x: -1, y: 1, anchorX: "right", anchorY: "top", gap: 14, cls: "place-sw" },
            ];
        if (hovered) for (const gap of [42, 68, 96, 128]) {
            placements.push({ x: 0, y: -1, anchorX: "center", anchorY: "bottom", gap, cls: "place-ne" });
            placements.push({ x: 0, y: 1, anchorX: "center", anchorY: "top", gap, cls: "place-se" });
            placements.push({ x: 1, y: 0, anchorX: "left", anchorY: "center", gap, cls: "place-ne" });
            placements.push({ x: -1, y: 0, anchorX: "right", anchorY: "center", gap, cls: "place-nw" });
        }
        const margin = 8;
        let chosen = null;
        let box = null;
        // 四个方位都被占时，悬停/全部显示模式仍要显示标签：取遮挡面积最小、且尽量不出画布的方位
        let fallback = null;
        let fallbackCost = Infinity;
        for (const p of placements) {
            const b = this._candidateLabelBox(el, sx, sy, p);
            const off = b.left < margin || b.top < margin || b.right > rect.width - margin || b.bottom > rect.height - margin;
            const covered = occupied.reduce((sum, o) => sum + this._overlapArea(b, o), 0);
            if (!off && covered === 0) { chosen = p; box = b; break; }
            const cost = covered + (off ? 1e6 : 0);
            if (cost < fallbackCost) { fallback = { p, b }; fallbackCost = cost; }
        }
        if (!chosen) {
            if (hovered && fallback) {
                chosen = fallback.p;
                box = fallback.b;
                const w = box.right - box.left, h = box.bottom - box.top;
                const left = Math.max(margin, Math.min(rect.width - margin - w, box.left));
                const top = Math.max(margin, Math.min(rect.height - margin - h, box.top));
                box = { left, top, right: left + w, bottom: top + h };
            } else {
                el.style.visibility = "hidden";
                return;
            }
        }
        el.style.visibility = "visible";
        el.classList.remove("place-ne", "place-nw", "place-se", "place-sw");
        el.classList.add(chosen.cls);
        el.style.left = box.left + "px";
        el.style.top = box.top + "px";
        occupied.push({ left: box.left - 3, top: box.top - 3, right: box.right + 3, bottom: box.bottom + 3 });
    }

    _updatePathLabelPositions(rect) {
        if (!this._pathLabelEls || !this._pathLabelEls.length) return;
        if (this.getZoomInfo().level === "far") {
            for (const item of this._pathLabelEls) item.el.style.display = "none";
            return;
        }
        const v3 = new THREE.Vector3();
        const placements = [
            { x: 0, y: -1, anchorX: "center", anchorY: "bottom", gap: 26 },
            { x: 1, y: -1, anchorX: "left", anchorY: "bottom", gap: 22 },
            { x: -1, y: -1, anchorX: "right", anchorY: "bottom", gap: 22 },
            { x: 0, y: 1, anchorX: "center", anchorY: "top", gap: 22 },
        ];
        for (const item of this._pathLabelEls) {
            const el = item.el;
            if (!this._readyTitleClusterIds?.has(item.catId)) {
                el.style.display = "none";
                el.style.visibility = "hidden";
                continue;
            }
            v3.set(item.pos[0], item.pos[1], 0);
            v3.project(this.camera);
            const sx = (v3.x * 0.5 + 0.5) * rect.width;
            const sy = (-v3.y * 0.5 + 0.5) * rect.height;
            const off = !Number.isFinite(sx) || !Number.isFinite(sy)
                || v3.z < -1 || v3.z > 1
                || sx < -140 || sx > rect.width + 140
                || sy < -120 || sy > rect.height + 120;
            if (off) {
                el.style.display = "none";
                el.style.visibility = "hidden";
                continue;
            }
            el.style.display = "";
            const placement = placements[item.index % placements.length];
            const box = this._candidateLabelBox(el, sx, sy, placement);
            const margin = 6;
            const left = Math.min(Math.max(margin, box.left), Math.max(margin, rect.width - (el.offsetWidth || 120) - margin));
            const top = Math.min(Math.max(margin, box.top), Math.max(margin, rect.height - (el.offsetHeight || 24) - margin));
            el.style.visibility = "visible";
            el.style.left = left + "px";
            el.style.top = top + "px";
            el.classList.toggle("is-hovered", item.id === this._hoverId);
        }
    }

    // 提亮自然叶色并适度降饱和，保留簇色相与柔和的明暗差异。
    _mutedFoliage(hex) {
        return getFoliageColor(hex);
    }

    _createOriginMarker(origin, importance) {
        if (origin !== "textbook" && origin !== "llm-extension") return null;
        const marker = new THREE.Group();
        const radius = 58 * Math.max(0.72, Math.min(1.35, importance || 1));
        const color = origin === "textbook" ? 0x2f7567 : 0xb7791f;
        const addRing = (inner, outer, opacity) => {
            const ring = new THREE.Mesh(
                new THREE.RingGeometry(inner, outer, 40),
                new THREE.MeshBasicMaterial({
                    color,
                    transparent: true,
                    opacity,
                    side: THREE.DoubleSide,
                    depthWrite: false,
                    polygonOffset: true,
                    polygonOffsetFactor: -1,
                }),
            );
            ring.renderOrder = 8;
            marker.add(ring);
        };
        addRing(radius * 0.82, radius, origin === "textbook" ? 0.68 : 0.88);
        if (origin === "llm-extension") addRing(radius * 0.62, radius * 0.69, 0.72);
        marker.userData = { type: "tree", origin };
        return marker;
    }

    /* ============ 3D 树 ============ */
    _buildTrees() {
        const posMap = {};
        for (const pt of this.layout.points) posMap[pt.id] = pt;
        const treeTypes = buildForestTreeTypes(this.layout.points.flatMap(pt => {
            const kp = this.data.kpById[pt.id];
            return kp ? [{ id: kp.id, catId: kp.category_id, pos: pt.pos, importance: kp.importance || 0.5 }] : [];
        }));
        for (const kp of Object.values(this.data.kpById)) {
            const pt = posMap[kp.id]; if (!pt) continue;
            const imp = pt.scale || 1.0;
            const wx = pt.pos[0], wy = pt.pos[1];
            const cat = this.data.catById[kp.category_id];
            const domId = cat ? cat.domain_id : null;
            const color = domId ? (this.layout.domains.find(d => d.id === domId) || {}).color || "#888" : "#888";
            const foliage = this._mutedFoliage(color);  // 树冠用降饱和的自然色（保留簇色相做区分，不再糖果色）
            let seed = 0;
            for (let i = 0; i < kp.id.length; i++) seed = (seed * 31 + kp.id.charCodeAt(i)) & 0x7fffffff;
            const treeType = treeTypes.get(kp.id);
            const tree = createTree({ seed, scale: imp * 300, domainColor: foliage, lod: "high", treeType });
            tree.rotation.x = Math.PI / 2;
            tree.position.set(wx, wy, 0);
            tree.userData = { type: "tree", id: kp.id };
            tree.traverse(c => { if (c.isMesh) c.castShadow = true; });  // 投影到地面
            this.highGroup.add(tree);
            const originMarker = this._createOriginMarker(kp.origin, imp);
            if (originMarker) {
                originMarker.position.set(wx, wy, 2);
                originMarker.userData.id = kp.id;
                this.originMarkerGroup.add(originMarker);
            }
            const titleStages = Array.isArray(kp.title_stages) && kp.title_stages.length === 4
                ? kp.title_stages : [kp.name_zh, kp.name_zh, kp.name_zh, kp.name_zh];
            const short = titleStages[0];
            const lbl = document.createElement("div");
            lbl.textContent = short;
            const originLabel = kp.origin === "textbook"
                ? "教材原有知识点"
                : kp.origin === "llm-extension"
                    ? "模型扩展知识点"
                    : "";
            lbl.title = originLabel ? `${kp.name_zh} · ${originLabel}` : kp.name_zh;
            lbl.className = "forest-tree-label";
            if (kp.origin === "textbook") lbl.classList.add("is-origin-textbook");
            if (kp.origin === "llm-extension") lbl.classList.add("is-origin-extension");
            lbl.style.display = "none";
            this._labelLayer.appendChild(lbl);
            this.treeMeta.push({ id: kp.id, catId: kp.category_id, pos: [wx, wy], mesh: tree, originMarker, seed, treeType, scale: imp, domainColor: color, importance: kp.importance || 0.5, label: lbl, fullTitle: kp.name_zh, shortTitle: short, titleStages });
        }
    }

    /* ============ 相机控制 ============ */
    _setupControls() {
        this._computeBestView(true);
        const b = this._best;
        this._state = { theta: b.theta, phi: b.phi, r: b.r, target: { x: b.target.x, y: b.target.y } };
        // 方位角 theta 不夹紧：右键左右拖动可绕森林 360° 自由旋转水平朝向
        // 俯仰角范围：收紧到自然区间——下限不再接近正俯视(0.35→0.62)，上限仍可抬头仰望天空(略收 1.50→1.44)
        this._PHI = { min: 0.62, max: 1.44 };
        const el = this.container;
        // 用 Pointer Events + setPointerCapture：右键拖动也能可靠地持续收到 move 事件
        // （比 mousedown/window-mousemove 更稳，避免真实浏览器里右键拖动丢 move）。
        this._listeners = [];
        const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); this._listeners.push([target, type, fn, opts]); };

        const onPointerDown = e => {
            if (e.target.closest && e.target.closest(".facet-panel,input,button,select,a")) return;
            this._state.isDragging = true;
            this._state.pointerId = e.pointerId;
            this._state.ds = { x: e.clientX, y: e.clientY };
            this._state._dtx = this._state.target.x;
            this._state._dty = this._state.target.y;
            this._state._dth = this._state.theta;
            this._state._dph = this._state.phi;
            // 右键 / Ctrl / Meta = 旋转视角；左键 = 平移
            this._state._rot = (e.button === 2 || e.ctrlKey || e.metaKey);
            try { el.setPointerCapture(e.pointerId); } catch { /* 非指针环境忽略 */ }
        };
        const onPointerMove = e => {
            if (!this._state.isDragging || e.pointerId !== this._state.pointerId) return;
            const dx = e.clientX - this._state.ds.x, dy = e.clientY - this._state.ds.y;
            if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
            if (this._state._rot) {
                // dx 调方位角：左右拖动绕森林自由旋转水平朝向（像地图罗盘，朝北→朝西→朝南，不夹紧）
                this._state.theta = this._state._dth - dx * 0.004;
                // dy 调俯仰角：上滑(dy<0)拉低视角(更贴地平线,phi↑)，下滑(dy>0)拉高视角(更俯视,phi↓)
                this._state.phi = Math.max(this._PHI.min, Math.min(this._PHI.max, this._state._dph - dy * 0.0035));
            } else {
                // 左键平移：把屏幕拖拽量按当前朝向 theta 投影到地面，使平移方向跟手（转向后也一致）
                const s = this._state.r / 1500;
                const th = this._state.theta;
                const sin = Math.sin(th), cos = Math.cos(th);
                const rx = -sin, ry = cos;   // 屏幕右方向在地面的投影
                const fx = -cos, fy = -sin;  // 屏幕前(上滑)方向在地面的投影
                const nx = this._state._dtx - dx * s * rx + dy * s * fx;
                const ny = this._state._dty - dx * s * ry + dy * s * fy;
                const c = this._clampTarget(nx, ny);
                this._state.target.x = c.x;
                this._state.target.y = c.y;
            }
            this._updateCamera();
        };
        const onPointerUp = e => {
            if (e.pointerId === this._state.pointerId) {
                this._state.isDragging = false;
                this._state.pointerId = null;
                try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
            }
        };

        on(el, "pointerdown", onPointerDown);
        on(el, "pointermove", onPointerMove);
        on(el, "pointerup", onPointerUp);
        on(el, "pointercancel", onPointerUp);
        on(el, "contextmenu", e => e.preventDefault());
        on(el, "wheel", e => {
            e.preventDefault();
            this._state.r *= (e.deltaY > 0 ? 1.04 : 0.96);
            this._state.r = Math.max(250, Math.min(this._maxRadius, this._state.r));
            this._needsVisRefresh = true;
            this._updateCamera();
        }, { passive: false });

        this._updateCamera();
    }

    // 解绑所有事件监听（供 React 卸载时调用，避免 StrictMode 双挂载残留重复监听）
    dispose() {
        if (this._listeners) for (const [t, type, fn, opts] of this._listeners) t.removeEventListener(type, fn, opts);
        this._listeners = [];
        this._onCameraChange = null;
        this._clearPathLabels();
        if (this._labelLayer) this._labelLayer.remove();
        if (this.scene) this._disposeObject(this.scene);
        if (this.renderer) {
            if (this.renderer.renderLists) this.renderer.renderLists.dispose();
            this.renderer.dispose();
            if (this.renderer.domElement) this.renderer.domElement.remove();
        }
    }

    getCameraHeight() {
        if (!this._PHI || !this._state) return 50;
        const pct = (this._state.phi - this._PHI.min) / (this._PHI.max - this._PHI.min) * 100;
        return Math.max(0, Math.min(100, Math.round(pct)));
    }

    setCameraHeight(value) {
        if (!this._PHI || !this._state) return;
        const pct = Math.max(0, Math.min(100, Number(value) || 0)) / 100;
        this._state.phi = this._PHI.min + pct * (this._PHI.max - this._PHI.min);
        this._updateCamera();
    }

    getViewState() {
        if (!this._state || !this._state.target) return null;
        return {
            theta: this._state.theta,
            phi: this._state.phi,
            r: this._state.r,
            target: {
                x: this._state.target.x,
                y: this._state.target.y,
            },
        };
    }

    restoreViewState(view) {
        if (!this._PHI || !this._state || !view || !view.target) return false;
        const theta = Number(view.theta);
        const phi = Number(view.phi);
        const r = Number(view.r);
        const targetX = Number(view.target.x);
        const targetY = Number(view.target.y);
        if (![theta, phi, r, targetX, targetY].every(Number.isFinite)) return false;

        this.setHover(null);
        const c = this._clampTarget(targetX, targetY);
        this._state.theta = theta;
        this._state.phi = Math.max(this._PHI.min, Math.min(this._PHI.max, phi));
        this._state.r = Math.max(250, Math.min(this._maxRadius, r));
        this._state.target.x = c.x;
        this._state.target.y = c.y;
        this._needsVisRefresh = true;
        this._updateCamera();
        return true;
    }

    onCameraChange(fn) {
        this._onCameraChange = typeof fn === "function" ? fn : null;
        if (this._onCameraChange) this._onCameraChange({ phi: this._state.phi, height: this.getCameraHeight(), ...this.getZoomInfo() });
    }

    _updateCamera() {
        const s = this._state;
        // phi 现为用户可控的独立状态（不再随 r 自动推导）；兜底默认值
        if (s.phi == null) s.phi = 0.95;
        const D = s.r * Math.sin(s.phi);
        const cz = s.r * Math.cos(s.phi);
        const cx = s.target.x + D * Math.cos(s.theta);
        const cy = s.target.y + D * Math.sin(s.theta);
        this.camera.position.set(cx, cy, cz);
        // 视线俯仰随 phi 连续变化：phi≤1.0 看地面(俯视森林) → 渐过地平线 → phi→PHI_MAX 抬头仰望天空。
        // 通过抬高 lookAt 的 Z 实现「看向地面之上」，相机本身始终在地面之上。
        const t = Math.min(1, Math.max(0, (s.phi - 1.0) / (PHI_MAX - 1.0)));
        const lookZ = t * (cz + D * Math.tan(0.55));  // t=1 时视线约 +28° 仰望天空
        this.camera.lookAt(s.target.x, s.target.y, lookZ);

        // 连续密度可见性（仅缩放时刷新，拖动不变）
        if (this._needsVisRefresh) {
            this._applyVisibility();
            this._needsVisRefresh = false;
        } else {
            this._updateTreeScales();
            this._updateLabelPositions();
        }
        if (this._onCameraChange) {
            this._onCameraChange({ phi: s.phi, height: this.getCameraHeight(), ...this.getZoomInfo() });
        }
    }

    _applyVisibility() {
        const info = this.getZoomInfo();
        const pathMode = this._learningPathIdSet?.size > 0;
        const retained = [this._selectedId, ...(this._learningPathIdSet || []), ...(this._sequencePointIds || [])];
        this._visibleTargetIds = selectForestVisibleIds(this._visibilityOrder, info.ratio, retained);
        if (!this._visibleTargetIds.has(this._hoverId)) this._hoverId = null;
        const titleStage = info.ratio < 1.28 ? 0 : info.ratio < 1.45 ? 1 : info.ratio < 1.85 ? 2 : 3;
        this._batchLabelIds = new Set(this._visibleTargetIds);
        this._showAllTreeLabels = false;
        this.highGroup.visible = true;
        this._currentLevel = -1;
        this._levelGroup.visible = false;
        const now = performance.now();
        for (const m of this.treeMeta) {
            const target = this._visibleTargetIds.has(m.id);
            if (!this._visibilityInitialized) {
                m.targetVisible = target;
                m.fadeOpacity = target ? 1 : 0;
                this._setTreeOpacity(m, m.fadeOpacity);
            } else if (m.targetVisible !== target) {
                m.fadeFrom = m.fadeOpacity;
                m.fadeStarted = now;
                m.targetVisible = target;
            }
            const priority = m.id === this._hoverId || m.id === this._selectedId;
            const show = info.level !== "far" && !pathMode && (target || (m.fadeStarted !== undefined && m.fadeOpacity > 0));
            const fullTitle = priority || titleStage === 3;
            const title = fullTitle ? m.fullTitle : m.titleStages[titleStage];
            if (m.label.textContent !== title) m.label.textContent = title;
            m.label.classList.toggle("is-full-title", fullTitle);
            m.label.classList.toggle("is-keyword", !priority && titleStage === 0);
            m.label.dataset.titleStage = String(priority ? 3 : titleStage);
            m.label.classList.toggle("is-hovered", m.id === this._hoverId);
            m.label.classList.toggle("is-selected", m.id === this._selectedId);
            m.label.style.display = show ? "" : "none";
            // Final placement is the only place that may reveal a child title.
            m.label.style.visibility = "hidden";
        }
        this._visibilityInitialized = true;
        this._forceFullLabelsForRefresh = false;
        this._updateTreeScales();
        this._updateLabelPositions();
    }

    _updateTreeScales() {
        if (!this.camera || !this.container) return;
        this.camera.updateMatrixWorld();
        const visible = this.treeMeta.filter(meta => meta.targetVisible);
        const ratio = this.getZoomInfo().ratio;
        const viewportHeight = this.container.clientHeight || 600;
        for (const meta of visible) {
            if (ratio >= 2.3) { meta.targetScale = 0.72; continue; }
            const baseHeight = meta.scale * 300;
            const foot = new THREE.Vector3(meta.pos[0], meta.pos[1], 0).project(this.camera);
            const top = new THREE.Vector3(meta.pos[0], meta.pos[1], baseHeight * 0.72).project(this.camera);
            const pixels = Math.abs(top.y - foot.y) * viewportHeight / 2;
            meta.targetScale = forestTreeScale(baseHeight, pixels, ratio);
            if (meta.targetScale > 0.72) {
                let nearestSquared = Infinity;
                for (const other of visible) if (other !== meta) nearestSquared = Math.min(nearestSquared,
                    (other.pos[0] - meta.pos[0]) ** 2 + (other.pos[1] - meta.pos[1]) ** 2);
                meta.targetScale = forestTreeScale(baseHeight, pixels, ratio, Math.sqrt(nearestSquared));
            }
            if (meta.displayScale === undefined) {
                meta.displayScale = meta.targetScale;
                meta.mesh.scale.setScalar(meta.displayScale);
                if (meta.originMarker) meta.originMarker.scale.setScalar(meta.displayScale);
            }
        }
    }

    _advanceTreeScales(now = performance.now()) {
        const blend = Math.min(1, Math.max(0, now - (this._scaleFrameTime ?? now - 16)) / 90);
        this._scaleFrameTime = now;
        for (const meta of this.treeMeta) {
            if (meta.targetScale === undefined) continue;
            if (meta.displayScale === undefined) meta.displayScale = meta.targetScale;
            meta.displayScale += (meta.targetScale - meta.displayScale) * blend;
            meta.mesh.scale.setScalar(meta.displayScale);
            if (meta.originMarker) meta.originMarker.scale.setScalar(meta.displayScale);
        }
    }

    _setTreeOpacity(meta, opacity) {
        if (!meta.fadeMaterials) {
            const materials = new Set();
            for (const object of [meta.mesh, meta.originMarker]) object?.traverse(child => {
                for (const material of Array.isArray(child.material) ? child.material : child.material ? [child.material] : []) materials.add(material);
            });
            meta.fadeMaterials = [...materials].map(material => ({ material, opacity: material.opacity,
                transparent: material.transparent, depthWrite: material.depthWrite }));
        }
        meta.fadeOpacity = opacity;
        meta.mesh.visible = opacity > 0;
        if (meta.originMarker) meta.originMarker.visible = opacity > 0;
        meta.label.style.opacity = String(opacity);
        if (opacity === 0 && !meta.targetVisible) {
            meta.label.style.display = "none";
            meta.label.style.visibility = "hidden";
        }
        for (const entry of meta.fadeMaterials) {
            const transparent = opacity < 1 || entry.transparent;
            if (entry.material.transparent !== transparent) {
                entry.material.transparent = transparent;
                entry.material.needsUpdate = true;
            }
            entry.material.opacity = entry.opacity * opacity;
            entry.material.depthWrite = opacity < 1 ? false : entry.depthWrite;
        }
        meta.mesh.traverse(child => { if (child.isMesh) child.castShadow = opacity >= 0.98; });
    }

    _advanceTreeFades(now = performance.now()) {
        let finished = false;
        for (const meta of this.treeMeta) {
            if (meta.fadeStarted === undefined) continue;
            const progress = Math.min(1, (now - meta.fadeStarted) / 180);
            const eased = progress * progress * (3 - 2 * progress);
            this._setTreeOpacity(meta, meta.fadeFrom + ((meta.targetVisible ? 1 : 0) - meta.fadeFrom) * eased);
            if (progress === 1) {
                meta.fadeStarted = undefined;
                finished = true;
            }
        }
        if (finished) this._updateLabelPositions();
    }

    setHover(id) {
        if (id && !this._visibleTargetIds.has(id)) id = null;
        if (id === this._hoverId) return;
        this._hoverId = id || null;
        this._applyVisibility();
    }

    setSelected(id) {
        this._selectedId = id || null;
        this._applyVisibility();
        if (this._onCameraChange) this._onCameraChange({ phi: this._state.phi, height: this.getCameraHeight(), ...this.getZoomInfo() });
    }

    getZoomInfo() {
        const ratio = (this._best?.r || 5000) / (this._state?.r || 5000);
        return { level: ratio < 1.12 ? "far" : ratio < 1.85 ? "middle" : "near",
            ratio, percent: Math.round(ratio * 100), visiblePoints: this._visibleTargetIds?.size || 0,
            displayedPoints: this.treeMeta.filter(m => m.fadeOpacity > 0).length, totalPoints: this.treeMeta.length };
    }

    zoomBy(factor) {
        if (!Number.isFinite(factor) || factor <= 0) return;
        this._state.r = Math.max(600, Math.min(this._maxRadius, this._state.r / factor));
        this._needsVisRefresh = true;
        this._updateCamera();
    }

    focusOverview() { this.resetView(); }

    focusNear(id = this._selectedId) {
        if (id && this.treeMeta.some(m => m.id === id)) {
            this.flyTo(id);
            this.setSelected(id);
        } else {
            this._state.r = Math.max(900, this._best.r / 2.15);
            this._needsVisRefresh = true;
            this._updateCamera();
        }
    }

    _colorForPt(pt) {
        if (pt.domId) return (this.layout.domains.find(d => d.id === pt.domId) || {}).color || "#888";
        if (pt.catId) return (this.layout.categories.find(c => c.id === pt.catId) || {}).color || "#888";
        const kp = this.data.kpById[pt.id];
        if (kp) {
            const cat = this.data.catById[kp.category_id];
            if (cat) {
                const d = this.layout.domains.find(x => x.id === cat.domain_id);
                if (d) return d.color;
            }
        }
        return "#888";
    }

    _findCatAt(wx, wy) {
        for (const cp of this._catPolygons) {
            let ok = false;
            const p = cp.poly;
            for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
                if ((p[i][1] > wy) !== (p[j][1] > wy) && wx < (p[j][0] - p[i][0]) * (wy - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) ok = !ok;
            }
            if (ok) return cp.id;
        }
        return null;
    }

    _pathMetas(ids) {
        const seen = new Set();
        const metas = [];
        for (const id of ids || []) {
            if (seen.has(id)) continue;
            seen.add(id);
            const meta = this.treeMeta.find(m => m.id === id);
            if (meta) metas.push(meta);
        }
        return metas;
    }

    _clearPathLabels() {
        if (!this._pathLabelEls) {
            this._pathLabelEls = [];
            return;
        }
        for (const item of this._pathLabelEls) {
            if (item && item.el) item.el.remove();
        }
        this._pathLabelEls = [];
    }

    _makePathLabel(meta, index, total) {
        const kp = this.data.kpById[meta.id];
        const name = (kp && kp.name_zh) || (meta.label && meta.label.title) || meta.id;
        const el = document.createElement("div");
        el.className = "forest-path-label";
        if (index === 1) el.classList.add("is-start");
        if (index === total) el.classList.add("is-end");
        el.title = `${index}/${total} ${name}`;

        const seq = document.createElement("span");
        seq.className = "forest-path-label-index";
        seq.textContent = String(index).padStart(2, "0");

        const title = document.createElement("span");
        title.className = "forest-path-label-title";
        title.textContent = name;

        el.append(seq, title);
        el.style.visibility = "hidden";
        this._labelLayer.appendChild(el);
        this._pathLabelEls.push({ el, id: meta.id, catId: meta.catId, pos: [meta.pos[0], meta.pos[1]], index: index - 1 });
    }

    _buildLearningPathMarkers(metas) {
        const ringGeo = new THREE.RingGeometry(38, 58, 48);
        const ringMat = new THREE.MeshBasicMaterial({
            color: 0x1f9d72,
            transparent: true,
            opacity: 0.72,
            side: THREE.DoubleSide,
            depthWrite: false,
            depthTest: false,
        });
        metas.forEach((m, i) => {
            const ring = new THREE.Mesh(ringGeo, ringMat.clone());
            if (i === metas.length - 1) ring.material.color.set(0xb45309);
            ring.position.set(m.pos[0], m.pos[1], 9);
            ring.renderOrder = 18;
            this.learningPathGroup.add(ring);

            this._makePathLabel(m, i + 1, metas.length);
        });
    }

    setLearningPath(ids) {
        this._clearGroup(this.learningPathGroup);
        this._clearPathLabels();
        const metas = this._pathMetas(ids);
        this._learningPathIds = metas.map(m => m.id);
        this._learningPathIdSet = new Set(this._learningPathIds);

        if (metas.length >= 2) {
            const points = metas.map(m => new THREE.Vector3(m.pos[0], m.pos[1], 18));
            const routePoints = points.length > 2
                ? new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.18).getPoints(Math.max(64, points.length * 18))
                : points;
            const geo = new THREE.BufferGeometry().setFromPoints(routePoints);
            const mat = new THREE.LineDashedMaterial({
                color: 0x1f9d72,
                dashSize: 86,
                gapSize: 52,
                linewidth: 2,
                transparent: true,
                opacity: 0.9,
                depthWrite: false,
                depthTest: false,
            });
            const line = new THREE.Line(geo, mat);
            line.computeLineDistances();
            line.renderOrder = 16;
            this.learningPathGroup.add(line);
        }

        this._buildLearningPathMarkers(metas);
        this._needsVisRefresh = true;
        this._updateCamera();
    }

    clearLearningPath() {
        this._clearGroup(this.learningPathGroup);
        this._clearPathLabels();
        this._learningPathIds = [];
        this._learningPathIdSet = new Set();
        this._needsVisRefresh = true;
        this._updateCamera();
    }

    setSequenceEdges(sequences) {
        this.clearSequenceEdges();
        this._activeSequences = sequences;
        const clusterEdges = sequences && Array.isArray(sequences.cluster) ? sequences.cluster : [];
        const pointEdges = sequences && Array.isArray(sequences.point) ? sequences.point : [];

        const pointById = new Map(this.treeMeta.map(meta => [meta.id, meta]));
        const clusterById = new Map();
        for (const cluster of this.layout.domains || []) {
            const members = this.treeMeta.filter(meta => meta.catId === cluster.id);
            if (members.length > 0) {
                const center = members.reduce(
                    (sum, member) => ({ x: sum.x + member.pos[0], y: sum.y + member.pos[1] }),
                    { x: 0, y: 0 },
                );
                clusterById.set(cluster.id, {
                    x: center.x / members.length,
                    y: center.y / members.length,
                    polygon: Array.isArray(cluster.polygon) ? cluster.polygon : [],
                    members,
                });
            } else if (Array.isArray(cluster.label_pos)) {
                clusterById.set(cluster.id, {
                    x: cluster.label_pos[0],
                    y: cluster.label_pos[1],
                    polygon: Array.isArray(cluster.polygon) ? cluster.polygon : [],
                    members: [],
                });
            }
        }

        clusterEdges.forEach((edge) => {
            const from = clusterById.get(edge.fromId);
            const to = clusterById.get(edge.toId);
            if (!from || !to) return;
            // The visible island uses a Catmull-Rom-smoothed version of the
            // stored polygon. A little extra clearance keeps the route and
            // arrow outside that rounded contour as well.
            const start = this._sequenceClusterAnchor(from, to, 46);
            const finish = this._sequenceClusterAnchor(to, from, 46);
            this._addSequenceEdge(start, finish, {
                color: 0x5b5bd6,
                dashSize: 76,
                gapSize: 52,
                lineWidth: 1.5,
                opacity: 0.68,
                arrowOpacity: 0.78,
                z: 7,
                startTrim: 0,
                endTrim: 0,
                curve: 0.045,
                maxBend: 82,
                arrowRadius: 9,
                arrowLength: 27,
                renderOrder: 6,
                bendCenter: { x: CANVAS_W / 2, y: CANVAS_H / 2 },
            });
        });

        pointEdges.forEach((edge) => {
            const from = pointById.get(edge.fromId);
            const to = pointById.get(edge.toId);
            if (!from || !to) return;
            this._sequencePointIds.add(edge.fromId);
            this._sequencePointIds.add(edge.toId);
            const clusterCenter = from.catId === to.catId ? clusterById.get(from.catId) : null;
            this._addSequenceEdge(
                { x: from.pos[0], y: from.pos[1] },
                { x: to.pos[0], y: to.pos[1] },
                {
                    fromId: edge.fromId,
                    toId: edge.toId,
                    color: 0x2f73b7,
                    dashSize: 34,
                    gapSize: 29,
                    lineWidth: 1,
                    opacity: 0.46,
                    arrowOpacity: 0.62,
                    z: 10,
                    startTrim: this._sequencePointClearance(from),
                    endTrim: this._sequencePointClearance(to),
                    curve: 0.026,
                    maxBend: 28,
                    arrowRadius: 5,
                    arrowLength: 16,
                    renderOrder: 7,
                    bendCenter: clusterCenter || { x: CANVAS_W / 2, y: CANVAS_H / 2 },
                },
            );
        });
        this._applyVisibility();
    }

    clearSequenceEdges() {
        if (this.sequenceGroup) this._clearGroup(this.sequenceGroup);
        this._activeSequences = null;
        this._sequencePointIds = new Set();
        if (this._state && this._visibilityOrder) this._applyVisibility();
    }

    _syncSequenceVisibility() {
        if (!this.sequenceGroup) return;
        const byId = new Map(this.treeMeta.map(meta => [meta.id, meta]));
        for (const object of this.sequenceGroup.children) {
            const { fromId, toId, baseOpacity } = object.userData;
            if (!fromId || !toId) continue;
            const from = byId.get(fromId), to = byId.get(toId);
            object.visible = Boolean(from?.targetVisible && to?.targetVisible);
            object.material.opacity = baseOpacity * Math.min(from?.fadeOpacity || 0, to?.fadeOpacity || 0);
        }
    }

    _sequencePointClearance(meta) {
        const scale = Math.max(0.72, Math.min(1.35, meta && meta.scale ? meta.scale : 1));
        return 58 * scale + 12;
    }

    _sequenceClusterAnchor(cluster, toward, padding) {
        const dx = toward.x - cluster.x;
        const dy = toward.y - cluster.y;
        const distance = Math.hypot(dx, dy);
        if (!Number.isFinite(distance) || distance < 1) return { x: cluster.x, y: cluster.y };
        const direction = { x: dx / distance, y: dy / distance };
        let clearance = this._sequencePolygonRayDistance(cluster, direction);

        // Legacy courses may not carry a polygon. Derive a conservative edge
        // from their trees so the route still starts outside the cluster.
        if (!Number.isFinite(clearance)) {
            clearance = 0;
            for (const member of cluster.members || []) {
                const offsetX = member.pos[0] - cluster.x;
                const offsetY = member.pos[1] - cluster.y;
                const projection = offsetX * direction.x + offsetY * direction.y;
                clearance = Math.max(clearance, projection + this._sequencePointClearance(member));
            }
            clearance = Math.max(clearance, 96);
        }

        return {
            x: cluster.x + direction.x * (clearance + padding),
            y: cluster.y + direction.y * (clearance + padding),
        };
    }

    _sequencePolygonRayDistance(cluster, direction) {
        const polygon = cluster.polygon;
        if (!Array.isArray(polygon) || polygon.length < 3) return NaN;
        let nearest = Infinity;

        for (let index = 0; index < polygon.length; index += 1) {
            const first = polygon[index];
            const second = polygon[(index + 1) % polygon.length];
            if (!Array.isArray(first) || !Array.isArray(second)) continue;
            const edgeX = second[0] - first[0];
            const edgeY = second[1] - first[1];
            const denominator = direction.x * edgeY - direction.y * edgeX;
            if (Math.abs(denominator) < 1e-7) continue;

            const relativeX = first[0] - cluster.x;
            const relativeY = first[1] - cluster.y;
            const rayDistance = (relativeX * edgeY - relativeY * edgeX) / denominator;
            const edgePosition = (relativeX * direction.y - relativeY * direction.x) / denominator;
            if (rayDistance >= 0 && edgePosition >= 0 && edgePosition <= 1) {
                nearest = Math.min(nearest, rayDistance);
            }
        }

        return Number.isFinite(nearest) ? nearest : NaN;
    }

    _addSequenceEdge(from, to, options) {
        const start = new THREE.Vector3(from.x, from.y, options.z);
        const finish = new THREE.Vector3(to.x, to.y, options.z);
        const delta = finish.clone().sub(start);
        const distance = delta.length();
        if (!Number.isFinite(distance) || distance < 2) return;

        const direction = delta.clone().normalize();
        const maximumTrim = Math.max(0, distance * 0.32);
        const startTrim = Math.min(options.startTrim || 0, maximumTrim);
        const endTrim = Math.min(options.endTrim || 0, maximumTrim);
        start.addScaledVector(direction, startTrim);
        finish.addScaledVector(direction, -endTrim);

        const span = finish.clone().sub(start);
        const spanLength = span.length();
        if (spanLength < 2) return;
        const normal = new THREE.Vector3(-direction.y, direction.x, 0);
        const center = options.bendCenter || { x: CANVAS_W / 2, y: CANVAS_H / 2 };
        const rawMidpoint = start.clone().add(finish).multiplyScalar(0.5);
        const outwardX = rawMidpoint.x - center.x;
        const outwardY = rawMidpoint.y - center.y;
        const side = normal.x * outwardX + normal.y * outwardY;
        // Bend away from the local layout center. The dominant-axis fallback
        // keeps perfectly centred edges deterministic without a hash.
        const bendDirection = Math.abs(side) > 1e-4
            ? Math.sign(side)
            : (Math.abs(direction.x) >= Math.abs(direction.y)
                ? (direction.x >= 0 ? 1 : -1)
                : (direction.y >= 0 ? -1 : 1));
        const bend = Math.min(options.maxBend, spanLength * options.curve) * bendDirection;
        const midpoint = start.clone().add(finish).multiplyScalar(0.5).addScaledVector(normal, bend);
        const curve = new THREE.QuadraticBezierCurve3(start, midpoint, finish);
        const points = curve.getPoints(Math.max(20, Math.min(72, Math.ceil(spanLength / 42))));

        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        const material = new THREE.LineDashedMaterial({
            color: options.color,
            dashSize: options.dashSize,
            gapSize: options.gapSize,
            linewidth: options.lineWidth,
            transparent: true,
            opacity: options.opacity,
            depthWrite: false,
            depthTest: true,
        });
        const line = new THREE.Line(geometry, material);
        line.userData = { fromId: options.fromId, toId: options.toId, baseOpacity: options.opacity };
        line.computeLineDistances();
        line.renderOrder = options.renderOrder;
        this.sequenceGroup.add(line);

        const arrowDirection = finish.clone().sub(points[points.length - 2]).normalize();
        const arrowLength = Math.min(options.arrowLength, Math.max(8, spanLength * 0.16));
        const arrowRadius = Math.min(options.arrowRadius, arrowLength * 0.34);
        const arrowNormal = new THREE.Vector3(-arrowDirection.y, arrowDirection.x, 0);
        const arrowBase = finish.clone().addScaledVector(arrowDirection, -arrowLength);
        const arrowGeometry = new THREE.BufferGeometry().setFromPoints([
            finish,
            arrowBase.clone().addScaledVector(arrowNormal, arrowRadius),
            arrowBase.clone().addScaledVector(arrowNormal, -arrowRadius),
        ]);
        const arrowMaterial = new THREE.MeshBasicMaterial({
            color: options.color,
            transparent: true,
            opacity: options.arrowOpacity,
            side: THREE.DoubleSide,
            depthWrite: false,
            depthTest: true,
        });
        const arrow = new THREE.Mesh(arrowGeometry, arrowMaterial);
        arrow.userData = { fromId: options.fromId, toId: options.toId, baseOpacity: options.arrowOpacity };
        arrow.renderOrder = options.renderOrder + 1;
        this.sequenceGroup.add(arrow);
    }

    focusLearningPath() {
        const metas = this._pathMetas(this._learningPathIds);
        if (!metas.length) return;
        if (metas.length === 1) {
            this.flyTo(metas[0].id);
            return;
        }
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const m of metas) {
            const x = m.pos[0], y = m.pos[1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        let r = this._frameRadius(Math.max(260, maxX - minX), Math.max(260, maxY - minY), 1.35);
        const maxR = (this._best && this._best.r) || 6000;
        r = Math.max(850, Math.min(maxR, r));
        const c = this._clampTarget(cx, cy);
        this._state.target.x = c.x;
        this._state.target.y = c.y;
        this._state.r = r;
        this._forceFullLabelsForRefresh = true;
        this._needsVisRefresh = true;
        this._updateCamera();
    }

    /* ============ 公共接口 ============ */
    render(now = performance.now()) {
        this._advanceTreeFades();
        this._advanceTreeScales();
        this._syncSequenceVisibility();
        if (this._nextTitleRevealAt != null && now >= this._nextTitleRevealAt) this._updateLabelPositions(now);
        // 天空球跟随相机，永远在背景、不被裁剪
        if (this._sky) this._sky.position.copy(this.camera.position);
        // 地面跟随相机 xy（高度不变），使圆盘永远延伸到地平线、不露出边缘（替代雾的天际线方案）
        if (this._ground) this._ground.position.set(this.camera.position.x, this.camera.position.y, -0.5);
        // 云挂在跟随相机的地平线环上，缓慢绕方位角飘动，始终位于地平线上方天空带
        if (this._clouds) {
            this._frame = (this._frame || 0) + 1;
            const cam = this.camera.position;
            for (const s of this._clouds) {
                const az = s.userData.az + this._frame * 0.00004;
                const el = s.userData.el, d = s.userData.dist;
                const ce = Math.cos(el);
                s.position.set(cam.x + Math.cos(az) * ce * d, cam.y + Math.sin(az) * ce * d, cam.z + Math.sin(el) * d);
            }
        }
        this.renderer.render(this.scene, this.camera);
    }
    resize(w, h) {
        const previousBest = this._best;
        const previousRatio = this.getZoomInfo().ratio;
        const wasOverview = previousBest && this._state
            && Math.abs(this._state.r - previousBest.r) < 1
            && Math.abs(this._state.target.x - previousBest.target.x) < 1
            && Math.abs(this._state.target.y - previousBest.target.y) < 1
            && Math.abs(this._state.theta - previousBest.theta) < 1e-5
            && Math.abs(this._state.phi - previousBest.phi) < 1e-5;
        this.renderer.setSize(w, h);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this._computeBestView(wasOverview);
        if (wasOverview) {
            const best = this._best;
            this._state.theta = best.theta;
            this._state.phi = best.phi;
            this._state.r = best.r;
            this._state.target.x = best.target.x;
            this._state.target.y = best.target.y;
            this._needsVisRefresh = true;
            this._updateCamera();
        } else {
            this._state.r = Math.max(250, Math.min(this._maxRadius, this._best.r / previousRatio));
            this._needsVisRefresh = true;
            this._updateCamera();
        }
    }

    raycast(sx, sy) {
        this.camera.updateMatrixWorld(); // camera 可能在事件间被 _updateCamera 移动过
        this.highGroup.updateMatrixWorld(); // 树 position/scale 在 _switchLevel / _updateCamera 中被改过
        const rect = this.container.getBoundingClientRect();
        const mx = ((sx - rect.left) / rect.width) * 2 - 1;
        const my = -((sy - rect.top) / rect.height) * 2 + 1;
        const rc = new THREE.Raycaster();
        rc.setFromCamera(new THREE.Vector2(mx, my), this.camera);
        // 先检测 3D 树
        const interactive = this.treeMeta.filter(m => m.targetVisible && m.fadeOpacity >= 0.15 && m.mesh.visible);
        const pickableObjects = interactive.flatMap(m => m.originMarker ? [m.mesh, m.originMarker] : [m.mesh]);
        this.originMarkerGroup.updateMatrixWorld();
        const treeHits = rc.intersectObjects(pickableObjects, true);
        if (treeHits.length > 0) {
            let obj = treeHits[0].object;
            while (obj) { if (obj.userData && obj.userData.type === "tree") return obj.userData.id; obj = obj.parent; }
        }
        // 再检测 level sprites（L3/L4，Sprite 不支持射线，用屏幕距离替代）
        const lv = this.layout.levels[this._currentLevel];
        if (lv && this._currentLevel >= 3) {
            const crx = sx - rect.left, cry = sy - rect.top;
            // 动态阈值：与 _switchLevel 中的 sprite 屏幕尺寸匹配
            const screenH = rect.height || 700;
            const pxPerRad = screenH / (35 * Math.PI / 180);
            const screenPx = Math.max(30, 40 * this._state.r / pxPerRad);
            let best = null, bestD = screenPx;
            const v3 = new THREE.Vector3();
            for (const pt of lv.points) {
                v3.set(pt.pos[0], pt.pos[1], 0);
                v3.project(this.camera);
                const pxx = (v3.x * 0.5 + 0.5) * rect.width;
                const pxy = (-v3.y * 0.5 + 0.5) * rect.height;
                const d = Math.hypot(pxx - crx, pxy - cry);
                if (d < bestD) { bestD = d; best = pt; }
            }
            if (best) {
                // L3 点是 category ID，L4 点是 domain ID — 需转为 KP ID
                if (this._currentLevel === 3) {
                    const kps = this.data.kpsByCat[best.id];
                    if (kps && kps.length > 0) return kps[0].id;
                }
                if (this._currentLevel === 4) {
                    const kps = this.data.kpsByDom[best.id];
                    if (kps && kps.length > 0) return kps[0].id;
                }
                return best.id;
            }
        }
        return null;
    }

    flyTo(kpId) {
        this.setHover(null);
        const meta = this.treeMeta.find(m => m.id === kpId);
        if (meta) {
            let tx, ty;
            if (this._currentLevel >= 3) {
                const lv = this.layout.levels[this._currentLevel];
                let lpt = null;
                if (lv) {
                    const kp = this.data.kpById[kpId];
                    const catId = kp ? kp.category_id : null;
                    const cat = catId ? this.data.catById[catId] : null;
                    const domId = cat ? cat.domain_id : null;
                    if (this._currentLevel === 3 && catId) {
                        lpt = lv.points.find(p => p.catId === catId);
                    } else if (this._currentLevel === 4 && domId) {
                        lpt = lv.points.find(p => p.domId === domId);
                    }
                }
                tx = lpt ? lpt.pos[0] : meta.mesh.position.x;
                ty = lpt ? lpt.pos[1] : meta.mesh.position.y;
            } else {
                tx = meta.mesh.position.x;
                ty = meta.mesh.position.y;
            }
            const c = this._clampTarget(tx, ty);
            this._state.target.x = c.x;
            this._state.target.y = c.y;
            this._state.r = 800;
            this._needsVisRefresh = true;
            this._updateCamera();
            return;
        }
        const cr = this.layout.categories.find(c => c.id === kpId);
        if (cr && cr.label_pos) { const c = this._clampTarget(cr.label_pos[0], cr.label_pos[1]); this._state.target.x = c.x; this._state.target.y = c.y; this._state.r = 2500; this._needsVisRefresh = true; this._updateCamera(); }
    }

    highlightTree(kpId) {
        this._clearGroup(this.highlightGroup);
        const m = this.treeMeta.find(t => t.id === kpId);
        if (!m?.targetVisible || m.fadeOpacity < 0.15) return;
        let hx, hy;
        if (this._currentLevel >= 3) {
            const lv = this.layout.levels[this._currentLevel];
            let lpt = null;
            if (lv) {
                const kp = this.data.kpById[kpId];
                const catId = kp ? kp.category_id : null;
                const cat = catId ? this.data.catById[catId] : null;
                const domId = cat ? cat.domain_id : null;
                if (this._currentLevel === 3 && catId) {
                    lpt = lv.points.find(p => p.catId === catId);
                } else if (this._currentLevel === 4 && domId) {
                    lpt = lv.points.find(p => p.domId === domId);
                }
            }
            hx = lpt ? lpt.pos[0] : m.mesh.position.x;
            hy = lpt ? lpt.pos[1] : m.mesh.position.y;
        } else {
            hx = m.mesh.position.x;
            hy = m.mesh.position.y;
        }
        const sf = m.displayScale || 0.72;
        const hl = createTree({ seed: m.seed, scale: m.scale * 300 * sf * 1.15, domainColor: m.domainColor, lod: "high", treeType: m.treeType });
        hl.rotation.x = Math.PI / 2; hl.position.set(hx, hy, 0);
        hl.traverse(c => { if (c.isMesh && c.material.emissive) { c.material.emissive.set(m.domainColor); c.material.emissiveIntensity = 0.4; } });
        this.highlightGroup.add(hl); this.highlightGroup.visible = true;
    }

    unhighlightAll() { this._clearGroup(this.highlightGroup); this.highlightGroup.visible = false; }

    _overviewGroves(layout) {
        const labels = new Map(this._labelEls.map(label => [label.id, label]));
        return layout.domains.map(domain => {
            const center = domain.label_pos || [2000, 1500];
            const vertices = [...domain.polygon, ...layout.points.filter(point => {
                const kp = this.data.kpById[point.id];
                return this.data.catById[kp?.category_id]?.domain_id === domain.id;
            }).map(point => point.pos)];
            if (!vertices.length) vertices.push([center[0] - 200, center[1] - 200], [center[0] + 200, center[1] + 200]);
            const bounds = [Math.min(...vertices.map(p => p[0])) - center[0], Math.max(...vertices.map(p => p[0])) - center[0],
                Math.min(...vertices.map(p => p[1])) - center[1], Math.max(...vertices.map(p => p[1])) - center[1]];
            return { id: domain.id, center, bounds, radius: [
                Math.max(Math.abs(bounds[0]), Math.abs(bounds[1]), 200),
                Math.max(Math.abs(bounds[2]), Math.abs(bounds[3]), 200),
            ], labelSize: [labels.get(domain.id)?.el.offsetWidth || 180, labels.get(domain.id)?.el.offsetHeight || 40] };
        });
    }

    _arrangeOverview() {
        if (!this._baseLayout || !this._labelEls?.length) return;
        const width = this.container.clientWidth, height = this.container.clientHeight;
        if (width < 40 || height < 40) return;
        const nominalColumns = this._labelEls.length <= 3 ? (width < 520 ? 1 : 2)
            : Math.max(1, Math.min(Math.ceil(Math.sqrt(this._labelEls.length * width / height * 0.45)), Math.floor(width / 160)));
        const maxWidth = Math.min(width - 32, width < 600 ? 210 : 260, Math.max(140, width / nominalColumns - 24));
        for (const label of this._labelEls) label.el.style.setProperty("--forest-domain-max-width", `${maxWidth}px`);
        const labels = new Map(this._labelEls.map(label => [label.id, label]));
        const groves = this._overviewGroves(this._baseLayout);
        const { offsets, radius } = arrangeOverviewGroves(groves, width, height, this.camera.fov);
        this._overviewFitRadius = radius;
        const baseDomains = new Map(this._baseLayout.domains.map(domain => [domain.id, domain]));
        const basePoints = new Map(this._baseLayout.points.map(point => [point.id, point]));
        for (const domain of this.layout.domains) {
            const base = baseDomains.get(domain.id);
            const [dx, dy] = offsets.get(domain.id) || [0, 0];
            domain.label_pos = [base.label_pos[0] + dx, base.label_pos[1] + dy];
            domain.polygon = base.polygon.map(([x, y]) => [x + dx, y + dy]);
            for (const object of this._domainObjects.get(domain.id) || []) {
                object.position.x = dx;
                object.position.y = dy;
            }
            const label = labels.get(domain.id);
            if (label) { label.pos = domain.label_pos; label.poly = domain.polygon; }
        }
        const pointsById = new Map(this.layout.points.map(point => [point.id, point]));
        for (const meta of this.treeMeta) {
            const base = basePoints.get(meta.id);
            const domainId = this.data.catById[meta.catId]?.domain_id || meta.catId;
            const [dx, dy] = offsets.get(domainId) || [0, 0];
            meta.pos = [base.pos[0] + dx, base.pos[1] + dy];
            pointsById.get(meta.id).pos = [...meta.pos];
            meta.mesh.position.set(meta.pos[0], meta.pos[1], meta.mesh.position.z);
            if (meta.originMarker) meta.originMarker.position.set(meta.pos[0], meta.pos[1], meta.originMarker.position.z);
        }
        for (const category of this.layout.categories || []) {
            const base = this._baseLayout.categories.find(item => item.id === category.id);
            if (!base) continue;
            const [dx, dy] = offsets.get(this.data.catById[category.id]?.domain_id) || [0, 0];
            if (base.polygon) category.polygon = base.polygon.map(([x, y]) => [x + dx, y + dy]);
            if (base.label_pos) category.label_pos = [base.label_pos[0] + dx, base.label_pos[1] + dy];
        }
        this._catPolygons = (this.layout.categories || []).filter(category => category.polygon)
            .map(category => ({ id: category.id, poly: category.polygon }));
        // Paths must use the same translated coordinates as their trees.
        if (this._state) {
            const sequence = this._activeSequences;
            const path = [...(this._learningPathIds || [])];
            if (sequence) this.setSequenceEdges(sequence);
            if (path.length) this.setLearningPath(path);
            this.unhighlightAll();
        }
    }

    // 由内容包围盒推导平移范围与最佳视角；只有回到全貌或全貌resize才重排。
    _computeBestView(reflow = false) {
        if (reflow) this._arrangeOverview();
        else if (this._baseLayout && this._labelEls?.length) {
            this._overviewFitRadius = arrangeOverviewGroves(this._overviewGroves(this.layout),
                this.container.clientWidth, this.container.clientHeight, this.camera.fov, false).radius;
        }
        const pts = this.layout.points || [];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of pts) {
            const x = p.pos[0], y = p.pos[1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        // 簇边界通常比最外侧知识点再宽一圈；把 polygon 也纳入初始
        // 包围盒，避免窄视口（右侧 Agent 展开时）左右边缘被裁掉。
        for (const domain of this.layout.domains || []) {
            for (const point of domain.polygon || []) {
                const x = point[0], y = point[1];
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
            }
        }
        if (!isFinite(minX)) { minX = 0; maxX = CANVAS_W; minY = 0; maxY = CANVAS_H; }
        const spanX = maxX - minX, spanY = maxY - minY;
        // 平移限位：内容包围盒外扩 ~15% 边距（随布局自适应，不写死）
        const mx = spanX * 0.15, my = spanY * 0.15;
        this._panBox = { minX: minX - mx, maxX: maxX + mx, minY: minY - my, maxY: maxY + my };
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        // 距离按 FOV 反算，使竖直与水平跨度都框得住，再留边距
        const r = this._overviewFitRadius || this._frameRadius(spanX, spanY, 1.16);
        this._maxRadius = Math.max(12000, r * 1.8);
        this.camera.far = Math.max(22000, this._maxRadius * 3);
        this.camera.updateProjectionMatrix();
        if (this._ground) this._ground.scale.setScalar(Math.max(1, (r + Math.max(spanX, spanY)) / GROUND_RADIUS));
        // phi 默认自然 3/4 俯视森林、露出一小截天空；用户右键上拖可继续抬头直到仰望天空
        this._best = { theta: -Math.PI / 2, phi: 0.9, r, target: { x: cx, y: cy } };
    }

    // 按相机 FOV + 画面比例反算「恰好框住给定地面跨度」所需距离 r（×factor 留边距）
    _frameRadius(spanX, spanY, factor = 1.05) {
        const fov = this.camera.fov * Math.PI / 180;
        const aspect = this.camera.aspect || 1.4;
        const rY = spanY / (2 * Math.tan(fov / 2));
        const rX = spanX / (2 * Math.tan(fov / 2) * aspect);
        return Math.max(rY, rX) * factor;
    }

    // 跳转到某个知识簇：框住该簇全部知识点的范围（图例 / 下拉用，23 簇都稳定生效）
    flyToCluster(clusterId) {
        this.setHover(null);
        const members = this.treeMeta.filter(m => m.catId === clusterId);
        if (!members.length) {
            // 兜底：用 domain 标签位（适配器为 23 簇都填了 label_pos）
            const cr = this.layout.categories.find(c => c.id === clusterId) || this.layout.domains.find(d => d.id === clusterId);
            const lp = cr && (cr.label_pos);
            if (lp) { const c = this._clampTarget(lp[0], lp[1]); this._state.target.x = c.x; this._state.target.y = c.y; this._state.r = 2500; this._forceFullLabelsForRefresh = true; this._needsVisRefresh = true; this._updateCamera(); }
            return;
        }
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const m of members) {
            const x = m.pos[0], y = m.pos[1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        // 框住该簇 + 少量上下文边距；夹在 [合理下限, 整片森林距离] 之间，避免过近/过远
        let r = this._frameRadius(maxX - minX, maxY - minY, 1.6);
        const maxR = (this._best && this._best.r) || 6000;
        r = Math.max(900, Math.min(maxR, r));
        const c = this._clampTarget(cx, cy);
        this._state.target.x = c.x;
        this._state.target.y = c.y;
        this._state.r = r;
        // 俯仰/朝向沿用当前视角，保持观感一致（不每次跳转翻转角度）
        this._forceFullLabelsForRefresh = true;
        this._needsVisRefresh = true;
        this._updateCamera();
    }

    _clampTarget(x, y) {
        const b = this._panBox;
        if (!b) return { x, y };
        return { x: Math.max(b.minX, Math.min(b.maxX, x)), y: Math.max(b.minY, Math.min(b.maxY, y)) };
    }

    // 重置 / 初始「最佳视角」：显式设定 theta/phi/r/target 四量，并复位 target（修复旧 bug）
    resetView() {
        this._computeBestView(true);
        const b = this._best || { theta: -Math.PI / 2, phi: 0.9, r: 5000, target: { x: CANVAS_W / 2, y: CANVAS_H / 2 } };
        this._state.theta = b.theta;
        this._state.phi = b.phi;
        this._state.r = b.r;
        const c = this._clampTarget(b.target.x, b.target.y);
        this._state.target.x = c.x;
        this._state.target.y = c.y;
        this._needsVisRefresh = true;
        this._updateCamera();
    }

    _disposeObject(obj) {
        obj.traverse(child => {
            if (child.geometry) child.geometry.dispose();
            const materials = Array.isArray(child.material) ? child.material : (child.material ? [child.material] : []);
            for (const mat of materials) {
                if (mat.map) mat.map.dispose();
                mat.dispose();
            }
        });
    }

    _clearGroup(g) {
        while (g.children.length > 0) {
            const child = g.children[0];
            g.remove(child);
            this._disposeObject(child);
        }
    }
}
