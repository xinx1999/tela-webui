import React, { useMemo } from "react";
import { UPSCALER_PRESETS, basename, formatBytes } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { useI18n } from "../i18n/i18n.jsx";

export const DEFAULT_CHAINED_UPSCALE = {
  enabled: false,
  upscaler: "",
  scale: "2",
  upscaler_quant: "auto",
  upscaler_seed: "",
  upscaler_vae: "",
  upscaler_detail: "1",
  upscaler_interval: "15",
  upscaler_color_fix: "lab",
  upscaler_batch: "0",
  upscaler_overlap: "2",
  upscaler_tile: "0",
  upscaler_tile_overlap: "64",
  upscaler_noise: "1",
  chunk_enabled: true,
  chunk_seconds: "30",
  chunk_threshold: "45",
};

function selectedFamily(value) {
  const text = String(value || "").toLowerCase();
  if (text.includes("seedvr2")) return "seedvr2";
  if (text.includes("relayvsr")) return "relayvsr";
  return "custom";
}

function detectedScale(value) {
  const match = String(value || "").match(/(?:^|[:/\\_-])x(\d+)(?=[:/\\_-]|$)/i);
  return match ? match[1] : "";
}

function scaleFromUpscaler(value) {
  return detectedScale(value) || "2";
}

function isSevenB(value) {
  const text = String(value || "").toLowerCase();
  return text.includes("seedvr2") && /(?:^|[^0-9])7b(?:[^0-9]|$)/i.test(text);
}

export function UpscaleModelStep({ creative, set, models, system, settings }) {
  const { t } = useI18n();
  const items = models?.upscalers || [];
  const gpus = system?.gpus || [];
  const selectedGpu = gpus.find((gpu) => String(gpu.index) === String(settings?.device ?? "0")) || gpus[0];
  const vramGb = selectedGpu?.vram_total_mb ? Math.round(selectedGpu.vram_total_mb / 1024) : 0;
  const selected = String(creative.upscaler || "");
  const family = selectedFamily(selected);
  const sevenB = isSevenB(selected);
  const selectedBase = /[\\/]/.test(selected)
    ? selected
    : selected.split(":")[0].toLowerCase();

  const presets = UPSCALER_PRESETS.filter((item) => (
    item.value === "relayvsr" || item.value === "seedvr2"
  ));

  return (
    <div className="section-card upscale-model-card">
      <div className="section-title-row">
        <div>
          <h2>{t("超分模型")}</h2>
          <span className="section-meta">{t("独立超分只加载超分网络，不加载 DiT、文本编码器或主模型")}</span>
        </div>
        <span className="workflow-badge">UPSCALE ONLY</span>
      </div>

      <div className="upscale-preset-grid">
        {presets.map((item) => {
          const active = selectedBase === item.value;
          return (
            <button
              type="button"
              key={item.value}
              className={`upscale-preset${active ? " active" : ""}`}
              onClick={() => set({
                upscaler: item.value,
                upscaleScale: detectedScale(item.value) || "2",
              })}
            >
              <strong>{t(item.label)}</strong>
              <span>{t(item.hint)}</span>
            </button>
          );
        })}
      </div>

      <div className="form-field">
        <label htmlFor="upscale-model-name">{t("模型别名或模型文件名")}</label>
        <input
          id="upscale-model-name"
          value={selected}
          aria-invalid={!String(selected || "").trim() ? true : undefined}
          aria-describedby={!String(selected || "").trim() ? "upscale-model-required" : undefined}
          onChange={(event) => set({ upscaler: event.target.value })}
          onBlur={(event) => {
            const scale = detectedScale(event.target.value);
            if (scale) set({ upscaleScale: scale });
          }}
          placeholder="relayvsr / seedvr2"
          spellCheck="false"
        />
        <small>
          {t("支持别名，也支持模型目录中的超分文件名。后端会保留")} <code>:x2</code>、<code>:quant=int8</code> {t("等修饰符。")}
        </small>
        {!String(selected || "").trim() ? <small id="upscale-model-required" className="field-error" role="alert">{t("缺超分模型")}</small> : null}
      </div>

      {sevenB ? (
        <div className="upscale-warning" data-level={vramGb && vramGb <= 8 ? "danger" : "warning"}>
          <strong>{t("SeedVR2 7B 显存提醒")}</strong>
          <span>
            {vramGb
              ? t("当前显卡约 {gb} GB 显存。7B 模型只建议用于短片段或小图；长视频优先 RelayVSR。", { gb: vramGb })
              : t("7B 模型显存压力较高，长视频建议先测试短片段，或改用 RelayVSR。")}
          </span>
        </div>
      ) : null}

      {!items.length && family === "custom" && selected ? (
        <div className="upscale-warning">
          <strong>{t("没有扫描到本地超分文件")}</strong>
          <span>{t("别名仍可让 Tela 自动解析；如果使用自定义文件名，请确认它位于 upscale_models/、latent_upscale_models/ 或 diffusion_models/ 等目录。")}</span>
        </div>
      ) : null}
    </div>
  );
}

