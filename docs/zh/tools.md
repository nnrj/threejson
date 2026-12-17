[中文](./tools.md) | [English](../en/tools.md)

# ThreeJSON 工具与宿主应用

[调用者手册目录](./README.md) | [JSON 配置手册](./json-format.md)（core 契约） | [外置工具链 README](../../tools/README.md)

本文描述**基于 ThreeJSON core 的宿主应用**（场景编辑器、播放器、演示页等）与 **`sysConfig`** 的约定。Core 调用者只需阅读 [`json-format.md`](./json-format.md) 与 [`api.md`](./api.md)；本文不替代 core 文档。

场景编辑器 / 播放器已完成从根目录单文件到 [`tools/scene-host/`](../../tools/scene-host/) 的模块化拆分重构（契约不变），**scene-host 现为默认推荐入口**；旧版单文件已迁移至 [`tools/old_version/`](../../tools/old_version/) 作只读归档。

## scene-host（正式版）

[`tools/scene-host/`](../../tools/scene-host/) 是旧版 [`tools/old_version/scene-editor.html`](../../tools/old_version/scene-editor.html)、[`tools/old_version/scene-player.html`](../../tools/old_version/scene-player.html) 的**模块化拆分重构**，从旧版复制逻辑后整理，与旧版**代码不耦合**（不 import 旧版 HTML 与 [`tools/common/editor-single/`](../../tools/common/editor-single/)）。

| 入口 | 路径 | 状态 |
|------|------|------|
| 编辑器 | [`tools/scene-host/editor/index.html`](../../tools/scene-host/editor/index.html) | **稳定版（当前推荐）** |
| 播放器 | [`tools/scene-host/player/index.html`](../../tools/scene-host/player/index.html) | **稳定版（当前推荐）** |
| Desktop | [`tools/scene-host/desktop/README.md`](../../tools/scene-host/desktop/README.md) | `npm run start:editor` / `start:player` |
| 说明 | [`tools/scene-host/README.md`](../../tools/scene-host/README.md) | — |
| 旧版归档（只读对照） | [`tools/old_version/`](../../tools/old_version/) | 已退役，不再作为默认推荐 |

scene-host 与旧版归档 **共用** settings / localStorage / 播放列表等存储（同 key、同 `setting.json` 路径），便于历史数据延续与对照排查。

### scene-host 应用依赖边界

`editor/`、`player/`、`shower/`、`threebox/` 是相互独立的宿主应用：禁止直接 import、动态 import 或加载另一个应用目录内的 JS/CSS。确属公共能力时放入 `tools/scene-host/shared/`；不能形成稳定公共契约时，各应用分别实现。`shared/` 也不得反向依赖任一应用内部模块。

`scene-host/shared/` 仅服务 `scene-host` 内部应用。`room-show.html`、`port-show.html` 等独立宿主不得引用它，应直接依赖 core/domains 的公开能力，并在应用内实现自身专有交互。页面间导航和基于明确消息协议的场景传递不等同于源码依赖，但不得借此调用另一个应用的内部方法。

上述约束由 [`tests/architectureDependencies.test.mjs`](../../tests/architectureDependencies.test.mjs) 自动检查。

### ThreeBox 的 AI 场景构图

地板、地面、展示台和额外底座是按需内容，不是场景或视频的必需脚手架。房间内部、道路、地形等确实需要地面的环境，以及用户明确要求的地面，仍应生成；独立物体、产品展示、科学示意、粒子/文字特效、统计图形及无地面环境的视频，默认不额外加地板。物体本身的结构底座（如灯座、建筑自身的楼板）应保留。

规划、生成、看图生成、命令/JSON 调整和审查共用 `core/ai/sceneCompositionPolicy.js`。关键词提示不再把 `background` 误认为 `ground`，也不把“不要地板”转成新增地板要求。无地板本身不触发补地板审查；已有地面的尺寸和设备间重叠仍可检查。

这不是渲染时隐藏/删除地面的开关：已有 JSON、历史场景和手动新建编辑器场景的默认设置不受影响。用户要求删除后，后续细化不应以“完善场景”为由重新添加。回归测试见 `tests/sceneCompositionPolicy.test.mjs`；其中供应商调用为本地模拟，不等同于实际模型的生成质量评测。

## 生态概览

