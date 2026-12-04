import assert from "node:assert/strict";
import { test } from "node:test";
import { bindForestGestures } from "../src/course/forest/vendor/forestGestures.js";

class FakeStyle {
  values = new Map();
  priorities = new Map();
  getPropertyValue(name) { return this.values.get(name) || ""; }
  getPropertyPriority(name) { return this.priorities.get(name) || ""; }
  setProperty(name, value, priority = "") { this.values.set(name, value); this.priorities.set(name, priority); }
  removeProperty(name) { this.values.delete(name); this.priorities.delete(name); }
}

class FakeElement extends EventTarget {
  style = new FakeStyle();
  ownerDocument = { defaultView: new EventTarget() };
  captures = new Set();
  released = [];
  captureThrows = false;
  closest() { return null; }
  contains(target) { return target === this; }
  setPointerCapture(id) {
    if (this.captureThrows) throw new Error("Capture unavailable");
    this.captures.add(id);
  }
  hasPointerCapture(id) { return this.captures.has(id); }
  releasePointerCapture(id) {
    this.captures.delete(id);
    this.released.push(id);
    pointer(this, "lostpointercapture", { pointerId: id });
  }
}

function pointer(target, type, fields = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const { hitTarget, ...values } = fields;
  Object.assign(event, {
    pointerId: 1, pointerType: "mouse", clientX: 0, clientY: 0,
    button: 0, buttons: type === "pointerup" ? 0 : 1,
    ctrlKey: false, metaKey: false,
  }, values);
  if (hitTarget) Object.defineProperty(event, "target", { value: hitTarget });
  target.dispatchEvent(event);
  return event;
}

function fixture() {
  const element = new FakeElement();
  const calls = { start: 0, pan: [], rotate: [], pinch: [], tap: [], hover: [], leave: 0 };
  const handlers = {
    onStart: () => calls.start++,
    onPan: (...args) => calls.pan.push(args),
    onRotate: (...args) => calls.rotate.push(args),
    onPinch: (...args) => calls.pinch.push(args),
    onTap: event => calls.tap.push(event),
    onHover: event => calls.hover.push(event),
    onLeave: () => calls.leave++,
  };
  return { element, calls, bind: () => bindForestGestures(element, handlers) };
}

test("mouse left drag reports incremental pan and never taps", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  pointer(element, "pointerdown", { clientX: 10, clientY: 20 });
  pointer(element, "pointermove", { clientX: 16, clientY: 28 });
  pointer(element, "pointermove", { clientX: 13, clientY: 32 });
  pointer(element, "pointerup", { clientX: 13, clientY: 32 });
  assert.equal(calls.start, 1);
  assert.deepEqual(calls.pan, [[6, 8], [-3, 4]]);
  assert.equal(calls.tap.length, 0);
  assert.equal(element.captures.size, 0);
  cleanup();
});

test("right, Ctrl and Meta drags rotate without turning into taps", () => {
  for (const modifiers of [{ button: 2, buttons: 2 }, { ctrlKey: true }, { metaKey: true }]) {
    const { element, calls, bind } = fixture();
    const cleanup = bind();
    pointer(element, "pointerdown", modifiers);
    pointer(element, "pointermove", { clientX: 8, clientY: -4 });
    pointer(element, "pointerup", { clientX: 8, clientY: -4 });
    pointer(element, "pointerdown", modifiers);
    pointer(element, "pointerup");
    assert.deepEqual(calls.rotate, [[8, -4]]);
    assert.equal(calls.pan.length, 0);
    assert.equal(calls.tap.length, 0);
    cleanup();
  }
});

test("touch tap fires exactly once on pointerup despite preventDefault", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  pointer(element, "pointerdown", { pointerType: "touch", clientX: 40, clientY: 50 });
  const up = pointer(element, "pointerup", { pointerType: "touch", clientX: 42, clientY: 51 });
  element.dispatchEvent(new Event("click"));
  assert.ok(up.defaultPrevented);
  assert.deepEqual(calls.tap, [up]);
  assert.equal(calls.start, 1);
  cleanup();
});

