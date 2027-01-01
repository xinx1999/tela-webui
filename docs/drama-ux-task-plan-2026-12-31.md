# 短剧创作 UI / 流程优化实施方案（v2 · 定稿）

> 日期：2026-12-31 · 状态：**已按建议拍板，可直接排期执行**（v1 待拍板版作废，以本版为准）
> 进度：**S1–S6 全部落地并补齐测试**（2026-12-31）。S4：T3.1 分镜卡层级重组、T3.2 术语统一、T3.5 toast 合并、T3.6 秒数容错、T3.3 设定降噪、T3.4 时间线拖拽、T3.7 剧情状态迁移。S5：T3.8 卡片 memo、T4.1 分集卡阶段/封面、T4.2 资产卡折叠+共享提示。S6：T4.3 aria/tabpanel/live、T4.4 文档收尾、截图重拍（2027-01-01 补齐 `drama.png` / `drama-shots.png` / `drama-review.png`）。
> 范围：`webui/frontend/src/drama/`、`webui/frontend/src/styles/drama-*.css`、`i18n/locales/en.js`、`docs/usage.md`、`docs/screenshots/`
> 阅读顺序：§1 已拍板决策 → §3 执行总览 → 按 Sprint 做 §4 任务卡；§2 是本轮新发现问题与任务映射

---

## 1. 已拍板的 5 个决策

| # | 议题 | 结论（本版口径） | 理由 / 落地影响 |
|---|---|---|---|
| D1 | 阶段感怎么做 | **升级现有 5 个 tab**：保留「系列资产 / 剧本 / 分镜 / 时间线 / 续写」与点击行为，每个 tab 下加一行状态副标题，整条 tab 栏 sticky；旁挂唯一主按钮「下一步：…」，**下一步只做导航/滚动/聚焦，不自动提交任务** | 不加第二行导航，信息位置不搬家；`DRAMA_TABS` 顺序不变。时间线徽章从 `shots.length` 改为「约 N 秒」，消除与分镜重复 |
| D2 | 生成期间是否解锁编辑 | **维持全页锁定**（`storyboardLocked` 不变），只补三样：整集进度 + ETA、整集「停止」、队列折叠摘要带进度 | 解锁要重新定义“已入队镜头被改后何时生效”，牵涉指纹与队列一致性，成本高、风险大，本期不做 |
| D3 | 剧情状态承接放哪 | **移入「系列资产」第三个子页「剧情状态」**（与角色/场景并列）；剧本页底部保留一行只读摘要 + 「去编辑」 | 数据本来就是系列级：`state_carry` 保存时同步到 series（`useDramaPersistence.syncSeriesFromProject`），hydrate 优先读 series（`dramaUtils.js:90`）。纯 IA 调整，不改后端 |
| D4 | 批量试拍关键帧默认行为 | **默认只补缺失**（`keyframe_url` 为空且非 generating 的镜头）；全量重拍单列入口 + 二次确认，且**新图成功前保留旧图** | 消除 N2 的静默覆盖；同时修剧本页按钮的错误禁用条件（N3） |
| D5 | 审片意见是否落库/导出 | **本期只写现有 `review` / `qc_code` / `qc_note`**，不新增字段、不做导出、不做审片意见模板 | 审片模式（T2.1）复用 `DRAMA_QC_REASONS`，零数据迁移 |

补充口径（实现按此为准）：
- 短剧内部路由（T1.2）用 **query 形式**，不加路径段：`#/drama`（我的短剧）、`#/drama?series=<name>`（分集页）、`#/drama?project=<projectId>&tab=<assets|script|shots|timeline|extensions>`（详情）。切 tab 用 `history.replaceState`，切分集/视图用 `location.hash`（保留后退栈）。
- 删除单镜的「撤销」**不改造全局 toast**（`shared/api.js` 的 `toast` 不支持操作按钮）——用分镜台内一条 8 秒撤销条。
- 「下一步」按钮只导航，不替用户提交任务；任何批量/生成动作仍需用户自己点对应按钮。

---

## 2. 本轮新发现的问题（与任务映射）

| 编号 | 级别 | 问题 | 证据 | 关闭任务 |
|---|---|---|---|---|
| N1 | P0 | 「全部重绘」无确认，一点清空全部成片引用并全部重生成；与主 CTA 同级并排 | `DramaShotsTab.jsx:103-113`、`useDramaRenderQueue.js:326-360` | T0.1、T3.2 |
| N2 | P0 | 「批量试拍关键帧」先把所有镜头 `keyframe_url` 清空再提交，已审过/当首帧的关键帧也会丢；失败不恢复 | `DramaStudio.jsx:368-424` | T0.2 |
| N3 | P1 | 剧本页关键帧按钮禁用条件写成 `!script.trim()`，实际只需分镜提示词（bug） | `dramaScriptViews.jsx:223-232` | T0.3 |
| N4 | P1 | 切换状态筛选不清空已选镜头；批量应用/删除会波及筛选外不可见镜头；批量删除确认只报数量不报镜号 | `useDramaShotSelection.js:21,65-94,260-293` | T0.4、T0.5 |
| N5 | P1 | 整集生成时每完成一镜弹一条 toast（8 镜 = 9 条串播） | `useDramaWatchers.js:172-191` | T3.5 |
| N6 | P1 | 分镜卡头 `.drama-shot-toggle` 不换行、7 类徽章全 `flex:none`，窄视口可能溢出 | `styles/drama-shots.css:20-50`、`dramaShotCard.jsx:93-132` | T3.1 |
| N7 | P2 | 秒数输入 `onChange` 即 clamp，删空瞬间变 0.2，打断输入 | `dramaShotCard.jsx:354-371`、`DramaShotsTab.jsx:373-386` | T3.6 |
| N8 | P2 | 任何入口进分集都写死 `setActiveTab("script")`，已有分镜的分集也落剧本页 | `DramaStudio.jsx:569,608,658,757` | T1.2 |
| N9 | P2 | 「剧情状态承接（全剧共享）」位于每集剧本页最底部，语义是系列级 | `dramaScriptViews.jsx:398-412` | T3.7 |
| N10 | P2 | drama 目录 0 处 `React.memo`，`updateShot` 每次按键替换整个 project → 整树 + 全部 ShotCard 重渲染 | `grep React.memo src/drama` 无命中 | T3.8 |
| N11 | P3 | 缺镜头级「复制 / 在下方插入 / 拆分」 | 仅 addShot 加空白镜 | 范围外（§6） |
| N12 | P3 | 详情 tabs 无 `role="tab"` / `aria-selected`；分镜与时间线徽章都显示 `shots.length` | `DramaDetailPage.jsx:155-175` | T1.1、T4.3 |

