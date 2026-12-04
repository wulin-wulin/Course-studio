const INTERACTIVE = 'button, input, select, textarea, a, [role="button"], [contenteditable]:not([contenteditable="false"])';
const TAP_DISTANCE = 5;

/** Pointer gestures shared by the finished forest and the growing forest. */
export function bindForestGestures(element, handlers) {
    const pointers = new Map();
    const captured = new Set();
    const seenEvents = new WeakSet();
    const listeners = [];
    const previousTouchAction = element.style.getPropertyValue("touch-action");
    const previousTouchPriority = element.style.getPropertyPriority("touch-action");
    element.style.setProperty("touch-action", "none");
    let disposed = false;
    let tapEligible = false;
    let travel = 0;
    let pinch = null;

    const interactive = event => {
        const target = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
        return Boolean(target?.closest?.(INTERACTIVE));
    };
    const inside = event => event.currentTarget === element
        || event.composedPath?.().includes(element) || element.contains?.(event.target);
    const prevent = event => { if (event.cancelable && !interactive(event)) event.preventDefault(); };
    const once = callback => event => {
        if (disposed || seenEvents.has(event)) return;
        seenEvents.add(event);
        callback(event);
    };
    const release = id => {
        if (!captured.delete(id)) return;
        try {
            if (!element.hasPointerCapture || element.hasPointerCapture(id)) element.releasePointerCapture?.(id);
        } catch { /* A detached element or a browser cancellation already released it. */ }
    };
    const rebase = () => {
        const pair = [...pointers.values()].slice(0, 2);
        pinch = pair.length === 2 ? {
            distance: Math.hypot(pair[1].x - pair[0].x, pair[1].y - pair[0].y),
            x: (pair[0].x + pair[1].x) / 2,
            y: (pair[0].y + pair[1].y) / 2,
        } : null;
    };
    const cancel = () => {
        tapEligible = false;
        travel = 0;
        pinch = null;
        pointers.clear();
        for (const id of [...captured]) release(id);
        handlers.onLeave?.();
    };
    const down = once(event => {
        if (interactive(event) || (event.button !== 0 && event.button !== 2)) return;
        prevent(event);
        if (pointers.has(event.pointerId)) return;
        const rotate = event.button === 2 || event.ctrlKey || event.metaKey;
        const starting = pointers.size === 0;
        if (starting) {
            tapEligible = !rotate && event.button === 0;
            travel = 0;
        } else tapEligible = false;
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, rotate });
        rebase();
        try {
            element.setPointerCapture?.(event.pointerId);
            if (element.setPointerCapture) captured.add(event.pointerId);
        } catch { /* Window listeners below still finish gestures outside the canvas. */ }
        if (starting) handlers.onStart?.();
    });
    const move = once(event => {
        const pointer = pointers.get(event.pointerId);
        if (!pointer) {
            if (!pointers.size && inside(event) && !interactive(event)
                && event.pointerType === "mouse" && event.buttons === 0) handlers.onHover?.(event);
            return;
        }
        if (interactive(event)) { cancel(); return; }
        prevent(event);
        const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        if (pointers.size >= 2) {
            tapEligible = false;
            const previous = pinch;
            rebase();
            const scale = previous.distance > 0 && pinch.distance > 0 ? pinch.distance / previous.distance : 1;
            const px = pinch.x - previous.x, py = pinch.y - previous.y;
            if (scale !== 1 || px || py) handlers.onPinch?.(scale, px, py);
        } else {
            travel += Math.hypot(dx, dy);
            if (travel > TAP_DISTANCE) tapEligible = false;
            if (dx || dy) {
                if (pointer.rotate) handlers.onRotate?.(dx, dy);
                else handlers.onPan(dx, dy);
            }
        }
    });
    const up = once(event => {
        const pointer = pointers.get(event.pointerId);
        if (!pointer) return;
        if (interactive(event)) { cancel(); return; }
        prevent(event);
        if (pointers.size === 1) {
            travel += Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y);
            if (travel > TAP_DISTANCE) tapEligible = false;
        }
        const tapped = pointers.size === 1 && tapEligible;
        // Remove before releasing capture: a resulting lostpointercapture
        // belongs to this completed pointer, not the remaining gesture.
        pointers.delete(event.pointerId);
        release(event.pointerId);
        rebase();
        if (!pointers.size) {
            tapEligible = false;
            travel = 0;
            if (tapped) handlers.onTap?.(event);
        }
    });
    const cancelled = once(event => {
        if (!pointers.has(event.pointerId)) return;
        prevent(event);
        cancel();
    });
    const leave = () => { if (!disposed) handlers.onLeave?.(); };
    const on = (target, name, listener) => {
        target.addEventListener(name, listener, { passive: false });
        listeners.push([target, name, listener]);
    };
    on(element, "pointerdown", down);
    on(element, "pointermove", move);
    on(element, "pointerup", up);
    on(element, "pointercancel", cancelled);
    on(element, "lostpointercapture", cancelled);
    on(element, "pointerleave", leave);
    const view = element.ownerDocument?.defaultView;
    if (view && view !== element) {
        on(view, "pointermove", move);
        on(view, "pointerup", up);
        on(view, "pointercancel", cancelled);
    }
    return () => {
        if (disposed) return;
        disposed = true;
        for (const [target, name, listener] of listeners) target.removeEventListener(name, listener);
        cancel();
        if (previousTouchAction) element.style.setProperty("touch-action", previousTouchAction, previousTouchPriority);
        else element.style.removeProperty("touch-action");
    };
}