test("cumulative movement cancels a tap even after returning to the origin", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  pointer(element, "pointerdown");
  pointer(element, "pointermove", { clientX: 4 });
  pointer(element, "pointermove", { clientX: 0 });
  pointer(element, "pointerup");
  assert.equal(calls.tap.length, 0);
  // A final coordinate change can also exceed the threshold without a move event.
  pointer(element, "pointerdown");
  pointer(element, "pointerup", { clientX: 5.1 });
  assert.equal(calls.tap.length, 0);
  pointer(element, "pointerdown");
  pointer(element, "pointerup", { clientX: 5 });
  assert.equal(calls.tap.length, 1);
  cleanup();
});

test("pinch reports distance ratio and midpoint movement, then rebases to one finger", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 1 });
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 2, clientX: 10 });
  pointer(element, "pointermove", { pointerType: "touch", pointerId: 2, clientX: 20 });
  assert.deepEqual(calls.pinch, [[2, 5, 0]]);
  pointer(element, "pointerup", { pointerType: "touch", pointerId: 2, clientX: 20 });
  pointer(element, "pointermove", { pointerType: "touch", pointerId: 1, clientX: 3, clientY: 4 });
  assert.deepEqual(calls.pan, [[3, 4]]);
  pointer(element, "pointerup", { pointerType: "touch", pointerId: 1, clientX: 3, clientY: 4 });
  assert.equal(calls.tap.length, 0);
  assert.equal(calls.start, 1);
  cleanup();
});

test("third finger replacement rebases the active pair without scale jumps", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 1 });
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 2, clientX: 10 });
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 3, clientX: 100 });
  pointer(element, "pointermove", { pointerType: "touch", pointerId: 3, clientX: 150 });
  assert.equal(calls.pinch.length, 0);
  pointer(element, "pointerup", { pointerType: "touch", pointerId: 1 });
  pointer(element, "pointermove", { pointerType: "touch", pointerId: 3, clientX: 164 });
  assert.deepEqual(calls.pinch, [[1.1, 7, 0]]);
  pointer(element, "pointerup", { pointerType: "touch", pointerId: 3, clientX: 164 });
  pointer(element, "pointermove", { pointerType: "touch", pointerId: 2, clientX: 13 });
  assert.deepEqual(calls.pan, [[3, 0]]);
  pointer(element, "pointerup", { pointerType: "touch", pointerId: 2, clientX: 13 });
  assert.equal(calls.tap.length, 0);
  cleanup();
});

for (const type of ["pointercancel", "lostpointercapture"]) {
  test(`${type} cancels all fingers, releases capture and permits a fresh gesture`, () => {
    const { element, calls, bind } = fixture();
    const cleanup = bind();
    pointer(element, "pointerdown", { pointerType: "touch", pointerId: 1 });
    pointer(element, "pointerdown", { pointerType: "touch", pointerId: 2, clientX: 10 });
    pointer(element, type, { pointerType: "touch", pointerId: 1 });
    assert.equal(element.captures.size, 0);
    assert.equal(calls.leave, 1);
    pointer(element, "pointermove", { pointerType: "touch", pointerId: 2, clientX: 30 });
    pointer(element, "pointerup", { pointerType: "touch", pointerId: 2, clientX: 30 });
    assert.equal(calls.pan.length + calls.pinch.length + calls.tap.length, 0);
    pointer(element, "pointerdown", { pointerType: "touch", pointerId: 2, clientX: 30 });
    pointer(element, "pointerup", { pointerType: "touch", pointerId: 2, clientX: 30 });
    assert.equal(calls.tap.length, 1);
    assert.equal(calls.start, 2);
    cleanup();
  });
}