| 组件 | 路径 | 说明 |
|------|------|------|
| 编辑器 / 播放器（**scene-host**） | [`tools/scene-host/`](../../tools/scene-host/README.md) | 通用场景编辑、保存、AI、命令层；**当前稳定版** |
| 编辑器 / 播放器（旧版归档） | [`tools/old_version/`](../../tools/old_version/) | 已退役，只读对照 |
| 编辑器命令层 | [`tools/common/editor-single/command/`](../../tools/common/editor-single/command/) | `editor.*` 命令，供旧版归档 HTML 接入；scene-host 复制同等实现到 `editor/lib/` |
| 业务演示 | [`room-show.html`](../../room-show.html)、[`port-show.html`](../../port-show.html) 等 | 机房/港口等业务大屏 |
| 外置 Agent / MCP | [`tools/threejson-agent/`](../../tools/threejson-agent/README.md)、[`docs/mcp-cursor.md`](./mcp-cursor.md) | 不依赖页面 `sysConfig` |

## `sceneConfig` 与 `sysConfig`

| | `sceneConfig` | `sysConfig` |
|---|---------------|-------------|
| 层级 | 场景 JSON 内（`payload.sceneConfig`） | 各 HTML 页内联对象 |
| core 是否读取 | **是**（`normalizeScenePayload` → `createJsonScene`） | **否** |
| 持久化 | 随场景保存/导出 | 会话级；`jsonData` 为内存中的完整场景包 |

### 合并契约（工具加载场景时）

对**可通用**配置（任何带 canvas 的宿主都能用）：

1. **`sceneConfig` 为契约超集** — 第三方只读 JSON 即可。
2. **`sysConfig` 镜像子集** — 提供 settings 同步后的运行时值；**不删除**已有字段。
3. **优先级**：

```
sceneConfig / JSON 显式字段
  →（缺字段时）sysConfig / editorSettings / playerSettings
  → createJsonScene options / runtimeDefaults / 引擎默认
```

4. **视口集成**：`canvasWidth` / `canvasHeight` 可选写在 JSON；工具用 `sysConfig` 跟踪容器尺寸，**仅当 JSON 未写时**注入。运行中默认 `autoResize: true`，画面跟 canvas DOM 尺寸（工具 `windowResize` 亦会 `renderLoop.resize`）。

实现入口：`buildEditorRuntimeConfig` / `buildPlayerRuntimeConfig`（[`tools/scene-host/shared/js/`](../../tools/scene-host/shared/js/)，旧版归档 [`tools/old_version/`](../../tools/old_version/) 内为同名内联实现）。

**canonical 纯 `objectList`**（无顶层 `sceneConfig`）：不注入 `sceneConfig` 对象；渲染类 settings 经 **`createJsonScene` options** 传入。

### settings 与 JSON：A / B / C（优先级语义）

| 类型 | 行为 | 示例 |
|------|------|------|
| **A. 兜底** | JSON 有值则 JSON 赢 | 抗锯齿、FPS、`controls.autoRotate`（文案：「可被场景 JSON 覆盖」） |
| **B. 加载策略** | `createJsonScene` options | `autoFillLights`、`autoFitCamera`（auto/off/prompt） |
| **C. 显式压过 JSON** | 独立 checkbox + hint | `deployAutoFitOverrideExplicitCamera`、`overrideSceneRenderLoop`（覆盖 JSON 的 fps/lowFps） |

`earlyRenderWhileLoading` 是宿主开关，默认开启。编辑器首次打开场景时，按加载批次绘制不可操作的预览，不提前运行时间轴或后处理。替换场景时保留原画面，成功后再切换。关闭开关只隐藏加载预览，不改场景 JSON。播放器仍可在加载期间启动渲染循环。

- 首次预览通过 `createJsonScene` 的 `defaultDeployScheduler` 提供分帧默认值；显式 `sceneConfig.deployScheduler` 优先，包括 `mode: "immediate"` 和 `enabled: false`。仅当加载跨帧时才显示中间画面。
- `executionMode` 是运行时选项，不是文档字段。编辑器和普通场景卡片使用 `"interactive"`：时间轴仍校验轨道，但不等所有贴图；按需渲染会在贴图到达后重绘。HTML/图片信息面板失败可退回文字（`required: true` 禁止），普通外部模型仅在明确 `required: false` 时允许用空组保留记录。诊断信息和源描述保留。
- `"playback"`、`"export"` 等待资源就绪，导出不自动播放。传入 `timeline: false` 时由宿主自行接管时间轴与就绪检查，例如 media-kit。未指定模式沿用原有行为。静态 3D 场景不需视频模块。

