import assert from "node:assert/strict";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

let loadCourseCatalogPath;
before(async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../src/course/catalogNavigation.ts", import.meta.url))],
    bundle: true, platform: "node", format: "esm", target: "node20", write: false,
  });
  ({ loadCourseCatalogPath } = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  ));
});

test("a course returns to its own subject group without relying on browser history", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/courses/catalog");
    assert.equal(options.cache, "no-store");
    return Response.json({ catalog: { groups: [
      { id: "math", course_ids: ["calculus"] },
      { id: "computer-science", course_ids: ["data-structures", "ai"] },
    ] } });
  });
  assert.equal(await loadCourseCatalogPath("data-structures"), "/catalog/groups/computer-science");
  assert.equal(await loadCourseCatalogPath("calculus"), "/catalog/groups/math");
});

test("return destinations use the current assignment and encode the group ID", async (t) => {
  let groupId = "old-group";
  t.mock.method(globalThis, "fetch", async () => Response.json({
    catalog: { groups: [{ id: groupId, course_ids: ["ai"] }] },
  }));
  assert.equal(await loadCourseCatalogPath("ai"), "/catalog/groups/old-group");
  groupId = "人工智能 / 基础";
  assert.equal(await loadCourseCatalogPath("ai"), `/catalog/groups/${encodeURIComponent(groupId)}`);
});

test("unassigned courses and unusable catalogues retain a safe home destination", async (t) => {
  for (const payload of [
    null, {}, { catalog: { groups: null } },
    { catalog: { groups: [null, { id: "", course_ids: ["ai"] }, { id: "math", course_ids: ["calculus"] }] } },
  ]) {
    const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json(payload));
    assert.equal(await loadCourseCatalogPath("ai"), "/");
    fetchMock.mock.restore();
  }
});

test("catalogue service failures do not prevent a course from opening", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.equal(await loadCourseCatalogPath("ai"), "/");
  fetchMock.mock.mockImplementation(async () => { throw new Error("offline"); });
  assert.equal(await loadCourseCatalogPath("ai"), "/");
  fetchMock.mock.mockImplementation(async () => new Response("not JSON"));
  assert.equal(await loadCourseCatalogPath("ai"), "/");
});