test("interactive descendants and unsupported mouse buttons are untouched", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  for (const tag of ["button", "input", "a", "select", "textarea"]) {
    const control = { closest: selector => selector.split(", ").includes(tag) ? control : null };
    const text = { nodeType: 3, parentElement: control };
    for (const hitTarget of [control, text]) {
      const down = pointer(element, "pointerdown", { hitTarget });
      const move = pointer(element, "pointermove", { hitTarget, clientX: 15 });
      const up = pointer(element, "pointerup", { hitTarget, clientX: 15 });
      assert.ok(!down.defaultPrevented && !move.defaultPrevented && !up.defaultPrevented);
    }
  }
  for (const button of [1, 3, 4]) {
    assert.equal(pointer(element, "pointerdown", { button }).defaultPrevented, false);
  }
  assert.equal(calls.start + calls.pan.length + calls.tap.length, 0);
  cleanup();
});

test("only an unpressed mouse hovers, and window bubbling does not duplicate it", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  const hover = pointer(element, "pointermove", { buttons: 0 });
  element.ownerDocument.defaultView.dispatchEvent(hover);
  pointer(element, "pointermove", { buttons: 1 });
  pointer(element, "pointermove", { pointerType: "touch", buttons: 0 });
  pointer(element, "pointermove", { pointerType: "pen", buttons: 0 });
  pointer(element.ownerDocument.defaultView, "pointermove", { buttons: 0 });
  assert.deepEqual(calls.hover, [hover]);
  assert.equal(hover.defaultPrevented, false);
  pointer(element, "pointerleave");
  assert.equal(calls.leave, 1);
  cleanup();
});

test("failed capture still pans and finishes outside the element", () => {
  const { element, calls, bind } = fixture();
  element.captureThrows = true;
  const cleanup = bind();
  pointer(element, "pointerdown");
  pointer(element.ownerDocument.defaultView, "pointermove", { clientX: 12, clientY: 8 });
  pointer(element.ownerDocument.defaultView, "pointerup", { clientX: 12, clientY: 8 });
  assert.deepEqual(calls.pan, [[12, 8]]);
  assert.equal(calls.tap.length, 0);
  pointer(element, "pointerdown");
  pointer(element, "pointerup");
  assert.equal(calls.tap.length, 1);
  cleanup();
});

test("coincident pinch points never produce an invalid scale", () => {
  const { element, calls, bind } = fixture();
  const cleanup = bind();
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 1 });
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 2 });
  pointer(element, "pointermove", { pointerType: "touch", pointerId: 2, clientX: 10 });
  pointer(element, "pointermove", { pointerType: "touch", pointerId: 2, clientX: 20 });
  assert.deepEqual(calls.pinch, [[1, 5, 0], [2, 5, 0]]);
  cleanup();
});

test("cleanup releases every capture and restores the original inline touch-action", () => {
  const { element, calls, bind } = fixture();
  element.style.setProperty("touch-action", "pan-y", "important");
  const cleanup = bind();
  assert.equal(element.style.getPropertyValue("touch-action"), "none");
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 1 });
  pointer(element, "pointerdown", { pointerType: "touch", pointerId: 2, clientX: 10 });
  cleanup();
  cleanup();
  assert.deepEqual(element.released, [1, 2]);
  assert.equal(element.style.getPropertyValue("touch-action"), "pan-y");
  assert.equal(element.style.getPropertyPriority("touch-action"), "important");
  assert.equal(calls.leave, 1);
  const before = structuredClone(calls);
  pointer(element, "pointerdown");
  pointer(element, "pointermove", { clientX: 10 });
  pointer(element.ownerDocument.defaultView, "pointerup");
  assert.deepEqual(calls, before);
});

test("cleanup removes an originally absent touch-action instead of adding a value", () => {
  const { element, bind } = fixture();
  bind()();
  assert.equal(element.style.values.has("touch-action"), false);
});