---

## 3. 执行总览

> 人日估算含测试与中英文案，单人节奏；合计约 **11 人日 / 两周**。

| Sprint | 目标 | 任务（执行顺序） | 估算 | 出口条件 |
|---|---|---|---|---|
| S1（Day 1） | 止血防误触 | T0.1 → T0.2 → T0.3 → T0.4 → T0.5 | 0.5–1 人日 | 全部有防回归断言；不改任何既有视觉结构 |
| S2（Day 2–4） | 流程骨架 | T1.2 → T1.1 → T1.3 → T1.4 → T2.5 | 2.5 人日 | 刷新/后退不丢位置；一眼看到「下一步」与「能不能生成」 |
| S3（Day 5–7） | 生成与审片闭环 | T2.2 → T2.3 → T2.4 → T2.6 → T2.1 | 3 人日 | 生成中有进度/可停止；审片可连续过片；成片就绪可见 |
| S4（Day 8–9） | 编辑体验 | T3.1 → T3.2 → T3.5 → T3.6 → T3.3 → T3.4 → T3.7 | 2.5 人日 | 卡片层级清晰、术语统一、噪音收敛 |
| S5（Day 10） | 性能与列表 | T3.8 → T4.1 → T4.2 | 1.5 人日 | 20 镜输入无明显卡顿；分集卡不再「30 集同脸」 |
| S6（Day 11） | 无障碍与收尾 | T4.3 → T4.4 | 1 人日 | i18n / usage / 截图齐；全套门禁绿 |

**硬依赖**（不可颠倒）：
- `T2.2`（成片/审片置顶）与 `T2.6`（成片卡）→ `T3.1`（卡片层级重组）；先做 T2.6 再做 T3.1。
- `T1.4`（项目设定搬抽屉）→ `T3.3`（设定内部降噪）。
- `T0.x` 先于所有批量/审片改造（共用批量条与测试夹具）。
- `T1.2` 的 tab 路由 → `T1.1` 的「下一步」跳转；`T1.1` 的 tab 切换机制 → `T3.7` 的「去编辑」。

**可并行**：`T1.1` ↔ `T1.2`；`T2.1` ↔ `T2.4`；`T3.3` ↔ `T3.4`；`T4.1` ↔ `T4.2`。
**若只有一天**：做 S1（全是防误触/丢数据）。**只有三天**：加 S2。

---

## 4. 任务卡

### Sprint 1 · 止血与防误触（Day 1）

#### T0.1 「全部重绘」二次确认（S）
- 做法：`DramaShotsTab.jsx` 的按钮改走 `requestRedrawAllShots`：`setConfirmDialog`（tone `danger`）；message「将清空全部 {n} 个镜头的成片引用并重新生成。」；detail「已有成片的 {m} 镜（含已通过 {k} 镜）会被重新生成，磁盘文件保留。」；确认按钮「清空并重新生成」。没有任何 `output_url` 时隐藏该按钮（此时与「生成短剧成片」等价）。
- 验收：取消不触发任何 API；确认后行为与现 `redrawAllShots` 一致；生成中禁用。
- 测试：interactions/新 `dramaShotsTab` 测试：点按钮先出 dialog、未确认时无 `storyboard-redraw` 调用；确认后才调用。

#### T0.2 批量试拍关键帧：默认补缺、全量需确认、失败不丢旧图（M）
- 做法：
  1. `DramaStudio.jsx` 的 `previewKeyframes` 拆为 `previewMissingKeyframes()`（过滤 `!shot.keyframe_url && shot.keyframe_status !== "generating"` 且 prompt 非空；无缺口时 toast「所有镜头都有关键帧」，不发任务）与 `previewAllKeyframes()`（`ConfirmDialog`：将重拍 n 镜，其中 m 镜已有关键帧）。
  2. 提交时**不再清空 `keyframe_url`**，只置 `keyframe_status: "generating"`；`useDramaWatchers` 成功写新图，失败只改状态并保留旧图（核对失败分支不要清 url）。
  3. 入口：分镜台 QC 告警区/批量条「补拍缺失关键帧（N）」走缺失版；「重拍全部关键帧」走确认版；剧本页按钮走缺失版（并受 T0.3 修复后的禁用条件约束）。
- 验收：默认入口不触碰已有关键帧；重拍期间旧图仍在、失败可继续用旧图；无缺口时按钮禁用或提示。
- 测试：缺 2 镜只提交 2 个任务；全量重拍先确认；失败回滚状态且旧 url 保留。

#### T0.3 修复剧本页关键帧按钮禁用条件（S）
- 做法：`dramaScriptViews.jsx:223-232` 的 `disabled` 由 `!script.trim()` 改为「没有带提示词的分镜」；`DramaDetailPage` 给 `ScriptPanel` 传 `hasPromptShots`；同步 title 文案。
- 验收：无剧本但有带提示词分镜时可点；无分镜或无提示词时禁用且 title 解释。
- 测试：改写对应 interactions/dramaShotAi 断言。

