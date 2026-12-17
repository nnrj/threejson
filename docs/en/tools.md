[中文](../zh/tools.md) | [English](./tools.md)

# ThreeJSON tools and host applications

[Caller guide](./README.md) | [JSON format](./json-format.md) (core contract) | [Tools README](../../tools/README.md)

This document describes **host applications** built on ThreeJSON core (scene editor, player, demo pages) and **`sysConfig`** conventions. Core callers only need [`json-format.md`](./json-format.md) and [`api.md`](./api.md); this does not replace core docs.

Done: the scene editor/player have moved from single root-level files to the modular [`tools/scene-host/`](../../tools/scene-host/) rebuild (contracts unchanged); scene-host is now the recommended entry point. The old single-file pages were relocated to [`tools/old_version/`](../../tools/old_version/) as a read-only archive.

### scene-host application dependency boundary

`editor/`, `player/`, `shower/`, and `threebox/` are independent host applications. They must not directly import, dynamically import, or load JS/CSS from another application's directory. Stable common code belongs in `tools/scene-host/shared/`; otherwise each application keeps its own implementation. The shared layer must not reverse-import application internals.

`scene-host/shared/` is private to applications inside `scene-host`. Independent hosts such as `room-show.html` and `port-show.html` must use public core/domain APIs and implement host-specific interaction locally. Navigating to another application or exchanging scenes through an explicit message protocol is integration, not permission to call its internal methods. These constraints are guarded by [`tests/architectureDependencies.test.mjs`](../../tests/architectureDependencies.test.mjs).

### ThreeBox AI scene composition

Floors, ground planes, display stages and extra pedestals are optional content, not required scene/video scaffolding. Depicted interiors, roads and terrain can need a real surface; explicit requests remain supported. Isolated objects, product renders, scientific diagrams, particle/text effects, data graphics and videos without a ground-based environment default to no extra floor. Preserve structural bases belonging to the subject itself, such as a lamp's foot or a building's own floor.

Planning, generation, image references, command/JSON edits and review share `core/ai/sceneCompositionPolicy.js`. Local hints no longer match `ground` inside `background` or treat a negative floor request as an addition. Missing floors alone do not trigger corrective generation; checks for undersized authored floors and overlapping equipment remain.

This is not a runtime hide/delete filter: existing JSON, history and the editor's manual new-scene defaults remain unchanged. Refinement must not restore a surface the user removed merely to make a scene look complete. `tests/sceneCompositionPolicy.test.mjs` covers this contract with a mocked provider; it is not a live model-quality evaluation.

## Ecosystem overview

| Component | Path | Notes |
|-----------|------|-------|
| Scene editor | [`tools/scene-host/editor/index.html`](../../tools/scene-host/editor/index.html) | Edit, save, AI, command layer |
| Scene player | [`tools/scene-host/player/index.html`](../../tools/scene-host/player/index.html) | Playlists, inspection tours |
| Old version archive (read-only) | [`tools/old_version/`](../../tools/old_version/) | Retired; kept for historical reference |
| Editor commands | [`tools/common/editor-single/command/`](../../tools/common/editor-single/command/) | `editor.*` commands for the archived HTML host; scene-host copies the same implementation into `editor/lib/` |
| Business demos | [`room-show.html`](../../room-show.html), [`port-show.html`](../../port-show.html), etc. | Machine room / port dashboards |
| External agent / MCP | [`tools/threejson-agent/`](../../tools/threejson-agent/README.md), [`mcp-cursor.md`](./mcp-cursor.md) | Does not depend on page `sysConfig` |

## `sceneConfig` vs `sysConfig`

| | `sceneConfig` | `sysConfig` |
|---|---------------|-------------|
| Layer | Inside scene JSON (`payload.sceneConfig`) | Inline object per HTML page |
| Read by core? | **Yes** (`normalizeScenePayload` → `createJsonScene`) | **No** |
| Persistence | Saved/exported with scene | Session-level; `jsonData` is in-memory full payload |

### Merge contract (when tools load a scene)

For **portable** settings (any canvas host can use):

1. **`sceneConfig` is the contract superset** — third parties can rely on JSON alone.
2. **`sysConfig` mirrors a subset** — runtime values after settings sync; **do not delete** existing fields.
3. **Priority**:

```
Explicit sceneConfig / JSON fields
  → (when missing) sysConfig / editorSettings / playerSettings
  → createJsonScene options / runtimeDefaults / engine defaults
```

4. **Viewport integration**: `canvasWidth` / `canvasHeight` may live in JSON; tools track container size in `sysConfig` and inject **only when JSON omits them**. At runtime `autoResize: true` follows canvas DOM size (tool `windowResize` also calls `renderLoop.resize`).

Implementation: `buildEditorRuntimeConfig` / `buildPlayerRuntimeConfig` ([`tools/scene-host/shared/js/`](../../tools/scene-host/shared/js/); the archived [`tools/old_version/`](../../tools/old_version/) pages have inline copies of the same functions).

**Canonical `objectList` only** (no top-level `sceneConfig`): do not inject a `sceneConfig` object; pass render settings via **`createJsonScene` options**.

### Settings vs JSON: A / B / C (priority semantics)

