import React, { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { Select } from "../ui/Select.jsx";
import { ASPECTS, SAMPLERS, VIDEO_MEGAPIXELS, basename } from "../shared/api.js";
import { alignDramaModelForCheckpoint, quantForCheckpoint } from "./dramaHelpers.js";
import { resolveDramaImageSettings } from "./dramaModelUtils.js";
import { useFocusTrap } from "../shared/useFocusTrap.js";

/**
 * 短剧项目设定面板：统一影像风格 + 「视频生成 / 图片生成」两个页签，
 * 视频与图片各自选择自己的模型、采样参数与画质。
 *
 * 从 DramaDetailPage 抽出的纯展示子组件，props 由父组件透传。
 */
export function DramaOverviewSettings({
  project,
  settingsOpen,
  setSettingsOpen,
  storyboardLocked,
  modelLabel,
  setCurrentProject,
  changePrecision,
  applyVideoPreset,
  applyRecommendedProfile,
  models,
  videoCheckpoints,
  imageCheckpoints = [],
  chainedUpscale,
  setChainedUpscale,
  upscaleModels,
  upscalerFamily,
}) {
  const { t } = useI18n();
  const [settingsTab, setSettingsTab] = useState("video");
  const closeSettings = () => setSettingsOpen(false);
  const trapRef = useFocusTrap(Boolean(settingsOpen), closeSettings);
  // 抽屉打开时锁住背景滚动，关闭后恢复。
  useEffect(() => {
    if (!settingsOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [settingsOpen]);
  const steps = String(project.model?.steps || "6");
  const qualityTier = steps === "4" ? "fast" : steps === "8" ? "high" : steps === "6" ? "balanced" : "";
  const qualityOptions = [
    ["fast", "极速 · 4 步", () => applyVideoPreset(4), t("速度优先：会同步匹配主模型、文本编码器、采样器和 LoRA。")],
    ["balanced", "均衡 · 6 步", applyRecommendedProfile, t("一键套用 6 步均衡模型与匹配精度，并关闭逐镜预览确认；画幅、像素、风格与超分设置保持不变")],
    ["high", "画质 · 8 步", () => applyVideoPreset(8), t("画质优先：会同步匹配主模型、文本编码器、采样器和 LoRA。")],
  ];
  const imageModel = project.image_model && typeof project.image_model === "object" ? project.image_model : {};
  const imageResolved = resolveDramaImageSettings(project, models);
  const imageCheckpoint = String(imageModel.checkpoint || "").trim() || imageResolved?.checkpoint || "";
  const imageKnown = !imageCheckpoint || imageCheckpoints.some((item) => item.path === imageCheckpoint);
  const imageSampler = String(imageModel.sampler || "").trim() || imageResolved?.sampler || "euler";
  const imageSteps = String(imageModel.steps ?? "").trim() || String(imageResolved?.steps || 6);
  const imageCfg = String(imageModel.cfg ?? "").trim() || String(imageResolved?.cfg ?? 1);
  const setImageModel = (patch) => setCurrentProject({
    ...project,
    image_model: { ...imageModel, ...patch },
  });
  const sheetQuality = ["draft", "standard", "hd"].includes(project.sheet_quality) ? project.sheet_quality : "standard";
  // T3.3：高级参数区出现非默认值时在 summary 上显示「已修改」小点。
  const videoAdvancedModified = Boolean(
    String(project.model?.text_encoder || "").trim()
    || (project.model?.sampler || "lcm") !== "lcm"
    || String(project.model?.steps || "6") !== "6"
    || String(project.model?.cfg || "1") !== "1"
    || (project.precision || "int8") !== "int8"
    || (project.megapixels || "1") !== "1"
    || String(chainedUpscale.upscaler_seed ?? "") !== ""
    || (upscalerFamily === "relayvsr" && (
      String(chainedUpscale.upscaler_detail ?? "1") !== "1"
      || String(chainedUpscale.upscaler_interval ?? "15") !== "15"
      || chainedUpscale.chunk_enabled === false
      || String(chainedUpscale.chunk_seconds ?? "30") !== "30"
      || String(chainedUpscale.chunk_threshold ?? "45") !== "45"
    ))
    || (upscalerFamily === "seedvr2" && (
      (chainedUpscale.upscaler_color_fix || "lab") !== "lab"
      || String(chainedUpscale.upscaler_tile ?? "0") !== "0"
      || String(chainedUpscale.upscaler_tile_overlap ?? "64") !== "64"
    ))
  );
  const tabClass = (tab) => `drama-settings-tab${settingsTab === tab ? " active" : ""}`;
  // T1.4：项目设定从常驻折叠面板改为按需抽屉，不再把内容页签顶下去。
  if (!settingsOpen) return null;
  return (
    <div
      className="modal-backdrop drama-settings-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeSettings();
      }}
    >
      <section
        ref={trapRef}
        className="modal-card drama-settings-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t("项目设定")}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="drama-settings-drawer-head">
          <div>
            <span className="eyebrow">PROJECT SETTINGS</span>
            <h2>{t("项目设定")}</h2>
            <p className="drama-settings-meta">{project.aspect} · {project.megapixels} MP</p>
            <p className="drama-settings-meta drama-settings-meta-model" title={modelLabel}>{modelLabel}</p>
          </div>
          <button type="button" className="icon-button" data-autofocus="true" onClick={closeSettings} aria-label={t("关闭")}>
            ×
          </button>
        </header>
        <div className="drama-settings-scroll">
          <fieldset className="drama-settings-body drama-settings-lock" disabled={storyboardLocked}>
          <label className="drama-wide-field" htmlFor="drama-field-1">
            <span>{t("统一影像风格")}</span>
            <textarea
              rows="3"
              value={project.style || ""}
              placeholder={t("会写入每个分镜与续写提示词，例如：实拍电影短剧、冷色雨夜、暖色实用光、克制的镜头运动…")}
              onChange={(event) => setCurrentProject({ ...project, style: event.target.value })}
             id="drama-field-1" />
          </label>
          <div className="drama-settings-tabs" role="tablist" aria-label={t("项目设定")}>
            <button
              type="button"
              role="tab"
              id="drama-settings-tab-video"
              aria-selected={settingsTab === "video"}
              aria-controls="drama-settings-panel-video"
              className={tabClass("video")}
              onClick={() => setSettingsTab("video")}
            >
              {t("视频生成")}
            </button>
            <button
              type="button"
              role="tab"
              id="drama-settings-tab-image"
              aria-selected={settingsTab === "image"}
              aria-controls="drama-settings-panel-image"
              className={tabClass("image")}
              onClick={() => setSettingsTab("image")}
            >
              {t("图片生成")}
            </button>
          </div>
          {settingsTab === "video" ? (
            <div
              className="drama-settings-tab-panel"
              role="tabpanel"
              id="drama-settings-panel-video"
              aria-labelledby="drama-settings-tab-video"
            >
              <div className="drama-common-grid">
                <label htmlFor="drama-field-aspect"><span>{t("画幅")}</span>
                  <Select
                    size="sm"
                    value={project.aspect}
                    onChange={(event) => setCurrentProject({ ...project, aspect: event.target.value })}
                    id="drama-field-aspect"
                  >
                    {ASPECTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                </label>
                <div className="drama-quality-field">
                  <span>{t("生成质量")}</span>
                  <div className="drama-preset-segment" role="group" aria-label={t("生成质量")}>
                    {qualityOptions.map(([tier, label, onClick, title]) => (
                      <button
                        type="button"
                        key={tier}
                        className={`mini-button${qualityTier === tier ? " accent-outline" : ""}`}
                        onClick={onClick}
                        title={title}
                      >
                        {t(label)}
                      </button>
                    ))}
                  </div>
                  <small>{t("「均衡」会按已扫描模型自动配好主模型、采样与精度，适合大多数情况；也可以在下方单独调整模型与采样参数。")}</small>
                </div>
              </div>
              <div className="drama-config-grid model-grid">
                <label className="drama-model-field"><span>{t("声音")}</span>
                  <Select size="sm" value={project.audio} onChange={(event) => setCurrentProject({ ...project, audio: event.target.value })}>
                    <option value="generate">{t("自动生成")}</option>
                    <option value="forced">{t("强制生成对白/声音")}</option>
                    <option value="none">{t("静音")}</option>
                  </Select>
                </label>

                <label className="drama-model-field"><span>{t("视频主模型")}</span>
                  <Select
                    value={project.model?.checkpoint || ""}
                    onChange={(event) => {
                      const checkpoint = event.target.value;
                      const prequant = /int4|w4a4|nvfp4/i.test(basename(checkpoint));
                      setCurrentProject({
                        ...project,
                        precision: prequant ? "int4" : "int8",
                        model: alignDramaModelForCheckpoint(project.model, checkpoint),
                      });
                    }}
                  >
                    <option value="">{t("请选择主模型")}</option>
                    {videoCheckpoints.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                  </Select>
                </label>
              </div>
              <div className="drama-model-hint">
                <span title={project.model?.checkpoint || undefined}>
                  {project.model?.checkpoint ? basename(project.model.checkpoint) : t("尚未选择主模型")}
                </span>
                <small>{t("图片模型与参数在「图片生成」页签里单独设置，不受这里影响。")}</small>
              </div>
              <div className="drama-upscale-card">
                <label className="switch-row inline drama-upscale-toggle" htmlFor="drama-field-4">
                  <span>
                    <strong>{t("两阶段超分（生成后自动超分）")}</strong>
                    <small>{t("完成后自动对成片做 AI 超分；阶段 2 失败会保留第一阶段成片。")}</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(chainedUpscale.enabled)}
                    onChange={(event) => {
                      const enabled = event.target.checked;
                      setChainedUpscale({
                        enabled,
                        ...(enabled && !String(chainedUpscale.upscaler || "").trim()
                          ? { upscaler: "relayvsr" }
                          : {}),
                      });
                    }}
                   id="drama-field-4" />
                  <span className="switch-track" aria-hidden="true" />
                </label>
                {chainedUpscale.enabled ? (
                  <>
                    <div className="drama-upscale-grid">
                      <label className="drama-upscale-model"><span>{t("超分模型")}</span>
                        <Select
                          value={chainedUpscale.upscaler || ""}
                          onChange={(event) => setChainedUpscale({ upscaler: event.target.value })}
                        >
                          <option value="">{t("请选择超分模型")}</option>
                          <option value="relayvsr">{t("relayvsr · RelayVSR（快速、低显存）")}</option>
                          <option value="seedvr2">seedvr2 · SeedVR2 3B</option>
                          <option value="seedvr2-7b">seedvr2-7b · SeedVR2 7B</option>
                          {upscaleModels.map((item) => (
                            <option key={item.path} value={item.path} title={item.path}>{item.name}</option>
                          ))}
                        </Select>
                      </label>
                      <label><span>{t("超分倍数")}</span>
                        <Select
                          value={String(chainedUpscale.scale || "2")}
                          onChange={(event) => setChainedUpscale({ scale: event.target.value })}
                        >
                          <option value="1">x1</option>
                          <option value="2">x2</option>
                          <option value="4">x4</option>
                        </Select>
                      </label>
                      <label><span>{t("超分量化")}</span>
                        <Select
                          value={chainedUpscale.upscaler_quant || "auto"}
                          onChange={(event) => setChainedUpscale({ upscaler_quant: event.target.value })}
                        >
                          <option value="auto">auto</option>
                          <option value="int8">int8</option>
                          <option value="bf16">bf16</option>
                        </Select>
                      </label>
                    </div>
                    <details className="drama-upscale-advanced">
                      <summary>{t("高级超分参数")}{upscalerFamily === "relayvsr" ? " · RelayVSR" : upscalerFamily === "seedvr2" ? " · SeedVR2" : ""}</summary>
                      <div className="drama-config-grid">
                      <label htmlFor="drama-field-5"><span>{t("超分种子")}</span>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={chainedUpscale.upscaler_seed ?? ""}
                          placeholder={t("留空自动")}
                          onChange={(event) => setChainedUpscale({ upscaler_seed: event.target.value })}
                         id="drama-field-5" />
                      </label>
                      </div>
                      {(upscalerFamily === "relayvsr" || upscalerFamily === "seedvr2") ? (
                        <div className="drama-config-grid">
                          {upscalerFamily === "relayvsr" ? (
                            <>
                              <label htmlFor="drama-field-6"><span>{t("细节强度 detail")}</span>
                                <input
                                  type="number"
                                  min="0"
                                  max="1"
                                  step="0.05"
                                  value={chainedUpscale.upscaler_detail ?? "1"}
                                  onChange={(event) => setChainedUpscale({ upscaler_detail: event.target.value })}
                                 id="drama-field-6" />
                              </label>
                              <label htmlFor="drama-field-7"><span>{t("关键帧间隔 interval")}</span>
                                <input
                                  type="number"
                                  min="1"
                                  max="1000"
                                  step="1"
                                  value={chainedUpscale.upscaler_interval ?? "15"}
                                  onChange={(event) => setChainedUpscale({ upscaler_interval: event.target.value })}
                                 id="drama-field-7" />
                              </label>
                            </>
                          ) : null}
                          {upscalerFamily === "seedvr2" ? (
                            <>
                              <label><span>{t("校色 color-fix")}</span>
                                <Select
                                  value={chainedUpscale.upscaler_color_fix || "lab"}
                                  onChange={(event) => setChainedUpscale({ upscaler_color_fix: event.target.value })}
                                >
                                  <option value="lab">lab</option>
                                  <option value="wavelet">wavelet</option>
                                  <option value="adain">adain</option>
                                  <option value="off">off</option>
                                </Select>
                              </label>
                              <label htmlFor="drama-field-8"><span>{t("空间分块 tile")}</span>
                                <input
                                  type="number"
                                  min="0"
                                  value={chainedUpscale.upscaler_tile ?? "0"}
                                  onChange={(event) => setChainedUpscale({ upscaler_tile: event.target.value })}
                                 id="drama-field-8" />
                              </label>
                              <label htmlFor="drama-field-9"><span>{t("分块重叠 tile-overlap")}</span>
                                <input
                                  type="number"
                                  min="0"
                                  value={chainedUpscale.upscaler_tile_overlap ?? "64"}
                                  onChange={(event) => setChainedUpscale({ upscaler_tile_overlap: event.target.value })}
                                 id="drama-field-9" />
                              </label>
                            </>
                          ) : null}
                        </div>
                      ) : (
                        <small className="drama-upscale-note">{t("自定义超分模型的参数由模型本身决定。")}</small>
                      )}
                      {upscalerFamily === "relayvsr" ? (
                        <div className="drama-upscale-chunk">
                          <label className="drama-upscale-check" htmlFor="drama-field-10">
                            <input
                              type="checkbox"
                              checked={chainedUpscale.chunk_enabled !== false}
                              onChange={(event) => setChainedUpscale({ chunk_enabled: event.target.checked })}
                             id="drama-field-10" />
                            <span>{t("长视频自动分块（超过阈值时逐段超分、无损拼接并保留原音轨）")}</span>
                          </label>
                          <div className="drama-config-grid">
                            <label htmlFor="drama-field-11"><span>{t("分块时长（秒）")}</span>
                              <input
                                type="number"
                                min="5"
                                max="600"
                                value={chainedUpscale.chunk_seconds ?? "30"}
                                disabled={chainedUpscale.chunk_enabled === false}
                                onChange={(event) => setChainedUpscale({ chunk_seconds: event.target.value })}
                               id="drama-field-11" />
                            </label>
                            <label htmlFor="drama-field-12"><span>{t("分块阈值（秒）")}</span>
                              <input
                                type="number"
                                min="10"
                                max="3600"
                                value={chainedUpscale.chunk_threshold ?? "45"}
                                disabled={chainedUpscale.chunk_enabled === false}
                                onChange={(event) => setChainedUpscale({ chunk_threshold: event.target.value })}
                               id="drama-field-12" />
                            </label>
                          </div>
                        </div>
                      ) : null}
                    </details>
                  </>
                ) : null}
              </div>
              <div className="drama-upscale-card">
                <label className="switch-row inline drama-upscale-toggle" htmlFor="drama-preview-refine">
                  <span>
                    <strong>{t("先预览再精修")}</strong>
                    <small>{t("镜头先生成一次少量步数的快速预览，确认效果后再精修成片；不适配的工作流会自动改用常规单次生成。")}</small>
                  </span>
                  <input
                    type="checkbox"
                    id="drama-preview-refine"
                    checked={Boolean(project.preview_refine)}
                    onChange={(event) => setCurrentProject({ ...project, preview_refine: event.target.checked })}
                  />
                  <span className="switch-track" aria-hidden="true" />
                </label>
              </div>
              <div className="drama-qc-card">
                <label className="drama-upscale-check" htmlFor="drama-qc-gate">
                  <input
                    type="checkbox"
                    id="drama-qc-gate"
                    checked={project.qc_gate !== false}
                    onChange={(event) => setCurrentProject({ ...project, qc_gate: event.target.checked })}
                  />
                  <span>{t("生成前检查：高风险镜头（多人同框 / 手部特写 / 大幅运动 / 换装）必须先试拍关键帧并在镜头卡点「通过」，才能生成整集。")}</span>
                </label>
                <label className="drama-upscale-check" htmlFor="drama-qc-strict">
                  <input
                    type="checkbox"
                    id="drama-qc-strict"
                    checked={Boolean(project.require_keyframe_all)}
                    disabled={project.qc_gate === false}
                    onChange={(event) => setCurrentProject({ ...project, require_keyframe_all: event.target.checked })}
                  />
                  <span>{t("最严格：所有镜头都必须先试拍关键帧并点「通过」（适合一致性要求高的连载）。")}</span>
                </label>
              </div>
              <div className="drama-settings-advanced">
                <div className="drama-settings-advanced-title">
                  <span>
                    {t("高级参数")}
                    {videoAdvancedModified ? <span className="drama-modified-dot" title={t("有与默认值不同的设置")} /> : null}
                  </span>
                </div>
                <div className="drama-config-grid cols-3">
                <label><span>{t("像素")}</span>
                  <Select size="sm" value={project.megapixels} onChange={(event) => setCurrentProject({ ...project, megapixels: event.target.value })}>
                    {VIDEO_MEGAPIXELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                </label>
                <label><span>{t("精度")}</span>
                  <Select size="sm" value={project.precision} onChange={(event) => changePrecision(event.target.value)}>
                    <option value="int4">{t("INT4 · 低显存")}</option>
                    <option value="int8">{t("INT8 · 高画质")}</option>
                  </Select>
                </label>
                </div>
                <div className="drama-config-grid model-grid">
                <label className="drama-model-field"><span>{t("文本编码器")}</span>
                  <Select
                    value={project.model?.text_encoder || ""}
                    onChange={(event) => {
                      const textEncoder = event.target.value;
                      setCurrentProject({
                        ...project,
                        model: {
                          ...project.model,
                          text_encoder: textEncoder,
                          quant: quantForCheckpoint(project.model?.checkpoint || "", textEncoder),
                        },
                      });
                    }}
                  >
                    <option value="">{t("自动 / 不使用")}</option>
                    {models.text_encoders.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                  </Select>
                </label>
                <label className="drama-sampler-field"><span>{t("采样器")}</span>
                  <Select
                    size="sm"
                    value={project.model?.sampler || "lcm"}
                    onChange={(event) => setCurrentProject({
                      ...project,
                      model: { ...project.model, sampler: event.target.value },
                    })}
                  >
                    {SAMPLERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                </label>
                <label htmlFor="drama-field-2"><span>{t("采样步数")}</span>
                  <input
                    type="number"
                    min="1"
                    max="200"
                    value={project.model?.steps || "6"}
                    onChange={(event) => setCurrentProject({
                      ...project,
                      model: { ...project.model, steps: event.target.value },
                    })}
                   id="drama-field-2" />
                </label>
                <label htmlFor="drama-field-3"><span>CFG</span>
                  <input
                    type="number"
                    min="0"
                    max="20"
                    step="0.1"
                    value={project.model?.cfg || "1"}
                    onChange={(event) => setCurrentProject({
                      ...project,
                      model: { ...project.model, cfg: event.target.value },
                    })}
                   id="drama-field-3" />
                </label>
                </div>
              </div>
            </div>
          ) : (
            <div
              className="drama-settings-tab-panel"
              role="tabpanel"
              id="drama-settings-panel-image"
              aria-labelledby="drama-settings-tab-image"
            >
              <div className="drama-config-grid model-grid">
                <label className="drama-model-field"><span>{t("图片主模型")}</span>
                  <Select
                    value={imageCheckpoint}
                    onChange={(event) => setImageModel({ checkpoint: event.target.value })}
                    aria-label={t("图片主模型")}
                  >
                    <option value="">{t("自动（推荐 H3-Image）")}</option>
                    {imageCheckpoint && !imageKnown ? (
                      <option value={imageCheckpoint}>{basename(imageCheckpoint)}</option>
                    ) : null}
                    {imageCheckpoints.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                  </Select>
                </label>
                <label className="drama-sampler-field"><span>{t("采样器")}</span>
                  <Select
                    size="sm"
                    value={imageSampler}
                    onChange={(event) => setImageModel({ sampler: event.target.value })}
                    aria-label={t("采样器")}
                  >
                    <option value="">{t("自动")}</option>
                    {SAMPLERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                </label>
                <label className="drama-sampler-field" htmlFor="drama-field-image-steps"><span>{t("采样步数")}</span>
                  <input
                    type="number"
                    min="1"
                    max="50"
                    value={imageSteps}
                    onChange={(event) => setImageModel({ steps: event.target.value })}
                   id="drama-field-image-steps" />
                </label>
                <label className="drama-sampler-field" htmlFor="drama-field-image-cfg"><span>CFG</span>
                  <input
                    type="number"
                    min="0"
                    max="20"
                    step="0.1"
                    value={imageCfg}
                    onChange={(event) => setImageModel({ cfg: event.target.value })}
                   id="drama-field-image-cfg" />
                </label>
              </div>
              <div className="drama-image-quality-row">
                <label htmlFor="drama-field-sheet-quality"><span>{t("设定图画质")}</span>
                  <Select
                    size="sm"
                    value={sheetQuality}
                    onChange={(event) => setCurrentProject({ ...project, sheet_quality: event.target.value })}
                    title={t("设定图画质：草稿 1.0mp 试稿 / 标准 1.5mp / 高清 2.5mp 更精细")}
                    aria-label={t("设定图画质")}
                    id="drama-field-sheet-quality"
                  >
                    <option value="draft">{t("草稿画质")}</option>
                    <option value="standard">{t("标准画质")}</option>
                    <option value="hd">{t("高清画质")}</option>
                  </Select>
                </label>
              </div>
              <div className="drama-model-hint">
                <span title={imageCheckpoint || undefined}>
                  {imageCheckpoint ? basename(imageCheckpoint) : t("尚未选择主模型")}
                </span>
                <small>{t("作用于角色定妆图、场景图和分镜关键帧；默认已填好推荐值，可按需修改。设定图画质只影响角色设定图。")}</small>
              </div>
            </div>
          )}
          </fieldset>
        </div>
      </section>
    </div>
  );
}
