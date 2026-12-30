import React, { Suspense, lazy } from "react";
import { PromptTemplatePicker } from "./PromptTemplatePicker.jsx";
import { PromptViewer } from "../ui/PromptViewer.jsx";
import { Select } from "../ui/Select.jsx";
import { RefModPicker } from "./RefModPicker.jsx";
import { UpscaleOptions } from "./UpscalePanel.jsx";
import { basename } from "../shared/api.js";
import { WatermarkControls, normalizedRefKind, storyboardSeconds } from "./creatorParts.jsx";
import { useI18n } from "../i18n/i18n.jsx";

const StoryboardEditor = lazy(() => import("../storyboard/StoryboardEditor.jsx").then((module) => ({ default: module.StoryboardEditor })));

export function CreatorStepPrompt({ activeWorkflow, alignedFrames, applyPromptTemplate, availablePromptTemplates, changePromptLanguage, clearPrompt, creative, dubInputRef, extendInputRef, fileInputRef, firstFrame, frameTargetRef, lastFrame, onDubFile, onExtendFile, onFiles, onOpenRefModManager, onPromptLanguageChange, promptLanguage, refBadges, refSort, refmods, refs, resolution, selectedSwapModel, set, setFirstFrame, setFrameLibraryTarget, setLastFrame, setLibraryPickerOpen, setPreviewRef, setPromptAssistantOpen, setRefs, showCharacter, showDub, showExtend, showFrames, showPromptTemplates, showReferences, showStoryboard, showUpscale, watermarkMediaKind }) {
  const { t } = useI18n();
  const extendIsLatent = /\.safetensors$/i.test(creative.extendClip || creative.extendClipName || "");
  return (
    <>
          <div className="wizard-pane">
            {showUpscale ? (
              <>
                <UpscaleOptions creative={creative} set={set} resolution={resolution} />
                <WatermarkControls
                  creative={creative}
                  set={set}
                  mediaKind={watermarkMediaKind}
                  note={t("超分任务会在放大完成后叠加水印。")}
                />
              </>
            ) : (
              <>
            {showExtend && (
              <div className="section-card extend-card">
                <div className="section-title-row">
                  <div>
                    <h2>{t("视频续写")}</h2>
                    <span className="section-meta">{t("从上一段视频的结尾继续生成")}</span>
                  </div>
                  {creative.extendClip ? <span className="extension-badge">{t("已添加")}</span> : null}
                </div>
                {creative.extendClip ? (
                  <div className="extend-selected">
                    {creative.extendClipUrl && !extendIsLatent ? (
                      <video src={creative.extendClipUrl} muted preload="metadata" />
                    ) : (
                      <span className="extend-file-mark">{extendIsLatent ? "◈" : "▶"}</span>
                    )}
                    <div>
                      <strong title={creative.extendClip}>{creative.extendClipName || basename(creative.extendClip)}</strong>
                      <span>{creative.extendClip}</span>
                    </div>
                    <button type="button" className="mini-button danger-button"
                      onClick={() => set({ extendClip: "", extendClipName: "", extendClipUrl: "" })}>{t("移除")}</button>
                  </div>
                ) : (
                  <div
                    className="drop-zone compact-drop"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      onExtendFile(event.dataTransfer.files?.[0]);
                    }}
                    onClick={() => extendInputRef.current?.click()}
                  >
                    <strong>{t("添加前续视频")}</strong>
                    <span>{t("拖拽或点击上传 MP4 / MOV / WEBM / MKV 或 .safetensors 潜变量")}</span>
                    <input ref={extendInputRef} type="file" accept="video/*,.safetensors" hidden
                      onChange={(event) => {
                        onExtendFile(event.target.files?.[0]);
                        event.target.value = "";
                      }} />
                  </div>
                )}
                <div className="extend-options-grid workflow-extend-options">
                  <label htmlFor="extend-frames-input"><span>{t("续写帧数")}</span><input id="extend-frames-input" type="number" min="0" value={creative.extendFrames}
                    placeholder={t("自动")} onChange={(event) => set({ extendFrames: event.target.value })} /></label>
                  <label htmlFor="extend-at-input"><span>{t("衔接帧索引")}</span><input id="extend-at-input" type="number" min="0" value={creative.extendAt}
                    placeholder={t("自动")} onChange={(event) => set({ extendAt: event.target.value })} /></label>
                  <label htmlFor="extend-side-select"><span>{t("衔接端")}</span>
                    <Select id="extend-side-select" size="sm" value={creative.extendSide || ""}
                      onChange={(event) => set({ extendSide: event.target.value })}>
                      <option value="">{t("自动")}</option>
                      <option value="head">{t("头部 :head")}</option>
                      <option value="tail">{t("尾部 :tail")}</option>
                    </Select></label>
                  <label className="switch-row inline" htmlFor="extend-no-audio-toggle"><span><strong>{t("不沿用音频")}</strong></span>
                    <input id="extend-no-audio-toggle" type="checkbox" checked={creative.extendNoAudio}
                      onChange={(event) => set({ extendNoAudio: event.target.checked })} />
                    <span className="switch-track" /></label>
                  <label className="switch-row inline" htmlFor="extend-soft-toggle"><span><strong>{t("软引导 :soft")}</strong></span>
                    <input id="extend-soft-toggle" type="checkbox" checked={creative.extendSoft}
                      onChange={(event) => set({ extendSoft: event.target.checked })} />
                    <span className="switch-track" /></label>
                </div>
                <small className="workflow-help">{t("故事板与续写不能同时使用；局部重绘与续写同时使用时需开启软引导。")}</small>
              </div>
            )}

            {showDub && (
              <div className="section-card dub-card">
                <div className="section-title-row">
                  <div>
                    <h2>{t("配音重制")}</h2>
                    <span className="section-meta">{t("锁定原视频画面，只生成新的音频轨")}</span>
                  </div>
                  {creative.dub ? <span className="extension-badge">{t("已添加")}</span> : null}
                </div>
                {creative.dub ? (
                  <div className="extend-selected">
                    {creative.dubUrl ? (
                      <video src={creative.dubUrl} muted preload="metadata" />
                    ) : (
                      <span className="extend-file-mark">♫</span>
                    )}
                    <div>
                      <strong title={creative.dub}>{creative.dubName || basename(creative.dub)}</strong>
                      <span>{creative.dub}</span>
                    </div>
                    <button type="button" className="mini-button danger-button"
                      onClick={() => set({ dub: "", dubName: "", dubUrl: "" })}>{t("移除")}</button>
                  </div>
                ) : (
                  <div
                    className="drop-zone compact-drop"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      onDubFile(event.dataTransfer.files?.[0]);
                    }}
                    onClick={() => dubInputRef.current?.click()}
                  >
                    <strong>{t("添加要配音的视频")}</strong>
                    <span>{t("拖拽或点击上传 MP4 / MOV / WEBM / MKV")}</span>
                    <input ref={dubInputRef} type="file" accept="video/*" hidden
                      onChange={(event) => {
                        onDubFile(event.target.files?.[0]);
                        event.target.value = "";
                      }} />
                  </div>
                )}
                <small className="workflow-help">
                  {t("提示词描述对白、音效与环境声；Tela 会锁定源视频并重新生成音频。输出为带新音轨的视频，适合后期配音。")}
                </small>
              </div>
            )}

            {showReferences && (
              <>
                <div
                  className="drop-zone library-drop"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <span className="frame-empty-icon" aria-hidden="true">＋</span>
                  <strong>{t(activeWorkflow.mode === "image" ? "添加参考图片" : showCharacter ? "添加角色参考素材" : "添加参考素材")}</strong>
                  <span>
                    {t("拖拽到此处，或点击上传")}{t(activeWorkflow.mode === "image" ? "图片" : showCharacter ? "角色图片、视频或音频" : "图片、视频和音频")}
                  </span>
                  <input ref={fileInputRef} type="file" multiple hidden
                    accept={activeWorkflow.mode === "image" ? "image/*" : "image/*,video/*,audio/*"}
                    onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
                  <button
                    type="button"
                    className="frame-library-link"
                    onClick={(e) => { e.stopPropagation(); setLibraryPickerOpen(true); }}
                  >
                    {t("从作品库选择")}
                  </button>
                </div>
                {activeWorkflow.mode === "image" && (
                  <small className="workflow-help">
                    {t("人物换脸/换装建议上传两张图：第 1 张人物，第 2 张服装或造型；提示词中用")} <code>&lt;Picture 1&gt;</code>、<code>&lt;Picture 2&gt;</code> {t("明确引用。")}
                  </small>
                )}
                {showCharacter && (
                  <small className="workflow-help">
                    {t("先放人物图或选择 RefMod，再上传一段表演视频。上传视频后会自动匹配横竖画幅、约 0.57 MP 输出与 24 FPS 帧数；不要再上传第二段视频。")}
                  </small>
                )}

                {refs.length > 0 && (
                  <>
                    <small className="workflow-help">
                      {t("拖动素材卡片右下角的 ⠿ 可调整顺序；排列顺序就是")} <code>{"<Picture 1>"}</code>、<code>{"<Picture 2>"}</code> {t("的编号。")}
                    </small>
                    <div className="ref-grid">
                      {refs.map((ref, idx) => {
                        const badge = refBadges[idx] || { kind: normalizedRefKind(ref), label: "图片1" };
                        return (
                        <div
                          key={ref.path || ref.name}
                          className={`ref-card${refSort.dragIndex === idx ? " sorting-dragging" : ""}${refSort.overIndex === idx ? " sorting-over" : ""}`}
                          title={`${t("点击预览")} · ${ref.name}`}
                          {...refSort.dropProps(idx)}
                        >
                          <button
                            type="button"
                            className="ref-preview"
                            title={t("点击预览大图 / 播放视频")}
                            onClick={() => setPreviewRef(ref)}
                          >
                            {ref.kind === "image" && ref.url ? (
                              <img src={ref.url} alt={ref.name} />
                            ) : ref.kind === "video" && ref.url ? (
                              <video src={ref.url} muted preload="metadata" />
                            ) : (
                              <span className="ref-audio-mark">♪</span>
                            )}
                            <span className={`ref-kind-badge ref-kind-${badge.kind}`}>
                              {badge.label}
                            </span>
                            <span className="ref-preview-hint">{t("点击预览")}</span>
                          </button>
                          <div className="ref-card-foot">
                            <span className="ref-name">{ref.name}</span>
                            <span className="sort-handle ref-sort-handle" aria-label={t("拖动排序")} {...refSort.handleProps(idx)}>⠿</span>
                          </div>
                          <button
                            type="button"
                            className="ref-remove"
                            title={t("移除素材")}
                            aria-label={t("移除素材 {name}", { name: ref.name })}
                            onClick={() => setRefs((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            ✕
                          </button>
                        </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}

            {showCharacter && (
              <details className="section-card character-card">
                <summary className="section-title-row character-card-summary">
                  <div>
                    <h2>{t("角色一致性")}</h2>
                    <span className="section-meta">{t("参考图负责外观，RefMod 负责可复用的角色身份")}</span>
                  </div>
                  <span className="character-card-summary-right">
                    <span className="workflow-badge">RefMod</span>
                    <span className="character-card-chevron" aria-hidden="true">⌄</span>
                  </span>
                </summary>
                <div className="character-card-body">
                <RefModPicker
                  value={creative.refmods}
                  onChange={(value) => set({ refmods: value })}
                  refmods={refmods}
                  onManage={onOpenRefModManager}
                />
                <div className="wizard-info-card workflow-info">
                  <strong>{t("外观完全参考人物图 / RefMod")}</strong>
                  <span>{t("脸、发型、体型与整套服装、鞋和配饰全部来自人物图或 RefMod，无需另写外观描述。套用提示词模板即可。")}</span>
                </div>
                {selectedSwapModel ? (
                  <div className="wizard-info-card workflow-info">
                    <strong>{t("换人管线已就绪")}</strong>
                    <span>
                      {t("当前将使用 H3 Ref2VA：{name}。参考视频提供动作与镜头，脸、发型、体型和完整服装来自人物图或 RefMod。", { name: selectedSwapModel.name })}
                    </span>
                  </div>
                ) : (
                  <div className="wizard-info-card workflow-info swap-model-missing">
                    <strong>{t("缺少可用的换人主模型")}</strong>
                    <span>{t("请先安装 Singularity / H3 Ref2VA INT8 换人主模型。")}</span>
                  </div>
                )}
                <div className="character-recipe">
                  <strong>{t("推荐用法")}</strong>
                  <span>{t("换人时参考视频请选原片：人物图或 RefMod 负责身份，视频负责动作、机位与场景；输出画幅会按视频自动匹配到约 0.57 MP。")}</span>
                </div>
                </div>
              </details>
            )}

            {showFrames && (
              <div className="frame-drop-grid">
                {[
                  ["first", "首帧", firstFrame, setFirstFrame],
                  ["last", "尾帧", lastFrame, setLastFrame],
                ].map(([position, label, current, setter]) => (
                  <div key={position}
                    className={`drop-zone frame-drop${current ? " has-preview" : ""}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); frameTargetRef.current = setter; onFiles(e.dataTransfer.files, setter); }}
                    onClick={() => { frameTargetRef.current = setter; fileInputRef.current?.click(); }}>
                    {current ? (
                      <>
                        <div className="frame-preview">
                          {current.url ? <img src={current.url} alt={current.name} /> : <span>{t("已上传")}</span>}
                        </div>
                        <div className="frame-caption">
                          <strong>{t(label)}</strong>
                          <span title={current.name}>{current.name}</span>
                          <button type="button" className="frame-library-swap"
                            title={t("从作品库更换{label}", { label: t(label) })}
                            onClick={(e) => { e.stopPropagation(); setFrameLibraryTarget(position); }}>
                            {t("作品库")}
                          </button>
                        </div>
                        <button type="button" className="frame-remove" title={t("移除图片")}
                          aria-label={t("移除{label}图片", { label: t(label) })}
                          onClick={(e) => { e.stopPropagation(); setter(null); }}>✕</button>
                      </>
                    ) : (
                      <>
                        <span className="frame-empty-icon" aria-hidden="true">＋</span>
                        <strong>{t(label)}</strong>
                        <span>{t("拖拽或点击上传图片")}</span>
                        <button type="button" className="frame-library-link"
                          onClick={(e) => { e.stopPropagation(); setFrameLibraryTarget(position); }}>
                          {t("从作品库选择")}
                        </button>
                      </>
                    )}
                  </div>
                ))}
                <input ref={fileInputRef} type="file" accept="image/*" hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
              </div>
            )}

            <div className="section-card">
              <div className="section-title-row">
                <div>
                  <h2>{t("提示词")}</h2>
                  <span className="section-meta">
                    {t(showDub
                      ? "描述新的对白、音色、环境声与配乐；画面来自已上传视频"
                      : creative.storyboardEnabled
                      ? "当前作为故事板统一风格说明，可留空后逐镜填写"
                      : "描述主体、动作、镜头、环境、光线与声音")}
                  </span>
                </div>
              </div>
              <div className="form-field">
                <div className="prompt-field-head">
                  <label htmlFor="creator-prompt-input">{t(showDub ? "音频/对白提示词" : creative.storyboardEnabled ? "统一风格提示词（可选）" : "正向提示词")}</label>
                  <div className="prompt-head-tools">
                    <button
                      type="button"
                      className="prompt-tool-button prompt-tool-ai"
                      onClick={() => setPromptAssistantOpen(true)}
                      title={t("优化当前提示词，或根据一句话生成提示词")}
                    >
                      {t("AI 优化")}
                    </button>
                    <button
                      type="button"
                      className="prompt-tool-button"
                      onClick={() => clearPrompt("prompt", t("提示词"))}
                      disabled={!String(creative.prompt || "").trim()}
                      title={t("清空正向提示词")}
                    >
                      {t("清空")}</button>
                    <PromptViewer
                      label={t(showDub ? "音频/对白提示词" : creative.storyboardEnabled ? "统一风格提示词" : "正向提示词")}
                      value={creative.prompt}
                      onChange={(value) => set({ prompt: value })}
                      placeholder={t("描述主体、动作、镜头、环境、光线与声音…")}
                    />
                  </div>
                </div>
                <textarea id="creator-prompt-input" rows="4" value={creative.prompt} onChange={(e) => set({ prompt: e.target.value })}
                  aria-invalid={!showUpscale && !creative.storyboardEnabled && !String(creative.prompt || "").trim() ? true : undefined}
                  aria-describedby={!showUpscale && !creative.storyboardEnabled && !String(creative.prompt || "").trim() ? "creator-prompt-required" : undefined}
                  placeholder={t("描述主体、动作、镜头、环境、光线与声音…")} />
                {!showUpscale && !creative.storyboardEnabled && !String(creative.prompt || "").trim() ? (
                  <small id="creator-prompt-required" className="field-error" role="alert">{t("缺提示词")}</small>
                ) : null}
              </div>
              {showPromptTemplates && (
                <PromptTemplatePicker
                  templates={availablePromptTemplates}
                  onApply={applyPromptTemplate}
                  language={promptLanguage}
                  onLanguageChange={changePromptLanguage}
                  hint={t("中文 / English 会切换实际写入的提示词语言；套用模板后切换语言，会直接把未手改的模板提示词重写为对应语言。点击模板会先清空当前提示词，再完整写入模板内容；【占位符】会自动换成可编辑的中性默认值，音频模式会按模板建议同步，时长、比例与采样参数不变。")}
                />
              )}
              <div className="form-field">
                <div className="prompt-field-head">
                  <label htmlFor="creator-negative-prompt-input">{t("负向提示词")}</label>
                  <div className="prompt-head-tools">
                    <button
                      type="button"
                      className="prompt-tool-button"
                      onClick={() => clearPrompt("negativePrompt", t("负向提示词"))}
                      disabled={!String(creative.negativePrompt || "").trim()}
                      title={t("清空负向提示词")}
                    >
                      {t("清空")}</button>
                    <PromptViewer
                      label={t("负向提示词")}
                      value={creative.negativePrompt}
                      onChange={(value) => set({ negativePrompt: value })}
                      placeholder={t("描述不希望出现的画面元素、文字或瑕疵…")}
                    />
                  </div>
                </div>
                <textarea id="creator-negative-prompt-input" rows="2" value={creative.negativePrompt} onChange={(e) => set({ negativePrompt: e.target.value })}
                  placeholder={t("描述不希望出现的画面元素、文字或瑕疵…")} />
              </div>
            </div>

            <WatermarkControls
              creative={creative}
              set={set}
              mediaKind={watermarkMediaKind}
            />

            {showStoryboard && (
              <div className="wizard-info-card workflow-info">
                <strong>{t("分段故事板")}</strong>
                <span>{t("在「提示词与素材」的「分段故事板」编辑器里逐镜填写提示词、时长、承接关系、seed 与 RefMod；每镜会通过 --shots 连续渲染。")}</span>
              </div>
            )}

            {showStoryboard && (
              <Suspense fallback={<div className="lazy-block-loading">{t("正在加载故事板编辑器…")}</div>}>
                <StoryboardEditor
                  creative={creative}
                  set={set}
                  refmods={refmods}
                  promptLanguage={promptLanguage}
                  onPromptLanguageChange={onPromptLanguageChange}
                  targetSeconds={
                    creative.storyboardEnabled
                      ? storyboardSeconds(creative.storyboard)
                      : alignedFrames / 24
                  }
                />
              </Suspense>
            )}

            </>
            )}
          </div>
    </>
  );
}