| Type | Behavior | Examples |
|------|----------|----------|
| **A. Fallback** | JSON wins when present | antialias, FPS, `controls.autoRotate` (label: “may be overridden by scene JSON”) |
| **B. Load policy** | `createJsonScene` options | `autoFillLights`, `autoFitCamera` (auto/off/prompt) |
| **C. Explicit override** | Separate checkbox + hint | `deployAutoFitOverrideExplicitCamera`, `overrideSceneRenderLoop` (overrides JSON fps/lowFps) |

`earlyRenderWhileLoading` is a host setting (default on). On first open the editor paints a non-interactive preview as batches arrive, without starting playback or postprocessing. Replacements keep the previous scene visible until commit. Turning off the preview does not change persisted JSON. The player can still start its render loop during loading.

- First previews pass a fallback `defaultDeployScheduler` to `createJsonScene`. Explicit `sceneConfig.deployScheduler` wins, including `mode: "immediate"` and `enabled: false`. Intermediate frames appear only if loading spans frames.
- `executionMode` is a runtime option, not a document field. The editor and ordinary scene cards use `"interactive"`: timeline targets are still validated, but the loader does not wait for all textures. Demand views redraw as maps arrive. Failed HTML/image panels can fall back to text unless marked `required: true`. Ordinary external models can leave an empty group only when explicitly marked `required: false`. Diagnostics and source descriptors are preserved.
- `"playback"` and `"export"` await resource readiness. Export does not autoplay. With `timeline: false` the host owns timeline attachment and readiness checks, as in media-kit. Omitting the mode preserves existing behavior. Static 3D scenes require no video modules.

Local regression: run `node tools/dev/verify-scene-loading.mjs` from the repository root with project dependencies and a browser installed. Set `THREEJSON_BROWSER` to override the Chromium executable.

Do not add a “replace JSON” checkbox for every `sceneConfig` field. Future category toggles: [`lab/sysconfig-sceneconfig-settings-memo.md`](../../lab/sysconfig-sceneconfig-settings-memo.md) (**not implemented in this release**).

### Config ownership: A / B / C (config semantics)

> To avoid confusion with the previous table’s priority A/B/C, this table defines **where config belongs**: JSON vs load policy vs host session.

| Class | Name | When it applies | Typical carrier | Should persist in scene JSON by default? |
|-------|------|-----------------|-----------------|------------------------------------------|
| **A** | Deploy/render chain | `normalizeScenePayload` → `createJsonScene` | `sceneConfig.*` | **Yes** |
| **B** | Load policy | `createJsonScene(payload, options)` | `editorSettings` / `playerSettings` → options | **No** (unless author writes `runtimeDefaults`) |
| **C** | Host session / methods | Page runtime | `sysConfig`, DOM events, `renderLoop.resize()` | **No** |

#### Two commonly confused items

| Item | Class | Notes |
|------|-------|-------|
| `sceneConfig.helpers.grid/axes` | A | In-scene `GridHelper`/`AxesHelper`; savable |
| `editorSettings.editing.showGridHelper` (editor-only grid) | C | Editor reference grid; not scene content; not in JSON |

#### `canvasWidth` / `canvasHeight` boundary

- As JSON/`sceneConfig` fields: **initial viewport hint** (A).
- At runtime: size follows `autoResize` + host resize path (C).
- Scenes need not always write `canvasWidth/Height`; host container may supply defaults.

### Tool-only (`sysConfig`)

Not required in `sceneConfig`: `jsonData`, `sceneLocked`, `dragLocked`, `meshObjects`, `meshList`, `initFlags`, `callFlags`, `progressFlag`, `clickHighLightFlag`, `optimizeJson`, etc.

### `sysConfig.jsonData` and save

- Editor `sceneToJson` merge base is `sysConfig.jsonData` (see [`api.md`](./api.md)).
- Persistence details: [`lab/scene-canonical-collect-roadmap.md`](../../lab/scene-canonical-collect-roadmap.md).

## Editor / player highlights

- **Settings storage**: editor `localStorage` + [`assets/json/other/scene-editor/setting.json`](../../assets/json/other/scene-editor/setting.json) template; player similar.
- **Load pipeline**: `sysConfig.jsonData` → `build*ScenePayload()` → `createJsonScene`.
- **Scene management UI**: reads/writes `payload.sceneConfig` (including `helpers.grid/axes.visible`, `controls.autoRotate`, etc.); “apply to canvas” triggers reload.

## Related documents

| Document | Notes |
|----------|-------|
| [`editor-selection.md`](./editor-selection.md) | Outline vs post-process highlight |
| [`json-templates/README.md`](../../json-templates/README.md) | Hand-authored scene templates |
| [`demos.md`](./demos.md) | Demo index |
| [`tutorial.md`](./tutorial.md) | Lessons t05-03 / t05-04 |
| [`tools/common/editor-single/README.md`](../../tools/common/editor-single/README.md) | `editor.*` command wiring |
| [`lab/sysConfig-vs-sceneConfig-assessment.md`](../../lab/sysConfig-vs-sceneConfig-assessment.md) | Full assessment and field map |

## Boundary with core docs

- **Scene semantics** (camera, lights, background, helpers, deployScheduler) → write `sceneConfig`; see [`json-format.md`](./json-format.md).
- **Page UI** (alarm lists, sidebar toggles, etc.) → not in scene JSON; see [`lab/standard-json-shape-proposal.md`](../../lab/standard-json-shape-proposal.md) §10b.