#### T0.4 删除镜头可撤销 + 批量删除列出镜号（S）
- 做法：
  1. `deleteShot` 删除时把 `{shot, index}` 存入分镜台局部 `undoDelete` 状态（8 秒过期）；在工具栏下方渲染撤销条「已删除镜头 5 · 撤销 · ×」。撤销 = 将该 shot 按原 index 插回并 `recomputeShotChain`（**只插回单镜，不整表回滚**，避免覆盖 8 秒内其它编辑）。切换项目/切换 tab 时清空该状态。
  2. `requestBatchDeleteShots` 的 `detail` 改为列镜号（`第 2、5、7 镜`，超过 10 个显示前 10 + 「等」），保留确认。
  3. 单镜删除不要二次确认弹窗，只靠撤销条。
- 验收：撤销后镜头回原位且衔接恢复；8 秒后条消失；批量确认明确列出镜号。
- 测试：单镜删除→撤销恢复位置与衔接；批量 dialog detail 含镜号；过期后不可撤销。

#### T0.5 筛选与多选联动（S）
- 做法：`useDramaShotSelection.js` 加 `useEffect(..., [shotFilter])` → 清空 `selectedShotIds`（保留 `shotSelectMode`）。批量条计数始终等于当前筛选内的选择数。`jumpToShot` 自动切回「all」的场景保持原行为，并在切筛选后清选择（同一 effect 即可）。
- 验收：切筛选后批量条显示「已选 0 镜」；任何批量操作只作用于当前可见筛选里的 id。
- 测试：选 2 镜 → 切筛选 → `selectedShotIds` 为空；批量应用只影响选中 id。

---

### Sprint 2 · 流程骨架（Day 2–4）

#### T1.2 短剧内部路由持久化 + 智能默认 tab（M）
- 路由契约（见 §1 补充口径）：`#/drama`、`#/drama?series=<name>`、`#/drama?project=<id>&tab=<assets|script|shots|timeline|extensions>`。
  - 无 `tab` 参数：有分镜 → `shots`，否则 `script`（替换 `DramaStudio.jsx:569/608/658/757` 写死的 `setActiveTab("script")`，解决 N8）。AI 起稿创建后同样走该规则（有分镜自然落 `shots`）。
- 做法：扩展 `App.jsx:37-47` 的 `parseHash`/`hashFor`：保留 `view` 解析，额外返回查询参数对象；`drama` 视图把 params 透传给 `DramaStudio`（保留 `initialTarget`/`initialImport` 既有机制，**它们优先于 hash 参数**，处理完回写 hash）。`DramaStudio` 初始状态读路由；状态变化时：切 tab 用 `history.replaceState(null,"",nextHash)`，切分集/回列表用 `window.location.hash = nextHash`；监听 `hashchange` 同步。
- 边界：无效/不存在的 project id → 回列表 + toast；`#/drama` 无参数行为不变；顶栏再点「短剧」回列表；`series` 参数匹配不到 → 列表页。
- 验收：F5 后同集同 tab；浏览器后退：详情→分集→列表；带 `project` 的链接直接打开；旧 `#/drama` 行为不变；换项目后 tab 重置按新项目状态。
- 测试：`parseHash`/`formatDramaHash` 纯函数单测；jsdom 测试切 tab 写 `location.hash`（replaceState mock 断言）；默认 tab 两分支。

#### T1.1 标签页升级为「阶段条」+ sticky + 唯一主按钮（M）
- 做法：
  1. 替换 `DramaDetailPage.jsx:155-175` 的 `<nav className="drama-tabs">`：仍是 5 个按钮（assets 最前 + `DRAMA_TABS`），每个按钮加第二行小字（`--fs-caption`）：
     - 系列资产：`{readyCharacters+readyScenes}/{total} 就绪`（未全就绪用 warning 色点，不阻塞）
     - 剧本：`{n} 字` 或 `未填写`
     - 分镜：`{m} 镜 · 成片 {done}/{m}` 或 `空`
     - 时间线：`约 {seconds} 秒`（替换 `shots.length`，解决 N12）
     - 续写：`{k} 段`
     逻辑抽纯函数 `dramaTabSummaries(project, readiness, shotStats)`（放 `dramaShotUtils.js` 或新 `dramaFlow.js`）。
  2. `position: sticky; top: 0`（或顶栏高度变量），`z-index` 低于弹窗/popover；背景不透明（`--bg`/`--panel-deep`）；底部加浅投影或边框区分滚动内容。
  3. 主按钮「下一步：…」：纯函数 `nextDramaStep(project)` 按阶梯返回 `{ id, label, tab, target }`：
     1. `!shots.length`：剧本空 → `去写剧本或 AI 拆解`（tab `script`，聚焦剧本框）；剧本非空 → `拆分为分镜`（tab `script`，聚焦「AI 智能拆解」）
     2. `dramaQcGate(project)` 的 `keyframePending` 非空 → `批量试拍关键帧`（tab `shots`，聚焦 QC 告警里的按钮）
     3. 有 `needs_fix` 且有成片 → `重新生成需修改镜头`（tab `shots`，聚焦该按钮）
     4. 有镜头未成片 → `生成短剧成片`（tab `shots`，聚焦 CTA；若检查有阻塞，聚焦阻塞 chip）
     5. 有成片但存在未审镜头 → `开始审片`（tab `shots`；T2.1 上线后聚焦「开始审片」，之前聚焦摘要）
     6. `render_output_url` 存在（且全部已成片） → `查看成片`（tab `shots`，滚动到成片卡）
     7. 其余 → `继续处理`（tab `shots`）。
     按钮只做切 tab + `scrollIntoView` + `focus()`，**不提交任务**。
- 验收：任意状态都有唯一明确的下一步；5 个 tab 原有点击行为不变；900/1280 下双行文案不溢出（超长省略）；sticky 不遮 toast、不压过 dialog。
- 测试：`nextDramaStep` 覆盖 7 个分支；`dramaTabSummaries` 覆盖空/部分/全完成；渲染测试断言 `role="tab"` 与副标题、sticky 类。
- 依赖：可与 T1.2 并行；`下一步` 的 `tab` 跳转依赖 T1.2 的路由 API（若并行，可先做内部 `setActiveTab`，路由完再替换实现）。