export function UpscaleOptions({ creative, set, resolution }) {
  const { t } = useI18n();
  const family = selectedFamily(creative.upscaler);
  const isRelay = family === "relayvsr";
  const isSeed = family === "seedvr2";
  const sourceName = creative.upscaleSourceName || basename(creative.upscaleSource || "");
  const sourceKind = creative.upscaleSourceKind || "image";

  const outputLabel = useMemo(() => {
    if (sourceKind === "video") return "MP4 · 保留原 FPS / 音轨";
    const extension = String(sourceName).split(".").pop().toLowerCase();
    if (extension === "jpg" || extension === "jpeg") return "JPG";
    if (extension === "webp") return "WEBP";
    return "PNG";
  }, [sourceKind, sourceName]);

  return (
    <>
      <div className="section-card upscale-source-card">
        <div className="section-title-row">
          <h2>{t("源文件")}</h2>
          <span className="section-meta">{sourceKind === "video" ? t("视频") : t("图片")} · {t(outputLabel)}</span>
        </div>
        <div className="upscale-source-row">
          <div className="upscale-source-preview">
            {creative.upscaleSourceUrl ? (
              sourceKind === "video"
                ? <video src={creative.upscaleSourceUrl} muted preload="metadata" />
                : <img src={creative.upscaleSourceUrl} alt={sourceName} />
            ) : <span>{sourceKind === "video" ? "▶" : "▧"}</span>}
          </div>
          <div>
            <strong title={creative.upscaleSource}>{sourceName || t("尚未选择")}</strong>
            <span>{creative.upscaleSource || t("回到第 2 步上传或从作品库选择")}</span>
            <small>{creative.upscaleSourceSize ? formatBytes(creative.upscaleSourceSize) : ""}</small>
          </div>
        </div>
      </div>

      <div className="section-card">
        <div className="section-title-row">
          <h2>{t("超分参数")}</h2>
          <span className="section-meta">{t("不需要提示词、步数、CFG 或主模型 checkpoint")}</span>
        </div>
        <div className="upscale-options-grid">
          <label className="settings-field">
            <span>{t("缩放倍数")}</span>
            <Select
              value={creative.upscaleScale || scaleFromUpscaler(creative.upscaler)}
              onChange={(event) => set({ upscaleScale: event.target.value })}
            >
              <option value="1">x1</option>
              <option value="2">{t("x2 · 默认")}</option>
              <option value="4">{t("x4 · 高倍")}</option>
            </Select>
          </label>
          <label className="settings-field">
            <span>{t("量化")}</span>
            <Select
              value={creative.upscaleQuant || "auto"}
              onChange={(event) => set({ upscaleQuant: event.target.value })}
            >
              <option value="auto">{t("auto · 默认")}</option>
              <option value="int8">{t("int8 · 显存友好")}</option>
              <option value="bf16">{t("bf16 · 质量优先")}</option>
            </Select>
          </label>
          <label className="settings-field">
            <span>{t("种子")}</span>
            <input
              type="number"
              min="0"
              value={creative.upscaleSeed ?? ""}
              placeholder={t("留空自动")}
              onChange={(event) => set({ upscaleSeed: event.target.value })}
            />
            <small>{t("留空自动/随机；支持 0 或正整数（Tela 超分不支持 −1）。")}</small>
          </label>
          <label className="settings-field">
            <span>{t("显式 VAE / Flash decoder")}</span>
            <input
              value={creative.upscaleVae || ""}
              onChange={(event) => set({ upscaleVae: event.target.value })}
              placeholder={t("留空自动发现")}
              spellCheck="false"
            />
          </label>
        </div>

        {isRelay ? (
          <div className="upscale-family-block">
            <div className="section-title-row">
              <h3>RelayVSR</h3>
              <span className="section-meta">{t("快速、低显存；8 GB 显卡首选")}</span>
            </div>
            <div className="upscale-options-grid">
              <label className="settings-field">
                <span>{t("细节强度 detail")}</span>
                <input
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  value={creative.upscaleDetail ?? "1"}
                  onChange={(event) => set({ upscaleDetail: event.target.value })}
                />
              </label>
              <label className="settings-field">
                <span>{t("关键帧间隔 interval")}</span>
                <input
                  type="number"
                  min="1"
                  max="1000"
                  value={creative.upscaleInterval ?? "15"}
                  onChange={(event) => set({ upscaleInterval: event.target.value })}
                />
              </label>
            </div>
          </div>
        ) : null}

        {isSeed ? (
          <div className="upscale-family-block">
            <div className="section-title-row">
              <h3>SeedVR2</h3>
              <span className="section-meta">{t("纹理与皮肤细节更强；分块参数可缓解显存压力")}</span>
            </div>
            <div className="upscale-options-grid">
              <label className="settings-field">
                <span>{t("校色 color-fix")}</span>
                <Select
                  value={creative.upscaleColorFix || "lab"}
                  onChange={(event) => set({ upscaleColorFix: event.target.value })}
                >
                  <option value="lab">{t("lab · 默认")}</option>
                  <option value="wavelet">wavelet</option>
                  <option value="adain">adain</option>
                  <option value="off">off</option>
                </Select>
              </label>
              <label className="settings-field">
                <span>{t("时间批次 batch")}</span>
                <input
                  type="number"
                  min="0"
                  max="257"
                  step="4"
                  value={creative.upscaleBatch ?? "0"}
                  onChange={(event) => set({ upscaleBatch: event.target.value })}
                />
                <small>{t("0 自动；手动值必须为 4k+1。")}</small>
              </label>
              <label className="settings-field">
                <span>{t("时间重叠 overlap")}</span>
                <input
                  type="number"
                  min="0"
                  max="64"
                  value={creative.upscaleOverlap ?? "2"}
                  onChange={(event) => set({ upscaleOverlap: event.target.value })}
                />
              </label>
              <label className="settings-field">
                <span>{t("空间分块 tile")}</span>
                <input
                  type="number"
                  min="0"
                  max="4096"
                  step="64"
                  value={creative.upscaleTile ?? "0"}
                  onChange={(event) => set({ upscaleTile: event.target.value })}
                />
                <small>{t("0 自动；显存不足时尝试 512/768。")}</small>
              </label>
              <label className="settings-field">
                <span>{t("分块重叠 tile-overlap")}</span>
                <input
                  type="number"
                  min="0"
                  max="2048"
                  step="8"
                  value={creative.upscaleTileOverlap ?? "64"}
                  onChange={(event) => set({ upscaleTileOverlap: event.target.value })}
                />
              </label>
              <label className="settings-field">
                <span>{t("噪声 noise")}</span>
                <input
                  type="number"
                  min="0"
                  max="10"
                  step="0.05"
                  value={creative.upscaleNoise ?? "1"}
                  onChange={(event) => set({ upscaleNoise: event.target.value })}
                />
              </label>
            </div>
          </div>
        ) : null}

        {isRelay && sourceKind === "video" ? (
          <div className="upscale-family-block">
            <div className="section-title-row">
              <h3>{t("长视频自动分块")}</h3>
              <span className="section-meta">{t("RelayVSR 专用 · 逐段超分后无损拼接并保留原音轨")}</span>
            </div>
            <label className="switch-row inline">
              <span>
                <strong>{t("超过阈值自动分块")}</strong>
                <small>{t("默认视频超过 45 秒时按 30 秒无损拆分，逐段超分后再无损拼接，避免长视频显存不足。")}</small>
              </span>
              <input
                type="checkbox"
                checked={creative.upscaleChunkEnabled !== false}
                onChange={(event) => set({ upscaleChunkEnabled: event.target.checked })}
              />
              <span className="switch-track" />
            </label>
            <div className="upscale-options-grid">
              <label className="settings-field">
                <span>{t("分块时长（秒）")}</span>
                <input
                  type="number"
                  min="5"
                  max="600"
                  value={creative.upscaleChunkSeconds ?? "30"}
                  disabled={creative.upscaleChunkEnabled === false}
                  onChange={(event) => set({ upscaleChunkSeconds: event.target.value })}
                />
                <small>{t("5–600 秒，默认 30。")}</small>
              </label>
              <label className="settings-field">
                <span>{t("触发阈值（秒）")}</span>
                <input
                  type="number"
                  min="10"
                  max="3600"
                  value={creative.upscaleChunkThreshold ?? "45"}
                  disabled={creative.upscaleChunkEnabled === false}
                  onChange={(event) => set({ upscaleChunkThreshold: event.target.value })}
                />
                <small>{t("超过该时长才分块，默认 45。")}</small>
              </label>
            </div>
          </div>
        ) : null}

        <div className="upscale-note">
          <strong>{t("参数只显示当前模型族")}</strong>
          <span>
            RelayVSR {t("使用")} <code>detail / interval</code>；SeedVR2 {t("使用")} <code>color-fix / batch / overlap / tile / tile-overlap / noise</code>。{t("独立超分不需要 checkpoint、prompt、steps 或 CFG。")}
          </span>
        </div>
      </div>
    </>
  );
}
