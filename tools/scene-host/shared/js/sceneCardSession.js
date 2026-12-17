import { compileAuthoring, formatAuthoring, isSceneDocument, createSceneDocument } from "threejson/document";
import { createRuntimeSceneSession, createSceneOperationService, defaultSceneOperationRegistry, captureSceneSession, executeSceneSessionCommands, diffSceneDocuments, applySceneSessionTextureAssignment } from "threejson/session";
import { captureSceneCardPreview } from "./sceneViewportPool.js";
import { sceneHostGeometryCompiler } from "./sceneGeometryCompiler.js";
import { createHostPreviewPerformance } from "./previewPerformancePolicy.js";
import { loadWithScenePreview } from "./sceneLoadingPreview.js";

// Route serialized history without parsing/copying every dormant dense scene.
// Only a root-level key counts; a label, nested scene or quoted example cannot
// accidentally activate the optional media stack. Invalid JSON fails on use.
function isCompositionInput(input) {
  if (typeof input !== "string") return input?.documentType === "composition";
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === '"') {
      const start = i;
      while (++i < input.length) { if (input[i] === "\\") i++; else if (input[i] === '"') break; }
      if (depth === 1 && input.slice(start, i + 1) === '"documentType"') {
        return /^\s*:\s*"composition"\s*[,}]/.test(input.slice(i + 1));
      }
    }
  }
  return false;
}

/** Framework-independent document ownership and serialized, cancellable card operations. */
export function createSceneCardSession(options = {}) {
  let card = createSceneOnlyCardSession(options), kind = "scene", disposed = false, renderSequence = 0;
  return new Proxy({}, { get(_target, property) {
    if (property === "dispose") return () => { disposed = true; card.dispose(); };
    if (property === "render") return async (input, settings = {}) => {
      if (disposed) throw new DOMException("Scene card disposed.", "AbortError");
      const sequence = ++renderSequence;
      const composition = isCompositionInput(input);
      const next = composition ? "composition" : "scene";
      if (next !== kind) {
        const factory = composition ? (await import("./mediaCardSession.js")).createMediaCardSession : createSceneOnlyCardSession;
        if (disposed || sequence !== renderSequence) throw new DOMException("Scene card render superseded.", "AbortError");
        card.dispose(); card = factory(options); kind = next;
      }
      return card.render(input, settings);
    };
    const value = card[property]; return typeof value === "function" ? value.bind(card) : value;
  } });
}