#### T1.3 新建空白短剧直接进第一集 + 三步启动清单（M）
- 做法：
  1. `DramaStudio.jsx:572-578`：非分集模式创建成功后立刻 `setProject(saved)`、`setActiveTab("script")`、`setView("detail")`（与新建分集一致），toast「短剧「X」已创建，进入第一集」；删除“先停在分集页”的旧逻辑与注释。
  2. 新增 `DramaStartChecklist`（放 `dramaCommon.jsx`），在「剧本空」或「分镜空」且项目为空白（无角色且无分镜）时显示在 `ScriptPanel` 顶部与 `DramaShotsTab` 空态上方：
     - ① 添加角色并生成定妆图（完成条件：有角色且有 `ref_url`）→ 按钮切到 `assets` tab
     - ② 写剧本或用 AI 拆解（完成条件：`script` 非空或 `shots` 非空）→ 切到 `script` 并聚焦剧本输入
     - ③ 试拍关键帧并进入分镜台（完成条件：有任意 `keyframe_url` 或 `output_url`）→ 切到 `shots` 并聚焦关键帧入口
     完成项显示勾与删除线；完成全部后卡片隐藏。**已有分镜的 AI 起稿项目不显示**。
  3. 空态文案精简，去掉与清单重复的说明（保留一个主按钮）。
- 验收：新建空白 → 直接在第一集剧本页并看到清单；每步按钮到正确位置；三步完成清单消失；新建分集不受影响。
- 测试：interactions：新建空白落 `detail` + `script`；清单完成状态纯函数/渲染断言。

#### T1.4 头部瘦身：项目设定入抽屉、预检离开主内容流（M）
- 做法：
  1. `DramaOverviewSettings` 从 `<details>` 改为受控抽屉（或弹层，宽度约 560，复用现有 `useFocusTrap`/Modal 基座）：`DramaDetailPage` 头部 actions 增加按钮「项目设定」，按钮内附带摘要 `9:16 · 0.9 MP · {modelLabel}` + 已开启特性 chips（`超分 x2` / `先预览再精修` / `QC 开`）。抽屉内部结构沿用现有内容（保留「视频生成 / 图片生成」两个 tab）；Esc/遮罩关闭。`rememberSettingsOpen`/`DRAMA_SETTINGS_OPEN_KEY` 若不再需要可删；若用于记忆抽屉上次 tab 则改名并加测试。
  2. `DramaDetailPage` 移除顶部 `<PreflightPanel>`（内容交 T2.5 在分镜台复用）；`rerunImpact` 只保留为 CTA 上方一行小字（T2.5）；头部仅留标题、meta、actions。
  3. tabs 紧跟 `drama-head`，首屏直接看到分镜内容。
- 验收：首屏高度下降（改前/改后 1280 截图对比）；抽屉内所有现有字段可用且写回一致；sticky 阶段条与抽屉 `z-index` 正确。
- 测试：`dramaOverviewSettings.test.jsx` 适配新挂载方式并保持全过；interactions：打开/关闭抽屉不改值、Esc 关闭。

#### T2.5 预检绑定「生成短剧成片」按钮（M，可与 T1.4 并行）
- 做法：
  1. `DramaShotsTab` 头部 CTA 左侧渲染预检 chip，数据 = `preflight.status/errors` + `renderCheck.issues` + `dramaQcGate`：`✓ 可生成` / `× {n} 项待处理`（error 红、仅 warning 黄）/ `检查中…`（请求在途用 stale 态，避免闪烁）。
  2. 点 chip 展开 popover 列出问题（沿用 `IssueList` 的文案/结构）与动作：「批量试拍关键帧」「重新生成需修改镜头」「去项目设定检查模型」等。点 CTA 若未通过：不再只 toast——滚动并展开第一条问题并聚焦它（qcGate 沿用已有快捷按钮）。
  3. CTA 上方小字展示 `rerunImpact`：`本次将重新生成 {pending}/{total} 镜，复用 {reusable} 镜`；无待生成时不显示或显示「全部镜头可复用」。
  4. 原 `dramaPreflight.jsx` 的 `PreflightPanel` 若不再有其它使用处则删除，逻辑并入新 chip/popover 并保留既有测试覆盖点（改测试入口）。`runPreflight` 仍随保存自动触发（沿用 `checkProjectRef`）。
- 验收：阻塞状态在按钮旁可见、可点、能定位；修复后自动更新；按钮不被“点了没反应”的 toast 隐藏。
- 测试：有 qc 阻塞时点 CTA 不调 `/api/jobs` 且聚焦对应项；chip 三态文案；rerunImpact 文案。

---

### Sprint 3 · 生成与审片闭环（Day 5–7）

#### T2.2 折叠卡头快捷审片 + 成片区置顶（M）
- 做法：
  1. `dramaShotCard.jsx`：有 `output_url` 时，在折叠态 `head-actions` 前加两个紧凑按钮 `通过` / `需修改`（`stopPropagation`，不切换展开）：「通过」直接 `onChange({review: "approved"})`；「需修改」置 `review: "needs_fix"` 并 `setExpanded(true)`，聚焦展开态的 QC 原因下拉（默认 `qc_code || "other"`）。
  2. 展开态把 `<div className="drama-shot-output">`（video + 审片）整体移至 `drama-shot-body` 顶部（提示词 textarea 之前），删除原位置同块。
  3. 无成片不渲染快捷按钮；`locked` 全部禁用；保留现有 `aria-pressed`/样式语义。
- 验收：折叠态一键审片不改变展开状态；点需修改后可见原因选择；展开后首屏（600px 高）能看到视频和审片按钮。
- 测试：折叠态点「通过」→ `review=approved` 且 `expanded` 不变；「需修改」→ 展开；video 在 DOM 顺序上位于 textarea 之前。

