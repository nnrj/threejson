import test from "node:test";
import assert from "node:assert/strict";
import { Texture } from "three";
import { createJsonScene } from "../core/handler/sceneLoadHandler.js";
import { normalizeScenePayload } from "../core/handler/sceneFriendlyNormalizer.js";
import { registerTextureReadiness } from "../core/resource/textureRequest.js";
import { createDeploySchedulerStore, resolveDeploySchedulerConfig } from "../core/runtime/deployScheduler.js";
import { prepareTimelineResources } from "../core/timeline/playback.js";

const boxes = () => Array.from({ length: 6 }, (_, i) => ({
  objType: "box", threeJsonId: "box" + i, geometry: { width: 1, height: 1, depth: 1 }
}));
const scheduler = { enabled: true, policy: "frameBudget", maxJobsPerFrame: 2, maxFrameMs: 1000 };

test("both scene formats preserve scheduler settings without sharing mutable state", () => {
  for (const body of [{ objectList: boxes() }, { worldInfo: { boxModelList: boxes() } }]) {
    const normalized = normalizeScenePayload({ sceneConfig: { deployScheduler: scheduler }, ...body });
    assert.deepEqual(normalized.sceneConfig.deployScheduler, scheduler);
    assert.notEqual(normalized.sceneConfig.deployScheduler, scheduler);
  }
});

test("scheduled creation yields partial batches and respects explicit immediate mode", async t => {
  let frames = 0;
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = callback => setImmediate(() => { frames++; callback(); });
  t.after(() => {
    if (original) globalThis.requestAnimationFrame = original;
    else delete globalThis.requestAnimationFrame;
  });
  for (const explicit of [scheduler, undefined, { mode: "immediate" }]) {
    const sceneConfig = explicit ? { deployScheduler: explicit } : {};
    const starts = [];
    frames = 0;
    const runtime = await createJsonScene({ sceneConfig, objectList: boxes() }, {
      defaultDeployScheduler: scheduler,
      onObjectBeforeCreate() { starts.push(frames); }
    });
    try {
      assert.equal(runtime.scene.children.filter(o => o.isMesh).length, 6);
      assert.equal(frames, explicit?.mode === "immediate" ? 0 : 2);
      assert.deepEqual(starts, frames ? [0, 0, 1, 1, 2, 2] : [0, 0, 0, 0, 0, 0]);
      assert.deepEqual(runtime.normalizedPayload.sceneConfig?.deployScheduler, explicit);
    } finally { runtime.dispose(); }
  }
});

test("aborting during scheduled deployment stops the remaining jobs", async () => {
  const controller = new AbortController();
  let jobs = 0;
  await assert.rejects(createJsonScene({ sceneConfig: { deployScheduler: scheduler }, objectList: boxes() }, {
    signal: controller.signal,
    onDeployProgress() { controller.abort(); },
    onObjectBeforeCreate() { jobs++; }
  }), { name: "AbortError" });
  assert.equal(jobs, 1);
});

test("aborting while a model is waiting to retry cancels the delay", { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const scheduler = createDeploySchedulerStore();
  const config = resolveDeploySchedulerConfig({ deployScheduler: { enabled: true, retry: { maxAttempts: 2, backoffMs: 10000 } } });
  let attempts = 0;
  const job = { phase: 3, kind: "async", run() {
    attempts++;
    setImmediate(() => controller.abort());
    throw new Error("unavailable");
  } };
  await assert.rejects(scheduler.runDeployJobsScheduled([job], config, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(attempts, 1);
});

test("offline export respects the scene without waiting for display frames or autoplaying", async t => {
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => { throw new Error("No display frame during export"); };
  t.after(() => {
    if (original) globalThis.requestAnimationFrame = original;
    else delete globalThis.requestAnimationFrame;
  });
  const runtime = await createJsonScene({
    sceneConfig: { deployScheduler: scheduler }, objectList: boxes(), timeline: { duration: 2, tracks: [] }
  }, { executionMode: "export", timelineAutoPlay: true });
  try {
    assert.equal(runtime.scene.children.filter(o => o.isMesh).length, 6);
    assert.equal(runtime.timeline.playing, false);
  } finally { runtime.dispose(); }
});

test("interactive timelines bind immediately, but strict playback and export still await textures", async () => {
  for (const [executionMode, strict] of [["interactive"], ["interactive", true], ["playback"], ["export"], []]) {
    const texture = new Texture();
    const pending = Promise.withResolvers();
    registerTextureReadiness(texture, pending.promise);
    const ready = Promise.withResolvers();
    const loading = createJsonScene({
      objectList: boxes(),
      timeline: { version: 1, duration: 2, tracks: [
        { id: "move", target: "box0", property: "position.x", keyframes: [{ time: 0, value: 3 }, { time: 2, value: 7 }] }
      ] }
    }, {
      executionMode, strict, timelineAutoPlay: false,
      onSceneReady({ runtime }) { runtime.scene.background = texture; ready.resolve(); }
    });
    await Promise.race([ready.promise, loading]);
    const early = await Promise.race([loading.then(() => true), new Promise(resolve => setImmediate(resolve, false))]);
    pending.resolve();
    const runtime = await loading;
    try {
      assert.equal(early, executionMode === "interactive" && !strict);
      runtime.timeline.seek(1);
      assert.equal(runtime.scene.children.find(o => o.isMesh).position.x, 5);
      await prepareTimelineResources(runtime);
    } finally { runtime.dispose(); texture.dispose(); }
  }
});

test("interactive loading does not suppress invalid timeline targets", async () => {
  await assert.rejects(createJsonScene({ objectList: boxes(), timeline: { tracks: [
    { id: "missing", target: "absent", property: "position.x", keyframes: [{ time: 0, value: 1 }] }
  ] } }, { executionMode: "interactive" }), /target not found/i);
});

test("only optional model acquisition failures degrade, after retries, without losing the record", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
  const model = { objType: "externalmodel", threeJsonId: "decor", modelPath: "https://example.invalid/decor.obj", required: false };
  const input = {
    sceneConfig: { deployScheduler: { enabled: true, retry: { maxAttempts: 1, backoffMs: 1 } } },
    objectList: [...boxes(), model]
  };
  const runtime = await createJsonScene(input, { executionMode: "interactive" });
  try {
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(runtime.scene.children.filter(o => o.isMesh).length, 6);
    const missing = runtime.scene.children.find(o => o.userData.objJson?.threeJsonId === "decor");
    assert.equal(missing.userData.objJson.modelPath, model.modelPath);
    assert.ok(runtime.runtimeContext.resourceDiagnostics.some(d => d.code === "MODEL_RESOURCE_FAILED"));
    await assert.rejects(prepareTimelineResources(runtime), { code: "TIMELINE_RESOURCE_FAILED" });
  } finally { runtime.dispose(); }
  for (const options of [{}, { executionMode: "interactive", strict: true }, { executionMode: "export" }]) {
    await assert.rejects(createJsonScene({ objectList: [model] }, options), /404/);
  }
  await assert.rejects(createJsonScene({ objectList: [{ ...model, required: true }] }, { executionMode: "interactive" }), /404/);
});