function createSceneOnlyCardSession(options = {}) {
  let session = null, queue = Promise.resolve(), active = null, disposed = false;
  let renderOptions = {}, loadController = null, preview = null, playback = null;
  let unsubscribeDiagnostics = null;
  const previewMode = () => options.getPreviewPerformance?.() ?? options.previewPerformance;
  let performancePolicy;
  let deferredInput, deferredDocument = null;
  const compileInput = (value) => compileAuthoring(typeof value === "string" ? JSON.parse(value) : value);
  const getDocument = () => session?.document || (deferredInput === undefined ? null : (deferredDocument ||= compileInput(deferredInput)));
  const pool = options.viewportPool, poolKey = {};
  const assertOpen = () => { if (disposed) throw new DOMException("Scene card disposed.", "AbortError"); };
  const notifyDocument = () => options.onDocumentChanged?.(captureSceneSession(session));
  const enqueue = (callback) => {
    const task = queue.then(() => { assertOpen(); return callback(); });
    queue = task.catch(() => {}); return task;
  };
  const publishState = () => options.onViewportStateChanged?.({ dormant: !session?.runtime, preview });
  const suspend = () => enqueue(() => {
    if (session?.runtime) {
      playback = session.capturePlayback();
      preview = (options.capturePreview || captureSceneCardPreview)(session.runtime, session.runtime.renderer?.domElement) || preview;
      session.suspendRuntime();
    }
    publishState();
  });
  const unregister = pool?.register(poolKey, suspend);
  const runLive = (callback) => pool
    ? pool.run(poolKey, () => enqueue(callback), options.getViewportLimit?.() ?? options.maxActiveViewports)
    : enqueue(callback);
  const activate = async (settings = {}) => {
    await initializeDeferredSession(settings);
    if (session && !session.runtime) { await options.beforePrepare?.(settings); await session.prepare({ signal: settings.signal }); }
    publishState(); return session?.runtime || null;
  };
  const driverOptions = {
    geometryCompiler: sceneHostGeometryCompiler,
    ...options,
    createRuntime: async (document, runtimeOptions) => {
      const configuration = options.getRuntimeOptions?.(renderOptions) || {};
      await options.ensureCapabilities?.(document);
      runtimeOptions.signal?.throwIfAborted();
      const create = options.createRuntime || (await import("threejson")).createJsonScene;
      performancePolicy = createHostPreviewPerformance(previewMode() ?? configuration.previewPerformance ?? runtimeOptions.previewPerformance ?? "full", {
        ...options.previewPolicyOptions,
        onChange: event => { options.previewPolicyOptions?.onChange?.(event); options.onPreviewPerformanceChanged?.(event.mode); }
      });
      const load = { executionMode: "interactive", ...runtimeOptions, ...configuration, previewPerformance: performancePolicy, canvas: runtimeOptions.canvas, signal: runtimeOptions.signal };
      if (!session?.runtime && load.executionMode === "interactive" &&
          options.earlyRenderWhileLoading !== false && load.earlyRenderWhileLoading === true) {
        return loadWithScenePreview(opts => create(document, opts), load);
      }
      return create(document, load);
    },
    onRuntimeChanged: (next, previous) => {
      unsubscribeDiagnostics?.(); unsubscribeDiagnostics = null;
      if (next) {
        const store = next.runtimeContext?.diagnostics;
        if (store) unsubscribeDiagnostics = store.subscribe((items) => options.onDiagnosticsChanged?.(items));
        else options.onDiagnosticsChanged?.([]);
      }
      if (next && playback?.camera) {
        next.camera?.position.fromArray(playback.camera.position);
        next.camera?.quaternion.fromArray(playback.camera.quaternion);
        if (next.camera) { next.camera.zoom = playback.camera.zoom; next.camera.updateProjectionMatrix(); }
        if (playback.target) next.controls?.target?.fromArray(playback.target);
        next.controls?.update?.(); playback = null;
      }
      options.onRuntimeChanged?.(next, previous);
      options.onPreviewPerformanceChanged?.(next ? performancePolicy?.mode || next.renderLoop?.previewPerformance?.mode || "full" : null);
      // During initial creation session is not assigned yet; use the committed runtime.
      options.onViewportStateChanged?.({ dormant: !next, preview });
    }
  };
  async function initializeDeferredSession(settings = {}) {
    if (session || deferredInput === undefined) return;
    settings.signal?.throwIfAborted();
    const next = await createRuntimeSceneSession(getDocument(), { ...driverOptions, deferInitial: true });
    if (disposed || settings.signal?.aborted) { next.dispose(); assertOpen(); settings.signal.throwIfAborted(); }
    session = next; deferredInput = undefined; deferredDocument = null;
    session.subscribe(notifyDocument); notifyDocument();
  }
  return {
    get runtime() { return session?.runtime || null; },
    get session() { return session; },
    get document() { return getDocument(); },
    render(input, settings = {}) {
      // Immutable history strings need no parse/normalization until activation, editing
      // or explicit export. Capture object inputs now so queued work remains independent.
      const captured = settings.defer === true
        ? (typeof input === "string" ? input : isSceneDocument(input)
          ? createSceneDocument(input.root, { revision: input.revision, sourceFormat: input.sourceFormat }) : structuredClone(input)) : compileInput(input);
      loadController?.abort(new DOMException("Replaced by a newer card render.", "AbortError"));
      const controller = new AbortController(); loadController = controller;
      return (settings.defer === true ? enqueue : runLive)(async () => {
        controller.signal.throwIfAborted(); active = controller; renderOptions = { ...settings };
        const abort = () => controller.abort(settings.signal.reason);
        if (settings.signal?.aborted) abort(); else settings.signal?.addEventListener("abort", abort, { once: true });
        try {
          if (settings.defer !== true) await options.beforePrepare?.(settings);
          controller.signal.throwIfAborted(); assertOpen();
          if (!session && settings.defer === true) {
            deferredInput = captured; deferredDocument = null; publishState(); return null;
          }
          const document = compileInput(captured);
          if (!session) {
            session = await createRuntimeSceneSession(document, { ...driverOptions, signal: controller.signal, deferInitial: settings.defer === true });
            deferredInput = undefined; deferredDocument = null;
            session.subscribe(notifyDocument); notifyDocument();
          } else {
            const operations = diffSceneDocuments(session.document, document);
            if (operations.length) await session.dispatch({ operations, baseRevision: session.revision, signal: controller.signal, label: settings.label });
            if (settings.defer !== true && (!session.runtime || settings.force === true)) await session.prepare({ signal: controller.signal });
          }
          publishState();
          return session.runtime;
        } finally {
          settings.signal?.removeEventListener("abort", abort);
          if (active === controller) active = null;
          if (loadController === controller) loadController = null;
        }
      });
    },
    execute(commands, settings = {}) {
      const captured = structuredClone(commands);
      const batch = Array.isArray(captured) ? captured : [captured];
      const documentOnly = typeof captured !== "string" && batch.every((command) => {
        const spec = defaultSceneOperationRegistry.getSpec(command.op);
        return spec?.category === "read" && !spec.requirements.length && command.args?.state !== "runtime" && !(command.args?.state === "evaluated" && getDocument()?.root.design?.relations?.length);
      });
      if (documentOnly) return enqueue(async () => {
        await initializeDeferredSession(settings);
        if (!session) throw new Error("Scene document is not ready.");
        return executeSceneSessionCommands(session, captured, settings);
      });
      return runLive(async () => {
        await activate(settings);
        if (!session?.runtime) return { ok: false, sceneMutated: false, results: [], error: "Scene preview runtime is not ready." };
        return executeSceneSessionCommands(session, captured, settings);
      });
    },
    discover() { return enqueue(async () => { await initializeDeferredSession({}); if (!session) throw new Error("Scene document is not ready."); return createSceneOperationService({ session }).discover(); }); },
    preflight(commands, settings = {}) { return enqueue(async () => { await initializeDeferredSession(settings); if (!session) throw new Error("Scene document is not ready."); return executeSceneSessionCommands(session, commands, { ...settings, preflight: true }); }); },
    update(input, settings = {}) {
      const document = compileInput(input);
      return enqueue(async () => {
        await initializeDeferredSession(settings);
        if (!session) throw new Error("Scene preview runtime is not ready.");
        await session.dispatch({ operations: diffSceneDocuments(session.document, document), baseRevision: settings.baseRevision ?? session.revision, signal: settings.signal, label: settings.label || "Update scene document" });
        return captureSceneSession(session);
      });
    },
    applyTextureAssignment(assignment, settings = {}) {
      return runLive(async () => {
        await activate(settings);
        if (!session?.runtime) throw new Error("Scene preview runtime is not ready.");
        return applySceneSessionTextureAssignment(session, assignment, settings);
      });
    },
    export() { const document = getDocument(); return document ? formatAuthoring(document) : null; },
    suspend() { return pool ? pool.suspend(poolKey) : suspend(); },
    resume(settings = {}) { return runLive(() => activate(settings)); },
    withRuntime(callback, settings = {}) { return runLive(async () => { const runtime = await activate(settings); if (!runtime) throw new Error("Scene preview runtime is not ready."); return callback(runtime); }); },
    setViewportLimit(value) { return pool?.setLimit(value); },
    get preview() { return preview; },
    dispose() {
      if (disposed) return; disposed = true;
      active?.abort(new DOMException("Scene card disposed.", "AbortError"));
      loadController?.abort(new DOMException("Scene card disposed.", "AbortError"));
      unregister?.();
      unsubscribeDiagnostics?.(); unsubscribeDiagnostics = null;
      session?.dispose(); session = null; deferredInput = undefined; deferredDocument = null;
    }
  };
}

/** Native and React hosts share the same staging-canvas lifecycle. */
export function createSceneCardViewport(mount, options = {}) {
  if (!mount) throw new Error("Scene card viewport mount is not available.");
  const canvas = document.createElement("canvas");
  canvas.className = "sceneCardCanvas";
  const rect = mount.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width || 320)), height = Math.max(1, Math.round(rect.height || 180));
  Object.assign(canvas.style, { position: "absolute", inset: "0", width: `${width}px`, height: `${height}px`, visibility: "hidden", pointerEvents: "none" });
  canvas.width = width; canvas.height = height; mount.appendChild(canvas);
  return {
    canvas,
    options: { viewportSize: { width, height }, earlyRenderWhileLoading: options.earlyRenderWhileLoading !== false },
    commit(runtime) {
      canvas.style.visibility = "visible"; canvas.style.pointerEvents = "auto";
      options.onCanvasChanged?.(canvas); runtime.resize?.({ width, height }); runtime.renderOnce?.();
    },
    rollback(previous) { options.onCanvasChanged?.(previous?.renderer?.domElement || null); },
    dispose() { canvas.remove(); }
  };
}