#### T2.3 批量操作条改底部 sticky（S）
- 做法：`DramaShotsTab.jsx:367-545` 的 `.drama-shot-batch` 从工具栏下方移出，改为 `position: sticky; bottom: 12px`（在 `.drama-shot-list` 之后/外层的底部条）；内容：`已选 {n} 镜` + `通过` `需修改` `时长 [输入] 秒 [应用]` + `更多 ▾`（弹层收：出场角色、所在场景、关键帧首帧、衔接关系、删除所选）+ `清空`；保留「本页全选/取消」。列表底部加 padding 以免遮住分页器。`更多` 里的删除走现有 `requestBatchDeleteShots`（danger 样式）。
- 验收：滚到第 15 镜可直接操作已选镜头；不遮挡最后一行/分页器；与顶部 toast 不重叠；切筛选后计数归零（依赖 T0.5）。
- 测试：渲染级：批量模式出现 sticky 条、更多弹层动作回调正确；退出批量后消失。

#### T2.4 整集进度 + ETA + 停止整集（M）
- 做法：
  1. 分镜台摘要区（summary 下方）在生成中显示一行替换式进度：`生成中 {done}/{total} · 已用 {mm:ss} · 约剩 {eta}` + 细进度条；空闲/全完成时不渲染。ETA = 本集已完成镜耗时均值 × 剩余镜数（不足 1 镜完成时不显示 ETA，只显示已用时间）；计时用单个 1s ticker（不每卡开 interval）。
  2. 「生成队列」details 保持折叠但 summary 显示 `{done}/{total}` 与当前镜号；「项目成片」在 `render_output_url` 时由 T2.6 成片卡承接，否则保留原 details。
  3. 「停止整集」按钮（仅 `render_status ∈ submitting/queued/running/assembling` 或 `render_queue` 非空时出现）：`ConfirmDialog`（danger）：`已完成的 {done} 镜会保留，将取消剩余 {n} 个排队/运行中任务`。确认后：对 `render_queue`/`render_job_ids` 中未完成镜头逐个 `POST /api/jobs/{id}/cancel`（失败忽略继续）→ 项目置 `render_status: "draft"`、`render_queue: []` 并 `persistNow` → 复位 `queueResumeRef`/`assembleResumeRef`，避免 watcher 的 `continueDramaQueue` 再自动续跑。
  4. 提交成功 toast 缩短为：`已入队 {n} 镜（第 {a}–{b} 镜），本次重新生成 {p} 镜`（现 ~100 字长句）。
- 验收：生成中显示进度与 ETA，结束后消失；停止后剩余任务取消、已完成成片保留、刷新不自动重提；重复点停止幂等。
- 测试：`useDramaRenderQueue` 停止整集测试（断言 cancel 调用与项目字段清空、后续不重提）；ETA 纯函数分支。

#### T2.6 成片就绪升位成片卡片（S）
- 做法：在 `DramaShotsTab` 摘要下方，当 `render_output_url` 存在且 `render_status` 不在 assembling/running 时渲染成片卡：`<video controls>` + 「下载成片」+ 「＋ 新建下一集」（`openNewEpisodeDialog`）+ 「移除成片」（小号 danger 文字按钮，保留原确认/行为）；成片卡出现时不再渲染原「项目成片」details；生成中但已有旧成片时只显示状态行不显示旧成片卡。
- 验收：拼接完成无需展开即可看到成片；有旧成片 + 新任务在跑时不误展示旧成片。
- 测试：`dramaShotsSummary`：有 url 渲染成片卡；running 状态不渲染。

#### T2.1 审片模式（L，D5：只用现有字段）
- 入口：分镜台头部/摘要区「开始审片」；仅当存在 `output_url` 的镜头可用；title 写明将审 `{n}` 镜（无成片镜头跳过并在首屏说明）。
- 形态：全屏覆层（`data-overlay` + `useFocusTrap`，打开时全局快捷键已被 overlay 守卫屏蔽）；左侧大 `<video controls autoPlay muted playsInline preload="metadata">`（切镜换 src 并重置进度），右侧：镜号 `N/总数`、时长/场景/角色 chips、提示词（只读可折叠）、当前状态；底部动作：`通过 (A)` / `需修改 (D)` / `重新生成本镜`（次按钮，确认后 `renderShot(shot.id)` 并提示「完成后回来继续审片」）/ `← 上一镜 (J/←)` / `下一镜 (K/→)` / `退出 (Esc)`。
- 规则：审片列表 = 按镜序有 `output_url` 的镜头；通过 → `updateShot(id,{review:"approved"})` 自动下一镜；需修改 → 必须选 `DRAMA_QC_REASONS`（默认 `other`）可填 `qc_note`，保存后自动下一镜；上一镜可回改；结束页显示汇总（通过 X / 需修改 Y / 跳过 Z）+「重新生成需修改镜头」（若 Y>0；接现有 `rerunNeedsFixShots`，无确认需求按现状）+「退出」。
- 约束：不新增后端接口、不改数据结构；退出后焦点回到「开始审片」按钮；不改变 `dramaQcGate` 逻辑。
- 验收：8 镜全成片项目可纯键盘完成一轮（A/D 自动前进、J/K 前后、Esc 退出）；退出后分镜台审片进度同步；`qc_note` 保存可见。
- 测试：新增 `dramaReviewMode.test.jsx`：仅列有 `output_url` 镜头；A 写 approved 并前进；D 需保存原因并前进；Esc 退出不写数据；汇总计数；focus 归还。

---

### Sprint 4 · 编辑体验、术语与反馈（Day 8–9）

