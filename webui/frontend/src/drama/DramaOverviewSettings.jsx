import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { Select } from "../ui/Select.jsx";
import { ASPECTS, SAMPLERS, VIDEO_MEGAPIXELS, basename } from "../shared/api.js";
import { alignDramaModelForCheckpoint, quantForCheckpoint } from "./dramaHelpers.js";
import { rememberSettingsOpen } from "./dramaParts.jsx";

/**
 * 短剧项目设定面板：风格/画幅/像素/精度/声音、模型与采样参数、两阶段超分设置。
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
  models,
  videoCheckpoints,
  chainedUpscale,
  setChainedUpscale,
  upscaleModels,
  upscalerFamily,
}) {
  const { t } = useI18n();
  return (
    <section className="drama-overview">
      <details
        className="drama-settings"
        open={settingsOpen}
        onToggle={(event) => {
          const nextOpen = event.currentTarget.open;
          setSettingsOpen(nextOpen);
          rememberSettingsOpen(nextOpen);
        }}
      >
        <summary>
          <span>项目设定</span>
          <em>{project.aspect} · {project.megapixels} MP · {modelLabel} · {settingsOpen ? "点击收起" : "点击展开"}</em>
        </summary>
        <fieldset className="drama-settings-body drama-settings-lock" disabled={storyboardLocked}>
          <label className="drama-wide-field" htmlFor="drama-field-1">
            <span>统一影像风格</span>
            <textarea
              rows="3"
              value={project.style || ""}
              placeholder="会写入每个分镜与续写提示词，例如：实拍电影短剧、冷色雨夜、暖色实用光、克制的镜头运动…"
              onChange={(event) => setCurrentProject({ ...project, style: event.target.value })}
             id="drama-field-1" />
          </label>
          <div className="drama-config-grid">
            <label><span>画幅</span>
              <Select size="sm" value={project.aspect} onChange={(event) => setCurrentProject({ ...project, aspect: event.target.value })}>
                {ASPECTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            </label>
            <label><span>像素</span>
              <Select size="sm" value={project.megapixels} onChange={(event) => setCurrentProject({ ...project, megapixels: event.target.value })}>
                {VIDEO_MEGAPIXELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            </label>
            <label><span>精度</span>
              <Select size="sm" value={project.precision} onChange={(event) => changePrecision(event.target.value)}>
                <option value="int4">INT4 · 低显存</option>
                <option value="int8">INT8 · 高画质</option>
              </Select>
            </label>
            <label><span>声音</span>
              <Select size="sm" value={project.audio} onChange={(event) => setCurrentProject({ ...project, audio: event.target.value })}>
                <option value="generate">自动生成</option>
                <option value="forced">强制生成对白/声音</option>
                <option value="none">静音</option>
              </Select>
            </label>
          </div>
          <div className="drama-preset-row">
            <span>快速预设</span>
            <div className="drama-preset-segment" role="group" aria-label={t("快速预设")}>
              {[4, 6, 8].map((steps) => (
                <button
                  type="button"
                  key={steps}
                  className={`mini-button${String(project.model?.steps) === String(steps) ? " accent-outline" : ""}`}
                  onClick={() => applyVideoPreset(steps)}
                >
                  {steps} 步 · {steps === 6 ? "LCM" : steps === 8 ? "画质" : "极速"}
                </button>
              ))}
            </div>
            <small>会同步匹配主模型、文本编码器、采样器和 LoRA。</small>
          </div>
          <div className="drama-config-grid model-grid">
            <label className="drama-model-field"><span>视频主模型</span>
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
                <option value="">请选择主模型</option>
                {videoCheckpoints.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
              </Select>
            </label>
            <label className="drama-model-field"><span>文本编码器</span>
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
                <option value="">自动 / 不使用</option>
                {models.text_encoders.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
              </Select>
            </label>
            <label className="drama-sampler-field"><span>采样器</span>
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
            <label htmlFor="drama-field-2"><span>采样步数</span>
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
          <div className="drama-model-hint">
            <span title={project.model?.checkpoint || undefined}>
              {project.model?.checkpoint ? basename(project.model.checkpoint) : "尚未选择主模型"}
            </span>
            <small>图片生成会独立选择 H3-Image 模型，不受这里影响。</small>
          </div>
          <div className="drama-upscale-card">
            <label className="switch-row inline drama-upscale-toggle" htmlFor="drama-field-4">
              <span>
                <strong>两阶段超分（生成后自动超分）</strong>
                <small>阶段 1 正常生成；完成后自动对成片或分镜做 AI 超分并输出最终结果。生成短剧成片和单镜试拍都会生效；阶段 2 失败时会保留第一阶段成片。</small>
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
                  <label className="drama-upscale-model"><span>超分模型</span>
                    <Select
                      value={chainedUpscale.upscaler || ""}
                      onChange={(event) => setChainedUpscale({ upscaler: event.target.value })}
                    >
                      <option value="">请选择超分模型</option>
                      <option value="relayvsr">relayvsr · RelayVSR（快速、低显存）</option>
                      <option value="seedvr2">seedvr2 · SeedVR2 3B</option>
                      <option value="seedvr2-7b">seedvr2-7b · SeedVR2 7B</option>
                      {upscaleModels.map((item) => (
                        <option key={item.path} value={item.path} title={item.path}>{item.name}</option>
                      ))}
                    </Select>
                  </label>
                  <label><span>超分倍数</span>
                    <Select
                      value={String(chainedUpscale.scale || "2")}
                      onChange={(event) => setChainedUpscale({ scale: event.target.value })}
                    >
                      <option value="1">x1</option>
                      <option value="2">x2</option>
                      <option value="4">x4</option>
                    </Select>
                  </label>
                  <label><span>超分量化</span>
                    <Select
                      value={chainedUpscale.upscaler_quant || "auto"}
                      onChange={(event) => setChainedUpscale({ upscaler_quant: event.target.value })}
                    >
                      <option value="auto">auto</option>
                      <option value="int8">int8</option>
                      <option value="bf16">bf16</option>
                    </Select>
                  </label>
                  <label htmlFor="drama-field-5"><span>超分种子</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={chainedUpscale.upscaler_seed ?? ""}
                      placeholder="留空自动"
                      onChange={(event) => setChainedUpscale({ upscaler_seed: event.target.value })}
                     id="drama-field-5" />
                  </label>
                </div>
                <details className="drama-upscale-advanced">
                  <summary>高级超分参数{upscalerFamily === "relayvsr" ? " · RelayVSR" : upscalerFamily === "seedvr2" ? " · SeedVR2" : ""}</summary>
                  {(upscalerFamily === "relayvsr" || upscalerFamily === "seedvr2") ? (
                    <div className="drama-config-grid">
                      {upscalerFamily === "relayvsr" ? (
                        <>
                          <label htmlFor="drama-field-6"><span>细节强度 detail</span>
                            <input
                              type="number"
                              min="0"
                              max="1"
                              step="0.05"
                              value={chainedUpscale.upscaler_detail ?? "1"}
                              onChange={(event) => setChainedUpscale({ upscaler_detail: event.target.value })}
                             id="drama-field-6" />
                          </label>
                          <label htmlFor="drama-field-7"><span>关键帧间隔 interval</span>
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
                          <label><span>校色 color-fix</span>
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
                          <label htmlFor="drama-field-8"><span>空间分块 tile</span>
                            <input
                              type="number"
                              min="0"
                              value={chainedUpscale.upscaler_tile ?? "0"}
                              onChange={(event) => setChainedUpscale({ upscaler_tile: event.target.value })}
                             id="drama-field-8" />
                          </label>
                          <label htmlFor="drama-field-9"><span>分块重叠 tile-overlap</span>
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
                    <small className="drama-upscale-note">自定义超分模型的参数由模型本身决定。</small>
                  )}
                  {upscalerFamily === "relayvsr" ? (
                    <div className="drama-upscale-chunk">
                      <label className="drama-upscale-check" htmlFor="drama-field-10">
                        <input
                          type="checkbox"
                          checked={chainedUpscale.chunk_enabled !== false}
                          onChange={(event) => setChainedUpscale({ chunk_enabled: event.target.checked })}
                         id="drama-field-10" />
                        <span>长视频自动分块（超过阈值时逐段超分、无损拼接并保留原音轨）</span>
                      </label>
                      <div className="drama-config-grid">
                        <label htmlFor="drama-field-11"><span>分块时长（秒）</span>
                          <input
                            type="number"
                            min="5"
                            max="600"
                            value={chainedUpscale.chunk_seconds ?? "30"}
                            disabled={chainedUpscale.chunk_enabled === false}
                            onChange={(event) => setChainedUpscale({ chunk_seconds: event.target.value })}
                           id="drama-field-11" />
                        </label>
                        <label htmlFor="drama-field-12"><span>分块阈值（秒）</span>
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
        </fieldset>
      </details>
    </section>
  );
}

