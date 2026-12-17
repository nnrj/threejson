import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startStaticServer } from "../scene-host/desktop/static-server.mjs";

// Exercise the actual editor with a local import map. No CDN, AI, or live assets.
const root = new URL("../../", import.meta.url);
const editor = "/tools/scene-host/editor/index.html";
const html = (await readFile(new URL(editor.slice(1), root), "utf8"))
  .replace(/<script type="importmap">([\s\S]+?)<\/script>/, (_, json) => {
    const map = JSON.parse(json);
    Object.assign(map.imports, {
      three: "/node_modules/three/build/three.module.js",
      "three/examples/jsm/": "/node_modules/three/examples/jsm/",
      "three/addons/": "/node_modules/three/examples/jsm/",
      "three-viewport-gizmo": "/node_modules/three-viewport-gizmo/dist/three-viewport-gizmo.js",
      "three-bvh-csg": "/node_modules/three-bvh-csg/src/index.js",
      "three-mesh-bvh": "/node_modules/three-mesh-bvh/src/index.js",
      "@tweenjs/tween.js": "/node_modules/@tweenjs/tween.js/dist/tween.esm.js",
      fflate: "/node_modules/fflate/esm/browser.js",
      "html2canvas-pro": "/node_modules/html2canvas-pro/dist/html2canvas-pro.esm.js"
    });
    return '<script type="importmap">' + JSON.stringify(map) + "</script>";
  });

const { server, port } = await startStaticServer(fileURLToPath(root));
const origin = "http://127.0.0.1:" + port;
let browser;
async function openEditor({ early = true, missingPanel = false, timeline = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 960, height: 620 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || (missingPanel && url.pathname.includes("html2canvas-pro"))) return route.abort();
    if (/\/(media-kit|audio-kit)\//.test(url.pathname) || (!timeline && url.pathname.includes("/timeline/"))) {
      errors.push("Unexpected import: " + url.pathname);
    }
    if (url.pathname === editor) return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    return route.continue();
  });
  if (!early) await page.addInitScript(() => {
    localStorage.setItem("sceneEditor_settings_v1", JSON.stringify({ render: { earlyRenderWhileLoading: false } }));
  });
  await page.goto(origin + editor);
  await page.waitForFunction(() => window.sceneEditor?.ingestScenePayloadFromParsedJson);
  return { page, errors };
}

async function measure(input, early = true) {
  const { page, errors } = await openEditor({ early });
  try {
    const result = await page.evaluate(async data => {
      const { Scene } = await import("three");
      const draws = [], start = performance.now();
      const original = Scene.prototype.onAfterRender;
      Scene.prototype.onAfterRender = function (renderer, ...args) {
        const canvas = renderer.domElement;
        if (renderer.info.render.calls && canvas.parentElement?.id === "canvasWrap" &&
            getComputedStyle(canvas).visibility === "visible") {
          draws.push({ scene: this, ms: Math.round(performance.now() - start), count: this.children.length,
            staging: canvas.hasAttribute("data-loading-preview"), interactive: canvas.style.pointerEvents !== "none" });
        }
        return original.call(this, renderer, ...args);
      };
      try {
        const ok = await sceneEditor.ingestScenePayloadFromParsedJson(data, "test", { runtimeFlags: {} });
        const total = Math.round(performance.now() - start);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const frames = draws.filter(frame => frame.scene === sceneEditor.scene());
        const preview = frames.filter(frame => frame.staging);
        return { ok, first: frames[0]?.ms, total, stages: new Set(frames.map(frame => frame.count)).size,
          partial: preview.some(frame => frame.count < frames.at(-1).count), prematureInput: preview.some(frame => frame.interactive),
          committed: frames.some(frame => !frame.staging), preview: preview.length };
      } finally { Scene.prototype.onAfterRender = original; }
    }, input);
    console.log(result);
    assert.deepEqual(errors, []);
    assert.ok(result.ok && result.committed);
    assert.equal(result.prematureInput, false);
    assert.equal(result.partial, early);
    if (!early) assert.equal(result.preview, 0);
  } finally { await page.close(); }
}