#### T3.1 分镜卡信息层级重组 + 头部溢出修复（L，依赖 T2.2 / T2.6）
- 做法：
  1. 头部（`.drama-shot-toggle` 内）：`caret + 缩略图 + 镜头 N + 秒数` 后**最多 2 个徽章**：`状态`（草稿/生成中/失败/已成片）与聚合的 `待处理`（待试拍/风险/需修改 等，title 列出明细）；`重新定妆 / 换装 / 重新生成 N 次` 移到展开态 meta 行的小字 chips（保留 tooltip）。
  2. 头部右侧 `↑ ↓ ✕` 改 hover/focus 可见，并新增 `⋯` 菜单（下载本镜、移除本镜成片）；删除保留原回调。`.drama-shot-toggle` 允许 `flex-wrap: wrap`，摘要超长省略（修 N6）。
  3. 展开态顺序：成片/审片（T2.2 后已在顶）→ 提示词 → AI 行 → meta（时长/承接/关键帧首帧/状态 chips）→ 角色/场景/参考图 → 折叠区（交接信息默认关、提示词预览、高级设置）。底部主按钮只留「生成本镜/重新生成本镜」与「收起」；下载/移除进菜单。交接信息有值时在折叠区 summary 显示一行摘要。
- 验收：900px 宽头部不溢出、不挤压标题；展开首屏可见成片+提示词；所有原有动作可达（无功能丢失）。
- 测试：更新 `dramaShotCard` 相关：徽章数量、菜单动作、交接信息默认折叠；现有审片/秒数测试保持通过。

#### T3.2 术语统一（S）
- 旧→新对照（UI 文案 + `en.js` + `docs/usage.md`，改时同步 key 与调用点）：
  - 「试拍本镜」→「生成本镜」（busy「生成中…」）；「镜头 N 试拍片段已完成」→「镜头 N 已生成」
  - 「全部重绘」→「全部重新生成」；「重跑需修改镜头」→「重新生成需修改镜头」；「重跑 N 次」→「重新生成 N 次」；「预计重跑」→「预计重新生成」
  - 保留：「试拍关键帧」「批量试拍关键帧」「补拍缺失关键帧」（图片语义）；「重跑阶段 2」（超分两阶段，后端语义）
- 产出：`docs/usage.md` 增加术语表小节；`en.js` 对应英文；相关测试断言更新。
- 验收：`rg "试拍本镜|全部重绘|重跑需修改" src/drama` 无残留；i18n 通过。

#### T3.5 批量完成 toast 合并（S）
- 做法：
  1. `useDramaWatchers.js:172-191`：`watch.type === "shot"` 且项目处于整集队列（`render_queue` 非空）时，成功不逐镜 toast；维护项目级计数，用同一条 toast 更新为 `已完成 {done}/{total} 镜`（利用现有同消息去重刷新时长；或过程中不弹、队尾弹一条汇总 `{n} 镜已生成，正在拼接成片…`）。实现取最小改动：完成时不逐镜弹，队列全部完成后（进入 assembling 或 `continueDramaQueue` 收尾）弹一条汇总。
  2. 失败保持逐条（需逐镜定位）；单镜独立「生成本镜」保持一条。
  3. 提交成功 toast 用 T2.4 的短句。
- 验收：8 镜整集生成期间 toast ≤ 2 条（入队 + 汇总/最终成片）；单镜生成仍有完成 toast；失败逐条可见。
- 测试：mock `toast` 断言批量成功时调用次数；单镜成功仍调用。

#### T3.6 秒数输入容错（S）
- 做法：`dramaShotCard.jsx:354-371`：输入框改为本地字符串态：`onChange` 只存字符串（允许空）；空/非法不写回 `shot.seconds`；`onBlur`/Enter 时 clamp 到 `[0.2,120]` 并回显规范值，有效值仍即时写回（沿用自动保存）。`DramaShotsTab.jsx:373-386` 批量秒数同样处理，空值时禁用「设为该时长」。
- 验收：全选清空不跳回 0.2；输入 7 立即写回 7；非法失焦恢复当前值。
- 测试：清空不触发写入；blur 写回上次值；输入合法值触发。

#### T3.3 项目设定降噪（M，依赖 T1.4）
- 做法：抽屉内「视频生成」页拆两组：**常用** = 统一影像风格（顶部保留）、画幅、生成质量 3 档、声音、视频主模型、两阶段超分（开关；开启时显示模型/倍数/量化）、先预览再精修、生成前检查 2 个 checkbox；**高级** = `<details>` 默认关：文本编码器、采样器、步数、CFG、精度、超分种子/模型细节参数/分块。高级区有非默认值时 summary 加「已修改」小点。图片页保持现状。精简各类说明小字（保留决策必读项）。
- 验收：常用区一屏内完成日常设定；所有现有配置可达且写回不变；抽屉摘要 chips 与开关联动。
- 测试：现有 `dramaOverviewSettings.test.jsx` 适配展开高级后操作；payload 断言不变。

#### T3.4 时间线拖拽排序/拖时长（M）
- 做法：`dramaTimeline.jsx` 每行加拖拽把手（pointer events + `setPointerCapture`，移动 ≥6px 才开始；显示插入指示线）；松手调用新增 `onReorderShot(from, to)`（内部复用 `recomputeShotChain`/`invalidateDramaFilm`，实现放 `dramaShotUtils` 或 `useDramaShotSelection`），生成中（`storyboardLocked`）不可拖。行内时长条加右缘手柄，拖动仅本地预览，松手提交一次 `onUpdateShot(shot.id,{seconds})`。键盘保底：把手 `Alt+↑/↓` 调序。
- 验收：拖第 3 镜到第 1 镜后顺序变化、衔接重算、`预计重新生成` 更新、自动保存；拖时长松手写回并 clamp；生成中不可拖。
- 测试：`reorderShot` 纯函数（顺序+衔接+指纹失效）；`dramaTimeline` 指针/键盘调序测试。

