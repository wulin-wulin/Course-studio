import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const frontendRoot = fileURLToPath(new URL("../", import.meta.url));
let resolveAssets;

before(async () => {
  const { outputFiles } = await build({
    absWorkingDir: frontendRoot,
    entryPoints: ["src/course/forest/textbookReadingAssets.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  const module = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
  resolveAssets = module.resolveTextbookReadingAssets;
});

async function readPoint(courseId, pointId) {
  const path = new URL(`../../../course-data/courses/${courseId}/points/${pointId}.json`, import.meta.url);
  return JSON.parse(await readFile(path, "utf8"));
}

function fromCourse(point, includeSupport) {
  const { blocks, learningAssets } = point.content;
  return resolveAssets({
    blocks,
    visibleBlocks: includeSupport ? blocks : blocks.filter((block) => !block.depth || block.depth === "core"),
    contentAssets: learningAssets,
    pointAnimationType: point.animationType,
    pointAnimationSuggestion: point.animationSuggestion,
    includeSupport,
  });
}

function mounted(result) {
  return [...result.byAnchor.values()].flat().concat(result.unanchored);
}

const chen = "textbook-bbdfe073b9625d250fd4a199-c29c7a35";
const cheng = "textbook-f9eec9a4ce4065a58c3a9f53-06b9e136";

test("legacy point animation remains separate from assessment on both published course formats", async () => {
  for (const [course, pointId, runtime, anchor] of [
    [chen, "point-1-2", "reactLoop", "textbook-react-loop"],
    [cheng, "point-2-5", "literatureCardVerification", "tb-verification-in-skill"],
  ]) {
    const point = await readPoint(course, pointId);
    const check = point.content.learningAssets[0];
    const result = fromCourse(point, true);
    const animation = result.byAnchor.get(anchor).find((asset) => asset.animationType === runtime);

    assert.equal(result.hasAnimation, true);
    assert.equal(mounted(result).filter((asset) => asset.animationType === runtime).length, 1);
    assert.equal(animation.fallback.markdown, point.animationSuggestion);
    assert.deepEqual(result.byAnchor.get(check.anchorBlockId), [check]);
    assert.ok(check.fallback.markdown);
  }
});

test("core reading keeps the assessment when its original support block is hidden", async () => {
  const point = await readPoint(chen, "point-3-4");
  const check = point.content.learningAssets[0];
  assert.equal(point.content.blocks.find((block) => block.id === check.anchorBlockId).depth, "support");

  const result = fromCourse(point, false);
  assert.equal(result.byAnchor.has(check.anchorBlockId), false);
  assert.equal(mounted(result).filter((asset) => asset.id === check.id).length, 1);
  const [demo, checkAfterDemo] = result.byAnchor.get("textbook-pipeline");
  assert.equal(demo.animationType, "resourcePipeline");
  assert.deepEqual(checkAfterDemo, check);
});

test("explicit animation and its metadata take precedence over a matching point runtime", () => {
  const mechanism = { id: "mechanism", kind: "mechanism", markdown: "Walkthrough" };
  const placeholder = { id: "placeholder", type: "animation", anchorBlockId: mechanism.id };
  const explicit = {
    id: "authored-demo", type: "animation", anchorBlockId: mechanism.id,
    title: "Curated demo", animationType: "demo", config: { preset: "trace" },
    fallback: { markdown: "Preview" },
  };
  const result = resolveAssets({
    blocks: [mechanism], visibleBlocks: [mechanism],
    contentAssets: [placeholder, explicit],
    pointAssets: [
      { ...explicit, title: "Older duplicate" },
      { ...explicit, id: "second-copy" },
    ],
    pointAnimationType: "demo", includeSupport: true,
  });

  assert.deepEqual(result.byAnchor.get(mechanism.id), [placeholder, explicit]);
  assert.equal(result.hasAnimation, true);
});

test("core activity stays in the original module when an equally close block is elsewhere", () => {
  const before = { id: "prior", kind: "mechanism", moduleId: "prior-module", markdown: "Before" };
  const hidden = { id: "support", kind: "explanation", moduleId: "main-module", depth: "support", markdown: "Details" };
  const after = { id: "main", kind: "example", moduleId: "main-module", markdown: "Example" };
  const check = { id: "check", type: "formative-check", anchorBlockId: hidden.id, depth: "core" };
  const supportAsset = { ...check, id: "further-reading", depth: "support" };

  const result = resolveAssets({
    blocks: [before, hidden, after], visibleBlocks: [before, after],
    contentAssets: [check, supportAsset], pointAnimationType: "none", includeSupport: false,
  });
  assert.deepEqual([...result.byAnchor], [[after.id, [check]]]);
  assert.deepEqual(result.unanchored, []);
  assert.equal(result.hasAnimation, false);
});

test("a missing reading anchor preserves the activity fallback and separates its legacy animation", () => {
  const asset = {
    id: "check", type: "formative-check", anchorBlockId: "removed", animationType: "trace",
    title: "Apply the trace", fallback: { markdown: "Answer the original activity." },
  };
  const result = resolveAssets({
    blocks: [], visibleBlocks: [], contentAssets: [asset], pointAnimationType: "trace",
    pointAnimationSuggestion: "Describe the interaction.", includeSupport: true,
  });
  const { animationType, ...activity } = asset;
  assert.equal(result.unanchored[0].animationType, animationType);
  assert.equal(result.unanchored[0].fallback.markdown, "Describe the interaction.");
  assert.deepEqual(result.unanchored[1], activity);
});

test("explicit core animation wins the same runtime in both reading depths", () => {
  const mechanism = { id: "mechanism", kind: "mechanism", markdown: "Walkthrough" };
  const support = {
    id: "support-demo", type: "animation", anchorBlockId: mechanism.id,
    animationType: "demo", title: "Extended walkthrough", depth: "support",
  };
  const core = { ...support, id: "core-demo", title: "Core walkthrough", depth: "core" };
  const options = {
    blocks: [mechanism], visibleBlocks: [mechanism], contentAssets: [support, core], pointAnimationType: "demo",
  };

  for (const includeSupport of [true, false]) {
    const result = resolveAssets({ ...options, includeSupport });
    assert.deepEqual(result.byAnchor.get(mechanism.id), [core]);
    assert.equal(result.hasAnimation, true);
  }
});