本地回归：在仓库根目录运行 `node tools/dev/verify-scene-loading.mjs`（需安装项目依赖及浏览器，可用 `THREEJSON_BROWSER` 指定 Chromium 可执行文件）。

不为每个 `sceneConfig` 字段增加「取代 JSON」复选框。远期分类级总开关见 [`lab/sysconfig-sceneconfig-settings-memo.md`](../../lab/sysconfig-sceneconfig-settings-memo.md)（**本期不实现**）。

### 配置归属：A / B / C（配置语义）

> 为避免与上节「settings 优先级 A/B/C」混淆，本节定义的是**配置归属语义**：
> 哪些应该进 JSON，哪些仅是加载策略，哪些仅是宿主会话态。

| 类 | 名称 | 生效阶段 | 典型载体 | 是否应默认持久化进场景 JSON |
|----|------|----------|----------|------------------------------|
| **A** | 部署/渲染链参数 | `normalizeScenePayload` → `createJsonScene` 部署链 | `sceneConfig.*`（或标准 JSON runtime 等价） | **是** |
| **B** | 加载策略参数 | `createJsonScene(payload, options)` | `editorSettings/playerSettings` → options | **否**（除非作者显式写 `runtimeDefaults`） |
| **C** | 宿主会话/方法参数 | 页面运行中调用 | `sysConfig`、DOM 事件、`renderLoop.resize()` 等 | **否** |

#### 两个常见易混项

| 项 | 归属 | 说明 |
|----|------|------|
| `sceneConfig.helpers.grid/axes` | A | 场景内 `GridHelper/AxesHelper`，随场景可保存 |
| `editorSettings.editing.showGridHelper`（editorOnly 网格） | C | 仅编辑器参考网格，不属于场景内容，不进 JSON |

#### `canvasWidth/canvasHeight` 的边界说明

- 作为 JSON/`sceneConfig` 字段时，语义是**初始视口 hint**（A）。
- 运行中画布尺寸仍由 `autoResize` + 宿主 resize 路径控制（C）。
- 因此不要求每个场景必须写 `canvasWidth/Height`，缺省时可由宿主容器尺寸兜底。

### 工具专有（仅 `sysConfig`）

不要求 `sceneConfig` 支持：`jsonData`、`sceneLocked`、`dragLocked`、`meshObjects`、`meshList`、`initFlags`、`callFlags`、`progressFlag`、`clickHighLightFlag`、`optimizeJson` 等。

### `sysConfig.jsonData` 与保存

- 编辑器 `sceneToJson` 的 merge 基座为 `sysConfig.jsonData`（见 [`api.md`](./api.md)）。
- 持久化细节：[`lab/scene-canonical-collect-roadmap.md`](../../lab/scene-canonical-collect-roadmap.md)。

## 场景编辑器 / 播放器要点

- **Settings 存储**：编辑器 `localStorage` + [`assets/json/other/scene-editor/setting.json`](../../assets/json/other/scene-editor/setting.json) 模板；播放器同类。
- **加载管线**：`sysConfig.jsonData` → `build*ScenePayload()` → `createJsonScene`。
- **场景管理 UI**：读写 `payload.sceneConfig`（含 `helpers.grid/axes.visible`、`controls.autoRotate` 等）；「应用到画布」触发重新加载。

## 相关文档

| 文档 | 说明 |
|------|------|
| [`editor-selection.md`](./editor-selection.md) | 描边 vs 后处理高亮 |
| [`json-templates/README.md`](./json-templates/README.md) | 手写场景模板 |
| [`demos.md`](./demos.md) | 演示页索引 |
| [`tutorial.md`](./tutorial.md) | 教程 t05-03 / t05-04 |
| [`tools/common/editor-single/README.md`](../../tools/common/editor-single/README.md) | `editor.*` 命令接线 |
| [`lab/sysConfig-vs-sceneConfig-assessment.md`](../../lab/sysConfig-vs-sceneConfig-assessment.md) | 完整评估与字段对照 |

## 与 core 文档的边界

- **场景语义**（相机、灯光、背景、helpers、deployScheduler）→ 写 `sceneConfig`，见 [`json-format.md`](./json-format.md)。
- **页面 UI**（告警列表、侧栏开关等）→ 不写场景 JSON；见 [`lab/standard-json-shape-proposal.md`](../../lab/standard-json-shape-proposal.md) §10b。