#### T3.7 剧情状态承接迁移到系列资产（S/M，依赖 T1.1）
- 做法：
  1. `DramaAssetsPage` 子页签增加第三项「剧情状态」（`characters | scenes | carry`）：复用现有 textarea + hint，标题区注明「系列共享 · 影响全部 {N} 集与每一镜提示词」，保存走现有 `updateStateCarry`（仍按当前分集保存并同步 series，沿用 `invalidateDramaFilm`；提示「修改后本集需重新生成」）。N 由父级按 series 的集数传入。
  2. `dramaScriptViews.jsx:398-412` 改为只读摘要行：`剧情状态承接 · {len} 字 · 系列共享 [去编辑]`；点击 → 切到 `assets` tab 且子页签落到 `carry`（由 `DramaDetailPage` 传 `assetsInitialSub`/回调，触发后复位）。
  3. 角色/场景的共享提示在 T4.2 做，这里只做 carry。
- 验收：唯一可编辑入口在 系列资产 → 剧情状态；剧本页可一键跳转并激活子页；修改后 prompt 注入不变（现有 `dramaScenePrompt` 测试不改仍过）。
- 测试：interactions：点「去编辑」→ assets + carry 激活；carry 编辑写回并失效当前集成片。

---

### Sprint 5 · 性能与列表（Day 10）

#### T3.8 输入性能（M）
- 做法：`ShotCard` 外层 `memo`；父级传入回调稳定化（per-card 的 `onChange`/`onMove`/`onDelete`/`onRender`/`onClearOutput` 改成按 id 传参的稳定函数或 `useCallback`，避免每次渲染新闭包）；`DramaShotsTab` 的 `pageItems.map` 中的内联回调提取；`ShotCard` 内的派生值（`composeShotPrompt` 等）做 `useMemo`（视 Profiler 热点）。
- 目标：20 镜/页、Chrome Profiler 下单个 prompt 按键 commit 时间较基线下降 ≥ 50%（前后截图/数值写进 PR 描述）；不改变任何交互。
- 验收：全部 UI 测试绿；Profiler 确认改一镜 prompt 仅该卡更新；无“memo 后不更新”回归（重点验证 watcher 写回、批量应用、审片标记、批量时长）。
- 测试：行为测试：批量设时长/审片后目标卡片更新（不强写耗时断言）。

#### T4.1 分集/系列卡片信息升级（M）
- 做法：
  1. `EpisodeCard`（`dramaSeriesViews.jsx:174-178`）：封面优先级 `render_output_url` > 首镜 `output_url`（thumb jobId）> 首镜 `keyframe_url` > **占位（集号大字 + 阶段色带）**；移除「回退首个角色 ref_url」（消除 `docs/screenshots/drama.png` 的 30 集同脸）。抽纯函数 `episodeCoverSource(project)`。
  2. 卡片展示细阶段：新增 `episodeProgressStage(project)` → `待资产`（无角色且无场景）/`待拆镜`（无 shots）/`待试拍`（有 shots 且 QC gate 有待试拍）/`待生成`（有 shots 未全成片）/`审片中`（全成片且有未审）/`已通过`（全成片且全审通过或全部为 approved）。现有粗粒度 `episodeStage` 继续服务筛选（done/busy/failed/draft）与既有测试，两者并存不互相改语义。
  3. `SeriesCard` meta 补 `已成片 {n} 集 · 制作中 {m} 集`；系列页筛选计数继续用 `seriesStage`。
- 验收：截图重拍后无同脸墙；同一系列内处于不同阶段的卡片一眼可辨；卡片阶段与筛选状态不矛盾。
- 测试：`episodeCoverSource` 与 `episodeProgressStage` 各分支纯函数测试；`dramaSeriesViews` 渲染测试更新。

#### T4.2 资产卡收敛 + 系列共享提示（M）
- 做法：
  1. `dramaAssetCard.jsx`：折叠态只保留主图（定妆/场景图）、名称、就绪/生成中状态、造型 tabs（保留切换与「＋造型」）；展开态显示 形象参考图/服装参考图/描述/人物设定/禁改项/RefMod 等（沿用现有「更多设定」折叠逻辑，默认收起）。
  2. `DramaAssetsPage` 角色/场景两页顶部各加一行提示：`角色/场景为系列共享：修改会同步到本系列的全部 {N} 集`（N 由父级传入；单集系列时文案同样成立，可写「本系列」）。
  3. 内层子 tab（角色/场景/剧情状态）与外层 5 阶段 tab 视觉分级：内层改小号 segmented control（更小字号/高度、去大边框），避免两行同样重的 tab。
- 验收：5 个角色时列表高度较现状下降（约 30–40%），一屏可扫更多角色；生成定妆图按钮首屏可见；「同步到全部 N 集」在角色与场景页均可见。
- 测试：`dramaAssetCard.test.jsx` 适配默认折叠与展开操作。

---

### Sprint 6 · 无障碍与收尾（Day 11）

#### T4.3 无障碍与键盘（S）
- 做法：阶段条补 `role="tablist"` / `role="tab"` / `aria-selected` / `aria-controls`（与 T1.1 一起做或这里补全）；分镜摘要与队列进度 `aria-live="polite"`（仅在状态切换时播报，不每秒播 ETA）；审片模式键位写入按钮 tooltip 与帮助文案；新增 hover/sticky/拖拽在 `prefers-reduced-motion` 下不强制动画；全局 focus ring 不被 `outline:none` 覆盖（新增组件不写）。
- 验收：键盘可完成「进入审片→通过 3 镜→退出」；Testing Library `getByRole("tab")` 命中阶段条；900px 无横向滚动。
- 测试：审片键盘测试、tabs 语义断言。

#### T4.4 文档、截图与 i18n 收尾（S）
- 做法：`docs/usage.md` 更新：短剧流程（阶段条/下一步、审片模式、整集进度与停止、默认补缺关键帧、剧情状态新位置、术语表）；`docs/screenshots/` 重拍 `drama.png`，新增 `drama-shots.png`、`drama-review.png`（1280 宽，演示数据避开隐私）；`en.js` 补全新增 key；README 相关描述核对；本期落地清单写入本文档附录或 `docs/` 变更记录。
- 验收：`npm run test:i18n` 通过；截图与当前 UI 一致；`docs/usage.md` 与实现无出入。
- 测试：门禁 + 文档审查。

