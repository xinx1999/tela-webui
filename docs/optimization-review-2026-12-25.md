# Tela WebUI 优化评审报告

> 评审日期：2026-12-25 · 方式：只读代码/样式/测试/截图分析（未改动任何文件）
> 更新（2027-01-01）：E6 的示例封面缺口已补齐——30 个示例均配有 16:9 主题封面图（`webui/frontend/public/example-covers/`），渐变封面保留为图片加载失败时的兜底，卡片保留预计耗时；其余条目状态以代码与 git 记录为准。
> 参与：视觉设计（frontend-design-architect）· 体验设计（ux-ui-designer）· 前端工程（frontend-engineer）· 主理人汇编
> 范围：`webui/frontend/src`（85 文件 / 1.99 MB）、`webui/frontend/tests`、`webui/static` 产物、`scripts/check-i18n.mjs`、`docs/screenshots`

---

## 总结论

这个项目**功能密度和工程底线都已经很高**（CI 三道门、480 项后端测试、约 350 项前端测试、无 XSS sink、Host/Origin 校验完备），真正缺的是三样东西：

1. **运行时的渲染边界**：生成期间 SSE 帧直接落进 App 根 state，整棵树跟着抖，作品库还每帧发一次分页请求。这是当前最贵的一处。
2. **非颜色类设计基础设施**：颜色变量已经成体系（`:root` 22 个变量、`var()` 覆盖率高），但字号 / 圆角 / z-index / 焦点环 / 图标 / 弹窗基座 / 空态都没有统一标准，于是每加一个功能就现编一套数值 —— "多轮叠加感"的机制性根因。
3. **核心链路的状态安全感**：刷新即丢草稿、预检与「开始生成」按钮脱节、停止任务零确认、设置点遮罩丢修改。用户不敢刷新、不敢点重按钮、不知道错误为什么消失。

### 投入产出比最高的 5 件事（建议第一周就做）

| # | 事项 | 成本 | 收益 |
|---|------|------|------|
| 1 | `LibraryPage.jsx:526` 去掉 `jobs` 数组依赖，改 revision 计数 | 几行 | 直接消灭生成期约 3 次/秒的 `/api/jobs` 分页+facet 聚合请求 |
| 2 | 预检结果接到「开始生成」按钮 + 底部常驻状态条 | 半天 | 消掉核心链路最容易被骂"按钮坏了"的断点 |
| 3 | 日志/进度从 App 根 state 挪到外部 store + rAF 合并 + 按 slice 订阅 | 1–2 天 | 生成期间不再整树重渲染，画布/输入不再掉帧 |
| 4 | hash 路由 + 创作草稿 localStorage（view / step / creative 三样先做） | 1–2 天 | 刷新、后退、多标签不再丢工作 |
| 5 | 三件 S 成本防护：ErrorBoundary + exhaustive-deps 开 warn（实测仅 30 条）+ useJobMonitor 补 4 条 SSE 测试 | 1 天 | 防 chunk 404 白屏；把最复杂的 SSE/轮询路径纳入回归 |

> 注：报告中的"实测"数字均来自本次只读扫描（grep / 打包产物统计 / 只读 eslint / 截图），与当前工作区状态一致。

---

## P0 · 阻断级（核心链路 / 性能地基 / 视觉系统性）

### P0-1【工程】SSE 帧直达 App 根 state，无渲染边界 → 生成期间整树重渲染 — M
- **证据**：`useJobMonitor` 在 `App.jsx:744` 调用，返回的 `jobs / logs / sseConnected` 等高频 setState 全住在 App；`server.py:1262` 每条引擎日志发一帧 SSE（无合并），`_emit_progress` 节流 0.35s（`server.py:486`）→ 生成中约 3 次/秒 progress + 每秒若干到数十条日志；`logs` 只有 OutputPanel 消费却让 App 整棵子树重算；`visitedViews` 让 Library / Drama / Canvas 访问后常驻（`App.jsx:167-184`）一并被重算；log 处理 `prev.text.split("\n") → push → slice(-360).join("\n")`（`useJobMonitor.js:96-101`）每行一次 O(360) 字符串重建。全仓仅 1 处 `React.memo`（`CanvasNodeCard.jsx:12`）。
- **影响**：生成时主线程被"应用级重渲染 + 字符串重建"占用，画布拖拽 / 输入在低端机明显掉帧。
- **改法**：a) 抽零依赖外部 store（module 级 Map + subscribe + `useSyncExternalStore`），按 slice 订阅：`jobs-list / job-progress-map / log-text / shutdown`；OutputPanel 只订 log-text，Topbar 只订 jobCount。b) 日志帧在 handler 里只 push 到 `pendingRef`，用 rAF 或 60ms 合并 flush 一次。c) logs 存数组环形缓冲，渲染时 `useMemo` 再 join。

### P0-2【工程】LibraryPage 依赖 SSE 的 jobs 数组 → 每个进度帧一次分页请求 — S
- **证据**：`LibraryPage.jsx:526` `}, [queryString, jobs, reloadTick]);`，`jobs` 每次 progress 都是新数组（`useJobMonitor.js:78` `prev.map(...)`）→ 生成期约 3 次/秒带 facets 的分页查询，服务端每请求重新聚合 facet，且与 GPU 抢同一台机器。
- **改法**：依赖换成 `[queryString, reloadTick, jobsRevision]`，`jobsRevision` 只在新增 / 完成 / 删除 / 重试时自增。

