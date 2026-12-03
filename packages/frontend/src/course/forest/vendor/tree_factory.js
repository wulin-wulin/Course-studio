/**
 * Shared forest trees: rounded crowns, layered pines, and slender poplars.
 * createTree({ seed, scale, domainColor, lod, treeType? }) returns a Y-up THREE.Group.
 * `scale` remains the caller's world-space height so picking and zoom stay aligned.
 */
import * as THREE from "three";

function seededRandom(seed) {
    let state = Math.abs(Math.trunc(Number(seed) || 1)) % 2147483647 || 1;
    // Adjacent point IDs often hash to adjacent seeds; warm up before choosing shape.
    state = (state * 16807) % 2147483647;
    state = (state * 16807) % 2147483647;
    return () => {
        state = (state * 16807) % 2147483647;
        return (state - 1) / 2147483646;
    };
}

// Match the original forest: use the chapter color with a small RGB brightness variation.
function leafColor(domainColor, random) {
    // Preserve the old palette draw so this color edit keeps tree orientation and shape stable.
    random();
    const hex = new THREE.Color(domainColor || "#888888").getHexString();
    const variation = (random() - 0.5) * 2 * 0.06;
    const channels = [0, 2, 4].map(offset => {
        const value = parseInt(hex.slice(offset, offset + 2), 16);
        return Math.min(255, Math.max(0, Math.round(value * (1 + variation))))
            .toString(16).padStart(2, "0");
    });
    return new THREE.Color(`#${channels.join("")}`);
}

function leafMaterial(color) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.94, metalness: 0, flatShading: true });
}

function addMesh(group, geometry, material, position, scale) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...position);
    if (scale) mesh.scale.set(...scale);
    mesh.userData.treePart = "foliage";
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
}

function addTrunk(group, height, pine, segments, poplar = false) {
    const trunkHeight = height * (poplar ? 0.50 : pine ? 0.40 : 0.59);
    const radius = height * (poplar ? 0.028 : pine ? 0.033 : 0.037);
    const material = new THREE.MeshStandardMaterial({ color: "#8e7055", roughness: 1, flatShading: true });
    addMesh(group, new THREE.CylinderGeometry(radius * 0.56, radius, trunkHeight, segments),
        material, [0, trunkHeight / 2, 0]).userData.treePart = "trunk";
}

function addRoundedCrown(group, height, color, lod, random) {
    const low = lod === "low";
    const medium = lod === "medium";
    // Modest latitude/longitude spheres stay rounded even at the furthest level.
    const widthSegments = low ? 7 : 9;
    const heightSegments = low ? 4 : 6;
    const crown = leafMaterial(color);
    if (low) {
        addMesh(group, new THREE.SphereGeometry(height * 0.32, widthSegments, heightSegments),
            crown, [0, height * 0.69, 0], [1, 0.97, 0.94]);
        return;
    }
    const sunlit = leafMaterial(color.clone().offsetHSL(0, -0.015, 0.035));
    addMesh(group, new THREE.SphereGeometry(height * 0.29, widthSegments, heightSegments),
        sunlit, [height * 0.025, height * 0.72, -height * 0.015], [0.94, 0.98, 0.96]);
    const side = random() > 0.5 ? 1 : -1;
    addMesh(group, new THREE.SphereGeometry(height * 0.235, widthSegments, heightSegments),
        crown, [-side * height * 0.165, height * 0.60, height * 0.025], [1, 0.97, 0.95]);
    if (!medium) {
        addMesh(group, new THREE.SphereGeometry(height * 0.215, widthSegments, heightSegments),
            crown, [side * height * 0.18, height * 0.61, height * 0.06], [0.96, 1, 0.94]);
    }
}

function addPineCrown(group, height, color, lod) {
    const low = lod === "low";
    const segments = low ? 7 : 9;
    const lower = leafMaterial(color);
    const upper = leafMaterial(color.clone().offsetHSL(0, -0.015, 0.035));
    const tiers = low
        ? [[0.285, 0.52, 0.53], [0.18, 0.43, 0.79]]
        : [[0.285, 0.46, 0.50], [0.225, 0.42, 0.67], [0.155, 0.36, 0.84]];
    tiers.forEach(([radius, tierHeight, y], index) => {
        const mesh = addMesh(group, new THREE.ConeGeometry(height * radius, height * tierHeight, segments),
            index === tiers.length - 1 ? upper : lower, [0, height * y, 0]);
        mesh.rotation.y = index * 0.34;
    });
}

function addPoplarCrown(group, height, color, lod) {
    // A narrow upright oval restores the original third tree silhouette.
    // Crown bottom .32h / top 1.00h leaves a visible trunk without oversizing the tree.
    const low = lod === "low";
    addMesh(group, new THREE.SphereGeometry(height * 0.20, low ? 7 : 9, low ? 5 : 8),
        leafMaterial(color), [0, height * 0.66, 0], [0.90, 1.70, 0.85]);
}

export function createTree({ seed, scale, domainColor, lod = "high", treeType }) {
    const random = seededRandom(seed);
    const archetype = random();
    const variant = ["pine", "round", "poplar"].includes(treeType)
        ? treeType : archetype < 0.30 ? "pine" : archetype >= 0.75 ? "poplar" : "round";
    const pine = variant === "pine";
    const poplar = variant === "poplar";
    const requestedHeight = Number.isFinite(scale) && scale > 0 ? scale : 24;
    const height = requestedHeight * (0.94 + random() * 0.10);
    const color = leafColor(domainColor, random);
    const group = new THREE.Group();
    group.rotation.y = random() * Math.PI * 2;
    addTrunk(group, height, pine, lod === "low" ? 5 : 7, poplar);
    if (pine) addPineCrown(group, height, color, lod);
    else if (poplar) addPoplarCrown(group, height, color, lod);
    else addRoundedCrown(group, height, color, lod, random);
    return group;
}