---

## 5. 统一完成标准（每条任务都要满足）

- **行为**：含空态/加载态/禁用态/失败态；危险操作必须有确认或撤销；不新增自动提交任务的动作（「下一步」只导航）。
- **测试**：S1 每条都要有“防回归”断言（例如取消确认时零 API 调用）；新增逻辑先写纯函数并单测；UI 行为用 `@testing-library/react` 放 `webui/frontend/tests/`（可新建 `dramaReviewMode.test.jsx`、`dramaFlow.test.jsx`）。
- **国际化**：所有新文案走 `t()`，同步 `src/i18n/locales/en.js`；`t()` 里不拼中文句子，用占位符参数。
- **文档**：用户可见流程变化同步 `docs/usage.md`；必要时更新截图。
- **门禁**（在 `webui/frontend` 下）：

```
npm run lint            # eslint --max-warnings 0 + check-css-tokens
npm run test:i18n       # check-i18n
npm run test:unit       # node --test tests/frontend.test.mjs
npm run test:ui         # vitest run
npm run build && npm run check:gzip
```

  涉及后端时在仓库根跑 `pytest -q`。基线（2026-12-31 15:03）：前端 35 文件 388 测试、后端 639 通过、i18n 3046 键。改前端源码后需 `npm run build` 重新产出 `webui/static/`（仓库约定静态产物随源码提交）。
- **视觉**：涉及卡片/头部/吸底条的改动交付 1280 与 900 宽度截图各一张；重点核对 sticky 遮挡、徽章溢出、双击缩放。

---

## 6. 本期明确不做（范围外）

| 项 | 原因 / 去向 |
|---|---|
| 生成期间解锁镜头编辑 | D2：需要重新设计入队指纹生效规则，另立项 |
| 审片意见导出/结构化沉淀 | D5：本期只写 `qc_code/qc_note`，导出后续看需求 |
| 镜头复制 / 插入 / 拆分 | N11：可放进 T3.1 的 `⋯` 菜单扩展位，待排期 |
| 整集成片在线剪辑（裁剪/转场/字幕） | 超出本期「拍好 + 审好」目标 |
| 单资产覆盖项目图片设置 | 已有「项目级共用」结论，不做单资产 |
| 新建后「恢复草稿」条 | 2026-12-25 已按反馈撤销，不做 |

---

## 7. 风险与回滚要点

1. **T1.2 路由**：`initialTarget`/`initialImport`（作品库跳转）可能与 hash 参数同时存在 → 约定 `initialTarget` 优先，处理完再回写 hash；保留旧 `#/drama` 行为；「无效 project id → 回列表 + toast」兜底。
2. **T2.4 停止整集**：与 watcher 中 `advance/continueQueueRef` 的自动续跑有竞态 → 停止时先清 `render_queue` 与 `queueResumeRef/assembleResumeRef`，再逐条 cancel（失败不阻断）；必须有「停止后刷新不重提」测试。
3. **T3.8 memo**：回调不稳定或浅比较传新对象会导致不更新/无效 memo → 以 Profiler 验证性能、用行为测试（watcher 写回/批量/审片）防漏更新。
4. **T1.1 sticky / T2.3 吸底**：z-index 走现有层级（低于 modal/popover、不遮 toast）；900px 截图验收。
5. **T3.7 迁移**：`state_carry` 改动会让当前集成片指纹失效（`invalidateDramaFilm` 既有行为）→ 文案明确提示；只改 UI 位置，不改注入与保存链路。

---

## 8. 开工顺序（第一件事）

从 `T0.1 → T0.2 → T0.3 → T0.4 → T0.5` 开始，一天内落地并补齐测试；完成后按 §3 进入 Sprint 2。每条完成后在对应任务卡勾选并记提交号。


---

## 附录 · 落地清单（2026-12-31）

| 波次 | 内容 | 状态 |
|---|---|---|
| S1 | T0.1 全部重绘确认 / T0.2 关键帧只补缺失 / T0.3 剧本页禁用条件 / T0.4 删除撤销+镜号 / T0.5 筛选联动 | ✅ |
| S2 | T1.2 hash 路由 + 智能默认页签 / T1.1 阶段条+下一步 / T1.3 新建进第一集+三步清单 / T1.4 项目设定抽屉 / T2.5 预检 chip 绑定生成按钮 | ✅ |
| S3 | T2.2 折叠卡头快捷审片+成片置顶 / T2.3 批量条吸底 / T2.4 整集进度+ETA+停止整集 / T2.6 成片卡 / T2.1 审片模式 | ✅ |
| S4 | T3.1 分镜卡层级重组（头部 2 徽章 + ⋯ 菜单 + 展开体重排）/ T3.2 术语统一 / T3.5 批量 toast 合并 / T3.6 秒数输入容错 / T3.3 设定常用+高级分组 / T3.4 时间线拖拽排序+拖时长 / T3.7 剧情状态迁到系列资产 | ✅ |
| S5 | T3.8 ShotCard memo / T4.1 分集卡封面优先级+细阶段+系列卡统计 / T4.2 资产卡折叠+系列共享提示+子页签分级 | ✅ |
| S6 | T4.3 aria-controls/tabpanel、进度 live 区域、审片键位帮助、prefers-reduced-motion / T4.4 usage.md 术语表与行为同步 / 截图重拍 | ✅ |

**截图已补齐（2027-01-01）**：`docs/screenshots/drama.png` 已重拍并新增 `drama-shots.png`、`drama-review.png`（1280×900，演示数据为临时生成的占位画面，不含个人素材），已写入 `docs/usage.md`。
