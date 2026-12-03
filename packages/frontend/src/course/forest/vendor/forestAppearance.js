import * as THREE from "three";

// Evergreen and autumn hues, shared by the course map and generation forest.
const PALETTE = [
    { accent: "#356C40", soft: "#E5EEE3", dark: "#254B2D" },
    { accent: "#C4A02C", soft: "#F7F1D9", dark: "#826819" },
    { accent: "#B64B36", soft: "#F6E6DE", dark: "#803526" },
    { accent: "#7D873C", soft: "#EFF0DE", dark: "#555E29" },
    { accent: "#B87937", soft: "#F5EBDD", dark: "#805225" },
    { accent: "#774735", soft: "#EFE6E0", dark: "#533226" },
];

export function getForestPalette(index) {
    const slot = Number.isFinite(index) ? Math.max(0, Math.trunc(index)) % PALETTE.length : 0;
    return { ...PALETTE[slot] };
}

/** Preserve the chapter hue while giving foliage the approved soft daylight tone. */
export function getFoliageColor(hex) {
    const color = new THREE.Color(hex);
    const hsl = {};
    color.getHSL(hsl, THREE.SRGBColorSpace);
    color.setHSL(hsl.h, Math.min(hsl.s * 0.85, 0.46),
        Math.min(Math.max(0.42 + hsl.l * 0.45, 0.54), 0.66), THREE.SRGBColorSpace);
    return "#" + color.getHexString();
}