### P0-3【体验】页面与创作草稿只住在内存：刷新 / 后退 / 多标签即清零 — M
- **证据**：`App.jsx:164-165` `step`/`view` 都是 `useState`（view 初值 `"create"`）；全仓无 `history.pushState` / `location.hash`，无 `tela.view` 持久化；只有零散局部持久化（canvas / library 筛选 / drama tab / i18n 语言）。refs / firstFrame / lastFrame / creative 全是内存 state；`selectedJobId` 初值 null（`useJobMonitor.js:8`）。
- **影响**：F5 弹回创作台第 1 步，写好的提示词、参考图、首尾帧、LoRA、选中任务全丢；浏览器后退直接离开 WebUI；第二个标签永远是空创作台。
- **改法**：① `location.hash` 做真源（`#/create #/drama #/canvas #/library #/examples`，作品库加 `?job=xx`），监听 `hashchange`；② creative / refs / 首尾帧 / step 防抖 300ms 写 `localStorage("tela.creator.draft")`，启动时在顶部给可关闭的恢复条「发现上次未提交的草稿（提示词 42 字 · 3 张参考）[恢复] [丢弃]」，不自动覆盖；③ `selectedJobId` 一并持久化。
- **备注**：② 草稿恢复条按用户反馈撤销（2026-12-25），保留 ①③

### P0-4【体验】预检只在第 5 步跑，且「开始生成」按钮不看预检结果 — S
- **证据**：`App.jsx:668-669` 只在 `step === 5` 请求 precheck/preview；`CreatorPanel.jsx:752` `disabled={submitting || Boolean(uploadState)}` 没接 `precheck.ok`；预检不通过只弹 6.5 秒 toast 然后 return（`App.jsx:794-797`）；`CreatorPanel.jsx:750`「下一步」无条件可点，步骤条无完成态（`CreatorPanel.jsx:326-341`）。
- **影响**：点「开始生成」按钮不变灰、页面不滚，左下角闪 6.5 秒 toast 就没了 → 用户以为按钮坏了，连点三次；1–4 步不校验，主模型缺失 / 提示词为空 / 缺首帧要到第 5 步才知道；改完还要来回跳步重等 320ms 预检。
- **改法**：① `precheck.ok === false` 时主按钮文案改「先修复 N 项问题」并就地滚到第一条 error（或禁用 + 旁挂「查看 N 项问题 ↑」）；precheckState 加 **`stale` 标记**，请求发出到返回的 320ms 内显示「检查中…」而不是闪一下可点；② precheck 参数变更即跑，footer 常驻一行「✓ 可生成 / × 2 项阻塞 · 点击查看」；③ 步骤条带完成态与阻塞计数，「下一步」在必填未满足时禁用并说明缺什么。

### P0-5【视觉】字号体系失控：19 种字号，68% 声明 ≤11.5px — M
- **证据**：全 CSS 803 条 `font-size`：11px×210、12px×141、10.5px×133、10px×117、11.5px×81、13px×33、12.5px×26、14px×18、15px×9、20px×7、17px×7、16px×7、9.5px×5、24px×3、8px×1 → **547 条 ≤11.5px（68%）**。`body{font-size:13px}`（`styles.css:40`）仅 33 条用到。line-height 18 种、font-weight 10 种（含 640×28、650×7、680×2，在 "Segoe UI" 静态字重下被浏览器取整，等于白写）。典型受害者：`.workflow-copy small{font-size:10px;line-height:1.35}`（`styles.css:430`，创作台 6 张工作流卡的描述）。
- **改法**：新增 `src/styles/tokens.css`，字号只留 6 档：`caption 12 / body 13 / label 13(600) / title 14 / h2 16 / h1 20`（24 仅示例页 hero）；`--fs-micro 11px` 仅限 mono 数值（计时器、"7 镜 · 46.1 秒"），全站 ≤20 处。行高 3 档（1.35 / 1.55 / 1.7），字重只 400/600/700。**字号下限定为 12px**（11.5 正是现状用了 81 次的档位，设 11.5 等于没设限）。密度靠"减字段 + 内边距 14→12"解决，不靠压字号。
- **配套硬规则**：① `.workflow-grid` 三档——基础 **2 列**（删掉 `styles.css:1834` 那条被覆盖的死规则 `@media (max-width:900px){2 列}`）；`@media (min-width:1750px)` 回 **3 列**；`@media (max-width:760px)` 回 1 列。阈值取 1750 而非 1500：`.creator-panel{max-width:980px}`（`styles.css:234`），面板宽度 = min(viewport−400−300−3×14−28, 980)，viewport ≥1750 才触到 980 上限（1500 时面板仅 730、3 列每卡 240 / 文字栏 190，45 字仍要 4 行；1750 以上文字栏 265，45 字 2 行）。实测 1200 视口 3 列时每卡 ≈160px、文字栏仅 ~110px，45 字描述现 4 行、升 12px/1.5 到 5 行；2 列后文字栏 ~180px、3 行不截断，垂直代价 +70px 由 P0-7 折叠指南释放的 ~250px 覆盖。② **决策依据类文案不得删、不得压字号**——「32 px 对齐」「低 ≤9 秒 · 中 ≤15 秒」「{a} 秒按 {b} 秒分块」一律 `--fs-caption 12px` + `--text-secondary` + `title`。

