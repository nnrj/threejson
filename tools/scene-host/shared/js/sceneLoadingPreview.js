/**
 * Paint only when a batch has changed the staging scene. The canvas remains
 * non-interactive; its owner still commits or rolls back the whole runtime.
 * Never install the unfinished scene as the host's active scene or start clocks.
 */
export async function loadWithScenePreview(create, options) {
  const { canvas, signal, onDeployProgress } = options;
  if (!canvas?.style || typeof requestAnimationFrame !== "function") return create(options);
  let frame = null, stopped = false;
  const stop = () => {
    stopped = true;
    if (frame !== null) cancelAnimationFrame(frame);
    canvas.removeAttribute("data-loading-preview");
  };
  const abort = () => { stop(); canvas.style.visibility = "hidden"; };
  signal?.throwIfAborted();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    return await create({
      ...options,
      // Let elapsed work, not a small fixed object count, set the pace for
      // cheap primitives. Retain a ceiling even on coarse browser clocks.
      defaultDeployScheduler: options.defaultDeployScheduler ?? {
        mode: "scheduled", policy: "frameBudget", maxFrameMs: 8, maxJobsPerFrame: 128
      },
      onDeployProgress(ctx) {
        if (stopped || signal?.aborted) return;
        onDeployProgress?.(ctx);
        if (stopped || frame !== null || !ctx.runtime?.renderer) return;
        const { renderer, scene, camera } = ctx.runtime;
        frame = requestAnimationFrame(() => {
          frame = null;
          if (stopped || signal?.aborted || !canvas.isConnected) return;
          // Composer passes and editor overlays are built only after deployment.
          // Draw raw geometry once without advancing animations or controls.
          try {
            canvas.style.visibility = "visible";
            canvas.setAttribute("data-loading-preview", "");
            renderer.render(scene, camera);
          } catch (error) {
            abort();
            console.warn("Staging preview unavailable; waiting for scene completion.", error);
          }
        });
      }
    });
  } catch (error) {
    canvas.style.visibility = "hidden";
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    stop();
  }
}