async function checkLateTexture() {
  const { page, errors } = await openEditor({ timeline: true });
  const release = Promise.withResolvers();
  try {
    await page.route("**/wood_floor.webp", async route => {
      await release.promise;
      await route.continue();
    });
    const requested = page.waitForRequest("**/wood_floor.webp", { timeout: 5000 });
    const loading = page.evaluate(async () => {
      const { createJsonScene } = await import("/core/handler/sceneLoadHandler.js");
      const canvas = document.createElement("canvas");
      const runtime = await createJsonScene({
        sceneConfig: { renderLoop: { scheduleMode: "demand", lowFps: true, fps: 12 }, controls: { type: "none" }, camera: { position: { x: 0, y: 0, z: 4 } } },
        objectList: [{ objType: "box", threeJsonId: "one", material: {
          type: "basic", textureUrl: "/assets/textures/building/floor/wood_floor.webp"
        } }],
        timeline: { version: 1, duration: 1, tracks: [] }
      }, { canvas, executionMode: "interactive", timelineAutoPlay: false });
      const mesh = runtime.scene.children.find(object => object.isMesh);
      window.draws = [];
      runtime.scene.onAfterRender = () => window.draws.push(!!mesh.material.map?.image);
      runtime.start();
      window.testRuntime = runtime;
    });
    await Promise.all([requested, loading, page.waitForFunction(() =>
      window.draws?.length && window.testRuntime.renderLoop.getAnimationFrameId() === null, null, { timeout: 5000 })]);
    assert.deepEqual(await page.evaluate(() => window.draws), [false]);
    release.resolve();
    await page.waitForFunction(() => window.draws.includes(true), null, { timeout: 5000 });
    await page.evaluate(() => window.testRuntime.dispose());
    assert.deepEqual(errors, []);
  } finally { release.resolve(); await page.close(); }
}

async function checkPanelFallbackAndRollback() {
  const { page, errors } = await openEditor({ missingPanel: true });
  try {
    const result = await page.evaluate(async () => {
      const source = "<strong>机房温度</strong>";
      const load = required => sceneEditor.ingestScenePayloadFromParsedJson({
        objectList: [
          { objType: "box", threeJsonId: "room" },
          { objType: "infoPanel", threeJsonId: "label", type: "html", text: source, required }
        ]
      }, "panel", { runtimeFlags: {} });
      const ok = await load(false);
      const previous = sceneEditor.scene(), canvas = sceneEditor.renderer()?.domElement;
      const panel = previous?.children.find(child => child.userData.objJson?.threeJsonId === "label");
      const preserved = panel?.userData.objJson.text === source;
      const warning = document.body.textContent.includes("INFO_PANEL_RESOURCE_FAILED");
      const required = await load(true);
      return {
        ok, preserved, warning, required,
        restored: previous === sceneEditor.scene() && canvas === document.getElementById("canvasContainer"),
        leaked: document.querySelectorAll("#canvasWrap > canvas:not(#canvasContainer), [id^=tempCanvasParent]").length
      };
    });
    assert.deepEqual(result, { ok: true, preserved: true, warning: true, required: false, restored: true, leaked: 0 });
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

try {
  browser = await chromium.launch({
    executablePath: process.env.THREEJSON_BROWSER || (process.platform === "win32" ? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" : undefined),
    headless: true, args: ["--enable-unsafe-swiftshader"]
  });
  for (const name of ["roomShow", "portShow"]) {
    console.log(name);
    await measure(JSON.parse(await readFile(new URL("assets/json/" + name + ".json", root), "utf8")));
  }
  const boxes = {
    sceneConfig: { camera: { position: { x: 0, y: 0, z: 20 } }, deployScheduler: { enabled: true, maxJobsPerFrame: 4 } },
    objectList: Array.from({ length: 48 }, (_, i) => ({
      objType: "box", threeJsonId: "b" + i, position: { x: i % 8 - 4, y: Math.floor(i / 8) - 3, z: 0 }
    }))
  };
  for (const early of [true, false]) {
    console.log("earlyRenderWhileLoading", early);
    await measure(boxes, early);
  }
  await checkLateTexture();
  await checkPanelFallbackAndRollback();
  console.log("Editor loading checks passed.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