### P0-6【视觉】文本层级倒置：最淡的颜色承担了最多的文字 — M
- **证据**：文本类 `color:` 计数 `--faint` 321 > `--accent` 209 > `--text-soft` 203 > `--text` 136 —— "主文本色"是四档里使用最少的一档；`--faint` (#7b8a95) 成了 10–11px 标签的默认色，accent 被 209 次当文字色（eyebrow、链接、当前态、code），提权色泛滥。
- **改法**：三个语义 token：`--text-primary`（标题 / 字段值 / 正文）、`--text-secondary`（说明、旁注）、`--text-muted #8a99a4`（仅时间戳 / 计数 / ID / placeholder，实测 on `--panel` 6.54:1）。硬规则：字段标签与标题一律 primary；一屏内 accent **文字** ≤3 处。
- **实施前置（重要）**：`var(--faint)` 共 330 处引用 = **321 处文字色 + 9 处 border/background/outline**，**必须先把"文字 / 非文字"用途拆开再提亮**（文字 → `--text-muted`；那 9 处边框底色 → `--border` / `--bg-soft`），否则分割线边框会跟着集体变浅；建议拆两个 commit。另 `styles.css:645` `.resolution-display small{color:#52786d;font-size:10px}` 对 `--bg-soft` 仅 3.86:1，不达 AA；全站还有 5 种未走 token 的"类 error 红"、3 种类 warn 黄。
- **验收**：token 交付必须同时带 CI lint（stylelint `custom-property-no-undefined` + `color-no-hex` 白名单仅 tokens.css + rgba 白名单），否则三个月后会长回来。

### P0-7【视觉】创作台第一步：4 层引导同屏，主操作被挤到滚动区底部 — S
- **证据**：`CreatorPanel.jsx:313-400` 同屏渲染 ① 5 步 stepper ② 6 张 workflow-card ③ 一行 workflow-desc ④ WORKFLOW GUIDE 4 步 + MATERIALS 侧栏（`creatorParts.jsx:81-111`）；`creator.png` 左栏首屏约一半面积是"怎么用"，主 CTA 在滚动 body 之外、贴 footer。
- **改法**：step 1 只留「6 张 workflow 卡 + 一行当前选择说明」；WorkflowGuide 折叠为标题行右侧「指南」按钮 → 抽屉/浮层；MATERIALS 移入 step 2；卡片描述删第二行（hover tooltip 或 1 行 12px 截断）；「下一步」吸底（`position: sticky; bottom: 0`），一屏只允许一个实心 accent 按钮。

---

## P1 · 重要（按主题分组）

### A. 运行时健壮性与性能

| # | 问题 | 成本 | 证据 | 改法 |
|---|------|------|------|------|
| A1 | **无 ErrorBoundary**，lazy 载入失败即白屏 | S | 全仓 0 命中；`App.jsx` 12 处 `React.lazy` 只有 Suspense fallback；`vite.config.js:23-25` chunk 文件名固定 `[name].js`，旧标签页 + 重建 `static/` → chunk 404 → React 卸载整树 | 40 行 `<ErrorBoundary>`（`componentDidCatch` + 「重新加载」按钮）+ 每个 view / modal 各包一层；lazy 再包一层 catch 后 reload 一次 |
| A2 | 画布拖拽每 `pointermove` 一次 setState，每次 mutate 全量 `syncGroupGeometry` | M | `CanvasPage.jsx:456 → 479-488` `nodes.map → setProject`；`useCanvasHistory.js:52` 每次 mutate 都跑 `syncGroupGeometry(nodes)`（内部建 `new Map` + 再 map），哪怕画布没有分组；CanvasPage 3191 行 / 31 个 useState | 拖动期间不落 state：ref 保存偏移 + 直接写 `el.style.transform`，pointerup 一次性 `mutateProject`（复用历史 baseline）；至少 rAF 合并；`syncGroupGeometry` 加无分组节点时短路 |
| A3 | `exhaustive-deps` 关闭的前提已过期 | S | `eslint.config.js:31` 注释"存量噪音过大"；实测开启只出 **30 条**（12 文件：CanvasPage 10、useCanvasHistory 5、App 4）；其中 `CanvasPage.jsx:1935` viewport 逻辑表达式让 2 个 useMemo 每次重算 是真性能线索 | 先 warn 进 CI，一轮 PR 清完 30 条后升 error；CI 加 `--max-warnings 0` |
| A4 | SSE + 2s 轮询这条最复杂路径测试覆盖为零 | S/M | `grep -rln "EventSource\|useJobMonitor" webui/frontend/tests` 0 命中；`useJobMonitor.js` 集中全部竞态：`logsSeqRef` 序号丢弃旧响应（:147）、SSE↔轮询切换（:199-215）、轮询 interval 回调是 async 且无 in-flight 锁（请求 >2s 会叠发）、卸载不中断在途请求（`api.js:2` 不支持 signal，104 处调用仅 2 处用 AbortController） | `tests/jobMonitor.test.jsx` 假 EventSource + fake timers，断言 4 条：progress 只更新同 id 任务；非选中任务日志被忽略；SSE open→interval 停、error→2s 轮询起；卸载后无 pending 写入。`api()` 加 signal 透传 + 15s 默认超时 |
| A5 | 默认中文用户白付 154KB 英文字典 | S/M | `i18nCore.js:1-2` 静态 import `en.js`(153,859B) + `messageEn.js`(27,678B)，打包成 `i18n.js` 165,622B / 60,214 gz 且被 `index.html:13` 预载；`translate()` 在 `lang!=='en'` 时根本不查表 | `lang==='en' ? await import(...)` 按需载入，I18nProvider 加 ready 态；预期首屏 −154KB raw / −55KB gzip |
| A6 | 首屏 `app.js` 塞了约 138KB 只在模板/分镜用得到的数据 | M | `storyboardPrompts.js` 66KB + `storyboardData.js` 54KB + `storyboard.js` 17KB 被 `CreatorPanel.jsx:18-19` 静态 import（只用 `templatesForWorkflow / promptFromTemplate`）；app.js 首屏最大单块 420,031B / 126,595 gz | 首屏只留「模板 id + 标题 + 时长」轻量索引；模板正文 / 占位符默认值在打开模板下拉、进入 step 2 或 StoryboardEditor 时动态 import；预期 app.js 降到 ~90KB gz |
| A7 | 首屏基线数据 | — | 首屏 7 文件 raw 1,073,717B / gzip 300,058B（app.js 420KB│126,595gz、vendor-react 217KB│67,205、i18n 165KB│60,214、index.css 259KB│40,976）；延迟块 CanvasPage 106KB、DramaStudio 66KB、ExamplePage 112KB、LibraryPage 27KB | 供 A5/A6/下条 HTML 优化基线对比 |

### B. 核心体验与安全感

| # | 问题 | 成本 | 证据 | 改法 |
|---|------|------|------|------|
| B1 | 长任务等待：无剩余时间、断线不可见、**桌面通知开关根本不生效** | M | `OutputPanel.jsx:144-148` 只有已用时间；全仓无 ETA（提交前反而算过，`creatorParts.jsx:627-630`）；`sseConnected` 从不上屏；`SettingsModal.jsx:541-544` 桌面通知默认开，`useJobMonitor.js:128/135` 只在 `permission==="granted"` 时发，全仓无 `requestPermission` | ① 运行中显示「约剩 N 分（同规格平均 X 分）」「已完成 3/8 步」，<60s 改「即将完成」；② SSE 断开在日志标题旁挂「实时连接中断，每 2 秒刷新」；③ 开关 on 时调 `requestPermission()`，三态（已允许 / 已拒绝 / 未询问）写在旁边，denied 置灰+指引；④ 运行中顶栏挂进度胶囊可点回 |
| B2 | 「重置参数」一键清空、不可撤销，且紧贴步骤计数 | S | `CreatorPanel.jsx:269-309` 无 confirm 无撤销，只 toast「创作参数已重置。」（4.2s）；入口 `CreatorPanel.jsx:322` 与「步骤 3/5」同一行，视觉权重最低 | 走 `ConfirmDialog`（danger，写明清空内容）；更优：重置前快照，toast 带 8 秒「撤销」；入口移入面板头部「更多」菜单 |
| B3 | 停止长任务零确认，删除反而有确认；作品库 ■ 与 ✕ 紧挨 | S | `OutputPanel.jsx:233 → useJobMonitor.js:223-226` 直接 POST cancel；`LibraryPage.jsx:1034-1051` 卡片右下角 ■（停止）与 ✕（删除）等大、同款、相邻，删除走 ConfirmDialog | ① `onCancel` 走确认（"已完成部分不保留"），仅 queued 可一键取消；② 停止改文字按钮并与删除加分隔，危险色只给删除；③ 停止后 toast 给「重新排队」 |
| B4 | 弹窗体系不统一：一半没有焦点陷阱 / Esc / dialog 语义，**含「设置」主入口** | M | 仅 7 处用 `useFocusTrap`；`SettingsModal.jsx:360-361` 裸 div 无 role/aria-modal/Esc；`AIConfigModal:196`、`PromptSkillsModal:15`、`EngineUpgradeModal:32`、`PromptAssistant:738` 有 role 但无 trap 无 Esc；`RefModManager:269`、`ComboField:163`、参考素材预览、`CanvasHelpDialog:120` 连 role 都没有 | 抽共享 `<Modal>`（useFocusTrap + `role="dialog"` + `aria-modal` + `aria-labelledby` + 遮罩/Esc 关闭 + 归还焦点 + body 滚动锁 + `data-overlay` 统一标记），统一换壳；嵌套弹窗用 trap 栈；`ConfirmDialog` 保持 props 驱动（`useJobMonitor.js:235` 命令式喂 state，不改 hook 形态） |
| B5 | 设置弹窗：点遮罩 / 取消静默丢修改，保存后窗口自关看不到结果 | S | `SettingsModal.jsx:360` 遮罩任意点击 `onClose`；`App.jsx:1310` `onSaved` 里 `setSettingsOpen(false)`，扫描结果只落一句 toast | ① 脏检查：遮罩/Esc/取消且有改动时弹「保存 / 放弃 / 继续编辑」；② 保存后不关窗，弹窗内显示「已扫描到 X 主模型 / Y LoRA / Z 不可用」；③ 保存扫描中给 spinner + 禁用关闭 |
| B6 | 英文模式实际边界：短剧 / 画布 / AI 助手整块中文，而 i18n 检查显示通过 | L | `check-i18n.mjs` 只扫 `t("…")` 字面量与 Field/Choice/Group 的 label 等，**未包 t() 的中文它看不见**。未包 t() 的中文行数：`dramaParts.jsx` 220 行 / 0 次 t()、`DramaStudio.jsx` 179 / 18、`CanvasPage.jsx` 261 / 35、`DramaDetailPage` 136 / 4、`PromptAssistant` 122 / 7、`RefModManager` 88 / 4；连 `aria-label="缩小"` 都是中文 | ① 先修检查脚本：扫描 JSX 文本节点 + aria-label/title/placeholder 中未包 t() 的 CJK，输出 file:line（先 warn + 白名单，再收紧 fail）；② 按块补译：drama → canvas → PromptAssistant/三个弹窗 → storyboard；③ 短期兜底：EN 模式下未翻译区域给一行"此页尚未提供英文" |
| B7 | toast 是唯一错误通道：压住「上一步」、被 6 层遮罩压住、无上限、无关闭、4.2 秒消失 | S | `styles.css:1335-1338` `position:fixed; bottom:20px; left:20px; z-index:200` 正好压在创作台向导 footer；**z-index 200 低于 6 层遮罩**：ref-preview 300（styles.css:831）、modal-loading 310（:2085）、drama 320、compare 340（styles.css:3）、asset-picker 400（:1149）→ 素材选择器 / 对比视图 / 图库大图 / 加载遮罩打开时保存失败提示被遮住（功能 bug）；`api.js:253-266` 无上限无关闭、hover 不暂停；`useJobMonitor.js:117-139` 每个任务每次状态变化各发一条 | ① 位置改**顶中**：`top:64px; left:50%; translateX(-50%); width:min(460px,38vw)`，槽 `pointer-events:none`、单条 auto；② `--z-toast: 600`（须高于 `--z-popover 500`，见 C2）；③ 同屏 cap 3，超出折叠"还有 N 条"；每条带关闭、hover 暂停；④ 错误用 `role="alert"` + 顶栏"最近问题"持久列表；批量任务成功合并为 1 条；kind 前缀词双语 |
| B8 | 短剧列表 20 张卡完全同质，认不出"要继续做的那一集" | M | `drama.png`：全是「第X集 / 7 镜 · 46.1 秒 / 更新 今天 / 草稿」，无缩略图；删除是 hover 才显形的小图标（`styles.drama.css:2093-2100`） | ① 卡片顶部用该集第一镜成片（或首个角色参考图）做缩略图，`/api/thumb?job=&w=440`（2x），无图占位 `aria-label="尚无成片"`；② 加「已生成 3/7 镜」进度 + 状态色点（颜色+文字双编码）；③ 删除移出卡片；卡栅格 `minmax(168px,1fr) → minmax(220px,1fr)`（`styles.drama.css:2112`） |
| B9 | 隐藏工作流没有入口：视频续写只能从示例绕、还被扔进短剧创作；配音重制 / 局部重绘无处可选 | M | `shared/workflows.js:42/52/61/71` 四条 `hidden: true`；`CreatorPanel.jsx:369` `filter(!flow.hidden)`；`App.jsx:504-516` 示例 extend → `navigate("drama")`，而 extend 完整向导在 CreatorPanel；dub/edit 除复用旧任务外无任何入口 | ① 第 1 步网格下加折叠区「更多能力：视频续写 / 配音重制 / 局部重绘」（点开即 applyWorkflow，标注兼容/实验）；② 或第 3 步素材区加钩子按钮「从这段视频继续」；③ 示例跳转前给确认条说明原因 |

### C. 视觉系统补齐

| # | 问题 | 成本 | 证据 | 改法 |
|---|------|------|------|------|
| C1 | **3 个被引用的 CSS 变量从未定义** + `--prompt-ai-muted` 作用域错位 → 样式静默失效 | S | `--card`（styles.css:834 `.ref-preview-modal` 背景变透明）、`--danger`（drama.css:2464-2465 整条边框声明失效）、`--bg-hover`（drama.css:2410 选中态无底色）；`--prompt-ai-muted` 只在 `.prompt-ai-skills-menu` 内定义（drama.css:337）却在菜单外 17 处使用 → 助手辅助文字层级全部退化 | `--card→var(--panel)`、`--danger→var(--error)`、`--bg-hover→var(--bg-soft)`；`--prompt-ai-muted` 提到 `:root` 并入 `--text-tertiary`；加 CI 脚本扫 `var(--x)` 无定义即 fail |
| C2 | 圆角 / z-index / 断点 / 禁用态 / 间隔全无阶梯 | M | border-radius 18 种、z-index 20 种 0→10002、@media 断点 16 种（1280/1300/1320 几乎重合）、disabled 透明度 7 种、transition 13 种、box-shadow 14 种、109 条 gap 落在奇数 px | 5 档圆角（8 / 12 / 16 / 999，6 给 icon 盒）；**z-index 8 档定稿**：`topbar 80 / modal 100 / modal-stack 200 / modal-top 300 / modal-max 400 / popover 500 / modal-topmost 550 / toast 600`（`modal-topmost` 仅限"由下拉触发的全屏对话框"如 `.combo-modal-backdrop`，普通弹窗永远 `modal 100`；toast 600 必须高于 popover 500）；断点 3 档（≤1280 紧凑 / 1440 / 1680）；disabled `.45 + cursor:default`；transition 统一 `.15s ease`；间距刻度 4/6/8/12/16/20/24 |
| C3 | 强调色无 alpha ramp：68 处手写 `rgba(63,224,180,α)`，19 种 alpha | S | 全站 316 条硬编码 rgba，写法带不带空格混排；token 只有 `--accent-soft`(0.12) 与 `--accent-border`(0.4) | 5 档 `--accent-04/08/12/22/45`，warn/error 各 2 档；68 处按最接近档替换；之后禁裸 rgba |
| C4 | 弹窗三套基座：遮罩黑度、模糊、圆角、z-index 各自为政 | M | `.modal-backdrop` z100 / rgba(4,7,10,.72) / blur 4px（styles.css:1236）；`.examples-modal-backdrop` rgba(2,5,8,.84) / blur 5px；`.ref-preview-modal-backdrop` z300 圆角 14px；宽度 560/700/680/1180 各写一遍；19 个 jsx 各自拼弹窗 | 抽 `src/ui/Modal.jsx`（backdrop + card + header/body/footer + width 档 sm560/md700/lg1000/xl1180），遮罩统一 `rgba(3,6,9,.78)` + blur 6px + `--z-modal` + `--r-lg`；先迁 SettingsModal / AIConfigModal / ModelDownloadModal（与 B4 同一件事，一起做） |
| C5 | 图标不是体系：10 个 Unicode 码点 + 全站仅 9 处内联 SVG | M | `shared/workflows.js` 图标 `✦ ⇥ ◉ ▣ ▤ ↠ ♫ ◌ ▧ ⤢` 来自三个不同 Unicode block；按钮字形 `✕`×25、`＋`×25、`✓`×8、`→`×9、`▶`×5；`◌ ▧ ⤢` 在 10–13px 下辨识度低、换机字体回退就变样 | `src/ui/icons.jsx`，固定 16/20 尺寸、stroke 1.6、currentColor；先替换 10 个 workflow 图标 + ✕/＋/✓/→ 四个高频字形（手写 14 个 SVG，零依赖） |
| C6 | 无全局焦点环；两处在 `:focus-visible` 主动 `outline:none` | S | 无通用 `:focus-visible{outline}`，只有 17 条零散规则，**library.css 与 compare.css 为 0**；`.menu-popover button:focus-visible{outline:none}`（styles.css:185）、`.drama-episode-card:focus-visible{outline:none}`（drama.css:2119-2121）→ 焦点与 hover 同态 | 全局 `:focus-visible{outline:2px solid var(--accent); outline-offset:2px}`；输入类 `box-shadow:0 0 0 3px var(--accent-soft)`；删两处 outline:none；hover 不再用 accent-border 冒充焦点 |
| C7 | 空态 9 套 / 骨架 2 套 / 加载 3 套，没有共享组件 | M | `.stage-empty` 等 9 个类散在 4 个 css；`.drama-skeleton-line` 带 w-20/w-45/w-70 一次性工具类；`.library-skeleton-line` 另一套；`.loading-ring` / `.view-loading-spinner` / `.drama-spinner` | `src/ui/` 三原子：`<Empty>`（icon 24 / 标题 13-600 / 提示 12 / 最多 1 主按钮 / min-h 160）、`<Skeleton>`（8px 圆角 + 1.4s shimmer）、`<Loader>`；先替换 library / examples / canvas |
| C8 | 创作台 H1 完全没有样式，走浏览器默认 26px/700 | S | 全 CSS 无 `.creator-heading h1`、无全局 h1 规则、无 reset → `CreatorPanel.jsx:318` 的 `<h1>` 按 UA 2em 渲染；对比 creator.png 与 drama.png 标题大小明显不同；`.eyebrow` 三套写法（10.5/11/10px） | tokens 后加 typography base：`h1{font-size:var(--fs-h1);font-weight:600;letter-spacing:-.01em;margin:0}`；四页标题统一规格；`.eyebrow` 收敛 11px/0.18em/700 一处 |
| C9 | 缩略图固守 16:10 + cover，竖屏产出被裁掉大半 | M | `.library-thumb{aspect-ratio:16/10}`（styles.css:1056）+ `object-fit:cover`；短剧封面 16/9；示例 16/8.9；而支持的画幅 9:16 排第一（ `shared/api.js:169-176`） | 抽 `<Thumb ratio="auto">` 供 library / drama / 画布节点共用（只做一套）：按真实比例或 4:3 容器 + `contain` + `--panel-deep` 底；2x 请求 `thumbUrl(jobId, w=round(cssWidth*2))`，上限 720；无图占位必须有**可见文案 + `aria-label="尚无成片"`**（EN "No render yet"），复用 `<Empty>` 紧凑档而非纯灰 icon；示例封面改 16/9；骨架比例跟随 |

### D. 架构拆分（按风险/收益排序，各一个 PR）

| # | 拆分 | 成本 | 现状 | 边界与顺带收益 |
|---|------|------|------|---------------|
| D1 | App.jsx → `useCreatorForm()` | L | `App.jsx` 1373 行 / 21 useState / 8 effect，把 ~400 行创作台表单状态与 payload/validate 一起堆着 | 迁出 creative / loras / refs / firstFrame / lastFrame + collectPayload / validate / precheck；App 只留 view / 导航 / 弹窗开关。也是 P0-1 的落点 |
| D2 | CreatorPanel → CreativeContext | M | `CreatorPanel.jsx` 936 行 + `AdvancedPanel` 655 行靠 props 传 `set` 打穿 4 层 | Context value 用 useMemo 锁；顺手抽重复工具：`formatDate×3`（RecentTasksPanel:9 / LibraryAssetPicker:22 / LibraryPage:88）、`formatElapsed×3`（OutputPanel:74 / RecentTasksPanel:20 / LibraryPage:77）、`useLiveElapsed×2`（且每行一个 1s setInterval）→ `shared/format.js` + 单 ticker |
| D3 | CanvasPage 按指针/任务/渲染切 | L | `CanvasPage.jsx` 3191 行 = 1 个组件 / 31 useState | `useCanvasPointer`（拖动/平移/选框/连线/minimap ~600 行）、`useCanvasJobsSync`（:400-449）、`<CanvasToolbar>/<CanvasMinimap>/<CanvasGenPanel>`；目标 800 行、state ≤10 |
| D4 | DramaStudio 按 tab 拆 | L | `DramaStudio.jsx` 2205 行 / 35 useState / 20 effect | 列表/剧集/分镜/素材/合成各自归位；**删掉 `DramaStudio.jsx:858` 的 4s setInterval 本地轮询**（SSE `/api/events` 已在推同一批数据，:229 还把 jobs 拷进 local libraryJobs） |

---

## P2 · 打磨项

| # | 问题 | 成本 | 要点 |
|---|------|------|------|
| E1 | CSS 归属失真：`styles.drama.css` 41% 规则不是 drama | L（可增量） | 740 条规则中 306 条首选择器不含 `drama-`（`.prompt-ai-*` 71 类、`.ai-config-*` 20 类、`.llm-vram-*` 10 类、`.brief-composer-*` 9 类、5 个 `.canvas-gen-ai-*` 及全局 modal 覆写）；`styles.css:2` 用 `@import` 决定层叠胜负。拆为 `prompt-ai.css / brief.css / ai-config.css / modal.css / canvas-gen.css`，`@import` 改 `main.jsx` import 列表；顺手把 `#090d11`×30、`#060a0d`×21 换回 token |
| E2 | CSS 全量首屏 + 死样式 + 重复选择器 | S/M | 单一 `index.css` 259,512B / 40,976 gz，创作台首屏解析 730 个 drama/canvas/library 规则；1306 个 class 中 120 个在 src 找不到（.history-panel/.wizard-steps-4/.mode-tab/.generate-dock…约 9%）；115 个选择器重复声明（.creator-panel×3、.workflow-grid×3…）。把 3 个路由级 `@import` 移到对应 lazy 组件 JS 里（Vite 自动按 chunk 出 CSS），首屏 CSS 约降到 150KB raw |
| E3 | 分镜列表 `key={index}` + moveShot 交换 → 焦点/输入错位 | S/M | `StoryboardEditor.jsx:225` `key={index}`，上/下移按钮就在卡头（:226-231），镜头对象无稳定 id → 点「上移」焦点留在原 DOM 节点、中文输入法组字时重排可能打断输入。建镜头时加 `id: crypto.randomUUID?.() ?? ++uid`（addShot / splitStoryboardFromPrompt / applyTemplate 三处），key 换 `shot.id` |
| E4 | 顶栏「设置」齿轮里装的不是设置，5 个入口平权，危险清理混中间 | S | `Topbar.jsx:254-282`：模型路径（实际打开整个 SettingsModal 4 个 tab）/ 升级引擎 / AI 模型 / 提示词技能 / 清理素材缓存（不可逆）；`role="menu"` 但无方向键 roving。按组重写：环境与引擎（设置 / 升级引擎 / 释放显存）· 模型 · AI 与提示词 · 存储（危险色+数量预览）；或换普通 button 列表 |
| E5 | 小字、动效、表单可访问性 | M | 字体 10–11px 共 460 处；`prefers-reduced-motion` 全仓 0 处但 13 个 @keyframes 常驻；SettingsModal 12 处 / CreatorPanel 8 处 `<label>` 无 htmlFor；`Select.jsx:212-230` combobox 无 aria-controls / option id / aria-activedescendant | 字号下限 12px（见 P0-5）；全局 reduced-motion 兜底 + 手工静态化 5 个状态指示动画（shimmer / chip-pulse / pulse / drama progress-pulse / lazy-spin），**静态化后同区域必须保留"生成中/加载中"文案**；label 补 htmlFor+id、错误加 aria-invalid/describedby；Select 补 combobox 语义 |
| E6 | 示例页 30 个示例无一张成品图，只有渐变封面；彩色块是全站唯一彩色区、音量盖过 CTA | M | `ExamplePage.jsx:48-58` 封面是 `tone-*` 渐变；examples.js 30 条无 media/thumb 字段；`.example-cover` 6 组色（styles.library.css:226-238） | 给每个示例补 1 张官方成品/首帧截图进 `public/examples/`；卡片补预计耗时；6 组色收敛 3 组并降饱和 25–30%；主操作升为实心 accent 按钮 |
| E7 | 静态产物无压缩 / ETag / 内容 hash | S（一个 PR） | `http.py:_serve_path` 只处理 Range，无 Content-Encoding / ETag / 304；`_serve_static` 传 `cache_control="no-cache"`（http.py:553），文件名固定 `app.js`。[name].js —— no-cache 却无验证器 = 永远拿不到 304，每次刷新全量重传 1.07MB 未压缩 | ① ETag（size+mtime 或 sha1 前 16）+ If-None-Match→304；② 预压缩 `.gz` 按 Accept-Encoding 直出；③ 可选 `[name].[hash].js` + immutable |
| E8 | 构建产物入库 + diff 噪声 | S | 27 个产物文件（含 420KB app.js）随源码提交；`.gitattributes` 未给 `webui/static/*.js|*.css` 加 `-diff`，PR 会糊一屏压缩代码 | 加 `-diff`；CI 一致性检查保留，`if: github.event_name == 'pull_request'` 避免每次 push 重复构建 |
| E9 | **全局快捷键守卫失效**：非模态下拉展开或 3 个浮层打开时，按 1–5 / `/` 会切页 | S | `App.jsx:210-213` `typing` 只认 `INPUT/TEXTAREA/SELECT`，而 `ui/Select.jsx` 是自绘 combobox（:218 role=combobox、:242 role=listbox、:271 role=option，全为 div/button）→ 创作台任意下拉展开按 2/3/5 直接 `navigate()`（随时可复现）；`App.jsx:222` 枚举 6 个 `*-backdrop` 类名，漏了 `drama-asset-preview-backdrop`（dramaParts.jsx:1176）、`picker-backdrop`（SettingsModal.jsx:158）、`prompt-viewer-backdrop`（PromptViewer.jsx:63）→ 浮层开着时切页 | 两段判定合并为语义判定：`target.closest("[role=listbox],[role=combobox],[role=dialog],[data-overlay]")` + `isContentEditable`；统一标记换成 `data-overlay` 时可与 B4 的 `<Modal>` 合并，但**修守卫要在抽壳之前**（判定依据只改一次，测试点分离） |

---

## 澄清项（评审中已证伪的旧线索，避免重复排查）

- **eslint 全绿**：当前 HEAD `npx eslint src tests` 退出 0、0 error / 0 warn；此前"en.js 1801-1840、appHelpers.js 282-283 重复键报错"不成立。
- **已有按页拆包**：`App.jsx:19-32` 已有 12 处 `React.lazy` + `Suspense`，并有 `requestIdleCallback` 空闲预取（`App.jsx:186-200`）。包体问题在首屏静态依赖（A5/A6）而非缺 lazy。
- **安全 / 隐私未发现问题**：Host 白名单 + Origin 校验 + Sec-Fetch-Site 兜底（`http.py:204, 394-425`）；`_read_json` 强制 `application/json` 且限长（`http.py:445-460`）；静态目录 resolve + parents 越界检查；前端 0 处 `dangerouslySetInnerHTML` / `innerHTML` / `eval`，4 处 `target=_blank` 全带 `rel="noreferrer"`；12 处 localStorage / JSON.parse 读取全部包了 try/catch；字体用系统栈无外链。可选：`index.html` 加 CSP（收益低，可不做）。

---

## 视觉规范速查（建议写入 `docs/design-tokens.md`）

1. **类型**：字号 6 档（12 / 13 / 14 / 16 / 20 / 24），行高 3 档（1.35 / 1.55 / 1.7），字重 3 档（400 / 600 / 700）；CJK 下限 12px（micro 11 仅 mono 数值），10–11.5px 一期清零。
2. **颜色**：语义三档 `--text-primary / secondary / muted` + accent alpha ramp（04 / 08 / 12 / 22 / 45）；token 之外不写裸 hex / rgba；CI 用 stylelint 守住。
3. **形状**：圆角 8（按钮+输入）/ 12（卡片）/ 16（面板+弹窗）/ 999（胶囊）；阴影 3 档：rest 0 / hover `0 10px 24px rgba(0,0,0,.28)` / modal `0 24px 70px rgba(0,0,0,.6)`。
4. **间距**：刻度 4 / 6 / 8 / 12 / 16 / 20 / 24，禁 3 / 5 / 7 / 9；页面栅格 padding 16，面板头 16，卡片 12。
5. **状态**：focus-visible 全局 2px accent + offset 2（输入类改 3px accent-soft 光环，与 hover 互斥）；disabled `opacity .45 + cursor default`；空态 / 骨架 / 加载各只保留 1 个原子组件。
6. **层级**：z-index 仅 8 档：topbar 80 / modal 100 / modal-stack 200 / modal-top 300 / modal-max 400 / popover 500 / modal-topmost 550（仅"由下拉触发的全屏对话框"）/ toast 600。
7. **动效降级**：被 `prefers-reduced-motion` 停掉的动画若承担状态表达，必须在同区域保留可见文字状态（不只 aria）。受影响 5 处：chip-shimmer / chip-pulse（已有 aria-busy + data-state，合格）/ pulse（live，styles.css:956）/ progress-pulse（drama.css:1412，仅 filter brightness，进度数值由 track span 的 width 表达，停动画零信息损失，只需补「生成中」）/ lazy-spin（styles.css:2091，补「加载中」）。
8. **工作流栅格**：基础 2 列；`≥1750px` 3 列；`≤760px` 1 列；缩略图请求 `w=round(cssWidth×2)` 封顶 720（后端 `thumbnails.py:40-41` MAX_WIDTH=960，安全）。

---

## 建议落地顺序

**第 1 批（1–2 天，止血）**：P0-2 LibraryPage 依赖 → P0-4 预检接按钮 → B2/B3 两处确认 + 作品库 ■/✕ → C1 三个未定义变量 → B7 toast 顶中 + z 600 → A1 ErrorBoundary。
**第 2 批（约 1 周，体验与性能地基）**：P0-1 jobStore → P0-3 hash 路由 + 草稿 → A3 exhaustive-deps 开 warn → A4 SSE 测试 → C6 焦点环 → C8 H1 → C4+B4 共享 Modal。
**第 3 批（2–3 周，设计系统）**：P0-5/P0-6 tokens.css（先拆 `--faint` 文字/非文字再提亮，带 stylelint）→ C2/C3 → P0-7 首屏瘦身 → C5 图标 → C7 空态三件套 → C9 Thumb。
**第 4 批（持续）**：A5/A6 包体优化 → B1 长任务等待 → B8 短剧卡 → B6 英文补齐 → D1–D4 拆分 → E 组。

> 本报告仅为评审建议，未对仓库做任何改动。需要落地时按条目编号分派给对应角色即可。
