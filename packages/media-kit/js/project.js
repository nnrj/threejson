import { attachSceneTimeline, getActiveClips, getTimelineDuration, compileTimelineTracks } from "threejson/timeline";
import { openMediaDocument } from "./documents.js";
import { drawMediaCaptions, getCompositeAlphas } from "./captions.js";
import { createMediaTransitions } from "./transitions.js";
import { resolveAssetUrl } from "threejson/assets";
import { isMediaSource, mediaAssetOf, laneEnabled, itemEnabled } from "./editing.js";
import { createMediaAssetRenderer, drawMediaAsset } from "./mediaSources.js";
import { resolvePreviewBudget } from "threejson/visual-quality";

const makeCanvas = (options) => options.createCanvas?.() || globalThis.document?.createElement("canvas");
const dimensions = (value, label) => { if (!Number.isInteger(value) || value <= 0) throw new RangeError(`${label} must be a positive integer.`); return value; };

/** One deterministic frame producer shared by still, GIF and video output. */
export async function createMediaProject(input, options = {}) {
  const previewOptions = options.previewPerformance ?? options.runtimeOptions?.previewPerformance;
  const previewPerformance = typeof previewOptions?.getBudget === "function" ? "limited" : resolvePreviewBudget(previewOptions).mode;
  const source = await openMediaDocument(input, options), document = source.document;
  const width = dimensions(options.width ?? document.output?.width ?? 1920, "width"), height = dimensions(options.height ?? document.output?.height ?? 1080, "height");
  const canvas = options.canvas || makeCanvas(options);
  if (!canvas) { source.dispose(); throw new Error("A canvas or browser canvas factory is required."); }
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d", { alpha: options.alpha === true, willReadFrequently: options.readPixels === true });
  if (!context) { source.dispose(); throw new Error("Canvas 2D compositor is unavailable."); }
  const timeline = document.timeline || {}, composition = document.documentType === "composition";
  const overlayTimeline = structuredClone(timeline);
  if (composition && (timeline.tracks || []).some(t => !t.target.startsWith("$caption:") && !t.target.startsWith("$audio:"))) { source.dispose(); throw new Error("Composition tracks address $caption:id or $audio:id; camera and effects belong to individual shot timelines."); }
  let overlayTracks;
  try { overlayTracks = composition ? compileTimelineTracks({ scene: { traverse() {} } }, (overlayTimeline.tracks || []).filter(t => t.target.startsWith("$caption:")), { timeline: overlayTimeline }) : null; }
  catch (error) { source.dispose(); throw error; }
  const duration = options.duration ?? options.end ?? getTimelineDuration(timeline);
  const instances = new Map(), sceneCache = new Map(), renderers = new Map();
  const resolveAsset = async (owner, url, request = {}) => {
    const resolved = await owner.resolveAsset(url);
    const settings = options.runtimeOptions || {}, kind = request.kind === "texture" ? "image" : request.kind;
    const runtimeUrl = resolveAssetUrl(resolved, settings.assetGateway ?? settings.resourceProxy, { ...request, kind });
    const resolver = kind === "image" && typeof settings.resolveRuntimeUrl === "function" ? settings.resolveRuntimeUrl : settings.resolveResourceUrl;
    return typeof resolver === "function" ? resolver(resolved, { ...request, kind, runtimeUrl }) : runtimeUrl;
  };
  let disposed = false, renderQueue = Promise.resolve();
  const transitions = createMediaTransitions(() => makeCanvas(options), width, height);
  async function sceneFor(clip) {
    const key = typeof clip.source === "string" ? clip.source : clip.id;
    if (!sceneCache.has(key)) sceneCache.set(key, composition ? await source.loadScene(clip.source) : document);
    return sceneCache.get(key);
  }
  // Only an actual caller cancellation is an AbortError at the media boundary.
  // Internal resource disposal must not look like a successful user cancellation.
  const clipError = (error, clip) => options.signal?.aborted || options.runtimeOptions?.signal?.aborted || error?.clipId ? error : Object.assign(
    new Error(`Clip "${clip.id}": ${error?.message || error}`, { cause: error }),
    { code: typeof error?.code === "string" ? error.code : "MEDIA_CLIP_FAILED", clipId: clip.id }
  );
  async function instantiate(clip) {
    try { return await materializeClip(clip); }
    catch (error) { throw clipError(error, clip); }
  }
  async function materializeClip(clip) {
    if (composition && isMediaSource(clip.source)) {
      const asset = mediaAssetOf(document, clip);
      const media = await createMediaAssetRenderer(asset, { ...options, width, height, fit: clip.fit, resolveAsset: (url, request) => resolveAsset(source, url, request) });
      if (disposed) { media.dispose(); throw new Error("Media project has been disposed."); }
      const result = { media }; instances.set(clip.id, result); return result;
    }
    const scene = await sceneFor(clip);
    if (scene.documentType === "composition") throw new Error("Nested composition needs flattening before playback; use scene clips.");
    const owner = source.ownerOf(scene), descriptor = await owner.materialize(scene);
    // Legacy scene audio may be triggered by load events/autoplay. Offline output
    // has a single explicit mixer; never let a hidden renderer play to speakers.
    const mute = (value) => { if (!value || typeof value !== "object") return; if (value.objType === "audio" || value.audioType) value.autoplay = false; if (Array.isArray(value.audioList)) value.audioList.forEach((item) => { item.autoplay = false; }); for (const child of Object.values(value)) if (typeof child === "object") mute(child); };
    mute(descriptor);
    const backend = descriptor.sceneConfig?.renderer?.backend || "webgl";
    const poolKey = JSON.stringify({ renderer: descriptor.sceneConfig?.renderer || {}, backend });
    const pooled = renderers.get(poolKey);
    const sceneCanvas = pooled?.domElement || makeCanvas(options);
    sceneCanvas.width = width; sceneCanvas.height = height;
    descriptor.sceneConfig ??= {};
    if (options.alpha === true) descriptor.sceneConfig.renderer = { ...descriptor.sceneConfig.renderer, alpha: true };
    descriptor.sceneConfig.controls = { enabled: false, type: "none" };
    descriptor.sceneConfig.renderLoop = { ...descriptor.sceneConfig.renderLoop, autoResize: false, firstAutoResize: false, autoStart: false, updateAnimations: false };
    descriptor.sceneConfig.intro = { enabled: false };
    const factory = options.createScene || (await import("threejson/runtime")).createJsonScene;
    const runtime = await factory(descriptor, {
      ...options.runtimeOptions, canvas: sceneCanvas, viewportSize: { width, height }, timeline: false,
      executionMode: options.executionMode === "export" ? "export" : "playback",
      previewPerformance: previewOptions,
      signal: options.signal ?? options.runtimeOptions?.signal,
      audioPlaybackPolicy: { paused: true, masterVolume: 0 },
      renderer: backend === "webgl" ? pooled : undefined, ownsRenderer: !pooled || backend !== "webgl",
      // Keep archive/child bases and host proxy/cache policy in a single chain.
      resolveRuntimeUrl: undefined, resolveResourceUrl: (url, context) => resolveAsset(owner, url, context),
      assetsBase: owner.baseUrl ? new URL(".", owner.baseUrl).href : options.runtimeOptions?.assetsBase
    });
    try {
    options.signal?.throwIfAborted();
    if (disposed) throw new DOMException("Media project has been disposed.", "AbortError");
    runtime.stop?.();
    runtime.renderer.setPixelRatio(1); runtime.renderer.setSize(width, height, false);
    runtime.composer?.setPixelRatio?.(1); runtime.composer?.setSize?.(width, height);
    await attachSceneTimeline(runtime, { ...scene.timeline, duration: Math.max(scene.timeline?.duration || 0, (clip.sourceStart || 0) + clip.duration * (clip.rate ?? 1)) }, { autoPlay: false, signal: options.signal });
    options.signal?.throwIfAborted();
    if (disposed) throw new DOMException("Media project has been disposed.", "AbortError");
    if (runtime.setRendererOwnership) {
      runtime.setRendererOwnership(false);
      if (!pooled || backend !== "webgl") renderers.set(backend === "webgl" ? poolKey : clip.id, runtime.renderer);
    }
    const result = { runtime, scene };
    instances.set(clip.id, result);
    return result;
    } catch (error) { runtime.dispose(); throw error; }
  }
  const drawCaptions = (items, time, output = document.output) => drawMediaCaptions(context, items, time, { width, height, duration, output });
  async function renderFrame(time) {
      if (disposed) throw new Error("Media project has been disposed.");
      options.signal?.throwIfAborted();
      if (!Number.isFinite(time) || time < 0) throw new RangeError("Render time must be finite and nonnegative.");
      const clips = composition ? getActiveClips(timeline, time).filter(c => laneEnabled(timeline, c)).sort((a, b) => (timeline.lanes?.findIndex(l => l.id === a.laneId) ?? -1) - (timeline.lanes?.findIndex(l => l.id === b.laneId) ?? -1)) : [{ id: "$scene", source: document, sourceTime: time, duration: Math.max(duration, time), opacity: 1 }];
      const active = new Set(clips.map((clip) => clip.id));
      const next = composition && options.preloadNext !== false ? (timeline.clips || []).filter(c => laneEnabled(timeline, c) && (c.start || 0) > time && c.start - time <= (options.preloadSeconds ?? 2)).sort((a, b) => a.start - b.start)[0] : null;
      for (const [id, instance] of instances) if (!active.has(id) && id !== next?.id) { (instance.runtime || instance.media).dispose(); instances.delete(id); }
      context.clearRect(0, 0, width, height);
      if (options.alpha !== true) { context.fillStyle = document.output?.background || "#000000"; context.fillRect(0, 0, width, height); }
      const alphas = getCompositeAlphas(clips);
      for (const [index, clip] of clips.entries()) {
        const instance = instances.get(clip.id) || await instantiate(clip);
        if (instance.media) {
          const frame = await instance.media.frame(clip.sourceTime);
          context.save(); context.globalAlpha = alphas[index] * (timeline.clips.find(c => c.id === clip.id)?.opacity ?? 1);
          if (clip.transitionIn && clip.localTime < clip.transitionIn.duration) {
            const layer = transitions.layer(), ctx = layer.getContext("2d"); ctx.clearRect(0, 0, width, height); drawMediaAsset(ctx, frame, width, height, clip.fit); transitions.draw(context, layer, clip);
          } else drawMediaAsset(context, frame, width, height, clip.fit);
          context.restore(); continue;
        }
        try { await instance.runtime.timeline.renderAt(clip.sourceTime); }
        catch (error) { throw clipError(error, clip); }
        options.signal?.throwIfAborted();
        if (instance.runtime.renderer.getContext?.().isContextLost?.()) throw Object.assign(new Error("Rendering context was lost."), { code: "MEDIA_CONTEXT_LOST" });
        context.save(); context.globalAlpha = alphas[index] * (timeline.clips?.find(c => c.id === clip.id)?.opacity ?? 1);
        if (clip.transitionIn && clip.localTime < clip.transitionIn.duration) {
          const layer = transitions.layer(), layerContext = layer.getContext("2d");
          layerContext.clearRect(0, 0, width, height); layerContext.drawImage(instance.runtime.renderer.domElement, 0, 0, width, height);
          drawMediaCaptions(layerContext, instance.runtime.timeline.timeline.captions, clip.sourceTime, { width, height, duration, output: instance.scene.output });
          transitions.draw(context, layer, clip);
        } else {
          context.drawImage(instance.runtime.renderer.domElement, 0, 0, width, height);
          drawCaptions(instance.runtime.timeline.timeline.captions, clip.sourceTime, instance.scene.output);
        }
        context.restore();
      }
      if (composition) { overlayTracks.restore(); overlayTracks.evaluate(time); drawCaptions(overlayTimeline.captions.filter(c => itemEnabled(timeline, c)), time); }
      // Await one nearby shot ahead of the cut, including font layout/textures.
      // No unbounded background jobs or one permanent context per storyboard item.
      if (next && !instances.has(next.id)) await instantiate(next);
      // Reuse compatible renderers across adjacent clips, but do not retain one
      // GPU context per distinct historical configuration for the entire film.
      const usedRenderers = new Set([...instances.values()].map(instance => instance.runtime?.renderer));
      for (const [key, renderer] of renderers) if (!usedRenderers.has(renderer)) {
        renderer.dispose(); renderer.forceContextLoss?.(); renderers.delete(key);
      }
      return canvas;
  }
  const api = {
    canvas, document, duration, width, height, previewPerformance, resolveAsset: (url, context) => resolveAsset(source, url, context),
    /** Read-only authoring diagnostics for the currently materialized shots, not playback state. */
    async observeCurrentFrame(options = {}) {
      const { observeSceneRuntime } = await import("threejson/visual-quality");
      return [...instances].filter(([, entry]) => entry.runtime).map(([clipId, entry]) => ({ clipId, ...observeSceneRuntime(entry.runtime, options) }));
    },
    get resourceDiagnostics() {
      return [...instances].flatMap(([clipId, { runtime }]) => (runtime?.runtimeContext?.resourceDiagnostics || []).map(entry => ({ ...entry, clipId })));
    },
    renderAt(time) {
      const task = renderQueue.then(() => renderFrame(time));
      renderQueue = task.catch(() => {}); return task;
    },
    async getAudioClips() {
      const audioTracks = (value, id) => (value.tracks || []).filter(t => t.enabled !== false && t.target === `$audio:${id}`);
      const clips = [...(timeline.audio || []), ...(options.audioClips || [])].filter(clip => itemEnabled(timeline, clip)).map((clip) => ({ ...clip, automation: { tracks: audioTracks(timeline, clip.id) } }));
      if (composition) for (const clip of timeline.clips || []) {
        if (!laneEnabled(timeline, clip) || isMediaSource(clip.source)) continue;
        const scene = await sceneFor(clip), rate = clip.rate ?? 1, sourceStart = clip.sourceStart || 0;
        for (const audio of scene.timeline?.audio || []) {
          if (audio.enabled === false) continue;
          const sourceEnd = sourceStart + clip.duration * rate;
          const audioStart = audio.start || 0, audioEnd = audio.duration === undefined ? sourceEnd : audioStart + audio.duration;
          const begin = Math.max(sourceStart, audioStart), end = Math.min(sourceEnd, audioEnd);
          if (end > begin) clips.push({ ...audio, url: audio.url ? await source.ownerOf(scene).resolveAsset(audio.url) : undefined, id: `${clip.id}/${audio.id}`, start: (clip.start || 0) + (begin-sourceStart)/rate, duration: (end-begin)/rate, sourceStart: (audio.sourceStart || 0)+(begin-audioStart)*(audio.rate??1), rate: rate*(audio.rate??1), fadeIn: (audio.fadeIn || 0)/rate, fadeOut: (audio.fadeOut || 0)/rate,
            automation: { tracks: audioTracks(scene.timeline || {}, audio.id), start: clip.start || 0, sourceStart, rate },
            ...(audio.ducking ? { ducking: { ...audio.ducking, targets: audio.ducking.targets?.map(id => `${clip.id}/${id}`) } } : {}) });
        }
      }
      return clips;
    },
    dispose() {
      if (disposed) return; disposed = true;
      for (const instance of instances.values()) (instance.runtime || instance.media).dispose(); instances.clear();
      for (const renderer of new Set(renderers.values())) { renderer.dispose(); renderer.forceContextLoss?.(); } renderers.clear();
      source.dispose(); sceneCache.clear(); transitions.dispose();
    }
  };
  return api;
}
