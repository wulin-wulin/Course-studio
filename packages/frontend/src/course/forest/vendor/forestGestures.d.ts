export type ForestGestureHandlers = {
    /** Clear hover or stop camera animation when a new pointer gesture begins. */
    onStart?: () => void;
    /** Incremental screen-space movement in CSS pixels. */
    onPan: (dx: number, dy: number) => void;
    /** Right button, Ctrl or Meta drag; incremental CSS pixels. */
    onRotate?: (dx: number, dy: number) => void;
    /** Distance ratio (>1 opens fingers) and incremental midpoint movement. */
    onPinch?: (scale: number, dx: number, dy: number) => void;
    /** A single-pointer tap ends here; no compatibility click is needed. */
    onTap?: (event: PointerEvent) => void;
    /** Only an unpressed mouse pointer can hover. */
    onHover?: (event: PointerEvent) => void;
    onLeave?: () => void;
};

/** Sets touch-action:none locally and returns an idempotent capture/listener cleanup. */
export function bindForestGestures(element: HTMLElement, handlers: ForestGestureHandlers): () => void;
