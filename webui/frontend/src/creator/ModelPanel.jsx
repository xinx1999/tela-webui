import React, { useState } from "react";
import { toast, shortName, withDefaultVideoDecodeQuant } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { useI18n } from "../i18n/i18n.jsx";
import {
  QUICK_STEPS, IDEOGRAM_STEPS, QUICK_MODE_LABELS, loraModifierForPrecision, isIdeogramModel, findIdeogramModel, findFlux2Vae as findFlux2VaeSafe, resolveIdeogramPreset, loraVisibleFor, loraUsageHint, loraTags, resolveQuickPreset, resolveInt4BranchPreset, modelFieldsFor,
} from "../shared/modelPresets.js";

export function ModelStep({
  models, settings, creative, set, loras, setLoras,
  onOpenSettings,
}) {
  const { t } = useI18n();
  const [loraQuery, setLoraQuery] = useState("");
  const fields = modelFieldsFor(creative);

  const applyQuickPreset = (steps, precisionOverride) => {
    const precision = precisionOverride || creative.precision || "int4";
    if (
      steps === 4 &&
      precision === "int4" &&
      creative.mode !== "image" &&
      creative.workflow !== "character"
    ) {
      applyInt4BranchPreset();
      return;
    }
    const preset = resolveQuickPreset(
      creative.mode,
      steps,
      models,
      precision,
      creative.workflow
    );
    if (!preset.base) {
      if (creative.workflow === "character") {
        toast(t("未找到可用于视频换人的 H3 Ref2VA 主模型。"), "warning", 7000);
      } else {
        toast(t("当前模型目录没有适合「{mode}」的 {precision} 主模型。", {
          mode: t(QUICK_MODE_LABELS[creative.mode] || creative.mode),
          precision: precision.toUpperCase(),
        }), "warning", 5000);
      }
      return;
    }
    const resolvedPrecision = preset.precision || precision;
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    if (preset.lora) {
      next.set(preset.lora.path, {
        checked: true,
        strength: 1,
        modifier: loraModifierForPrecision(resolvedPrecision),
      });
    }
    setLoras(next);
    set({
      checkpoint: preset.base.path,
      preset: preset.preset || "",
      precision: resolvedPrecision,
      sampler: preset.recipe.sampler,
      steps: String(preset.steps),
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: preset.recipe.knots,
      shift: preset.recipe.shift,
      textEncoder: preset.textEncoder?.path || "",
      // H3-Image 使用引擎自动匹配的 ostris 图像 VAE，避免残留 Ideogram 的 flux2-vae。
      imageVae: "",
      ...(creative.mode === "image" ? { snapback: "" } : {}),
      quant: withDefaultVideoDecodeQuant(preset.quant, creative.mode),
      dwdAdapter: "",
      ...(preset.audio ? { audio: preset.audio } : {}),
      ...(creative.workflow === "character"
        ? { preset: preset.preset || "", pins: "", keyframeUntil: "" }
        : {}),
    });
    const label = resolvedPrecision === "int4" ? t("INT4 低显存") : t("INT8 高画质");
    const forcedInt8Note = preset.preset && precision === "int4"
      ? t("（AnyFlow2 官方配方，已自动切到 INT8）")
      : "";
    if (creative.workflow === "character") {
      toast(t("已应用 H3 Ref2VA 换人管线：{model}", { model: preset.base.name }), "success", 6000);
    } else if (preset.preset) {
      toast(t("已应用官方 {preset} 配方 · {label} · {steps} 步{note}：{base} + {lora}", {
        preset: preset.preset,
        label,
        steps: preset.steps,
        note: forcedInt8Note,
        base: preset.base.name,
        lora: preset.lora?.name || t("preset 内置 LoRA"),
      }), "success", 6000);
    } else if (steps === 8 && creative.mode === "ref2va") {
      toast(t("已应用 8 步实验性配方{label}（Tela 无官方 Ref2VA 8 步配方）：{base} + {lora}", {
        label,
        base: preset.base.name,
        lora: preset.lora?.name || t("无匹配 LoRA"),
      }), "warning", 6000);
    } else if (preset.experimental) {
      toast(t("已应用 {label} · 6 步实验性配方（该 Pika 调度是 Tela 官方 Ref2VA 换人配方，文生视频/首尾帧无官方 6 步背书）：{base}{lora}", {
        label,
        base: preset.base.name,
        lora: preset.lora ? ` + ${preset.lora.name}` : "",
      }), "warning", 7000);
    } else if (preset.lora) {
      toast(t("已应用 {label} · {steps} 步{recipe}：{base} + {lora}", {
        label,
        steps: preset.steps,
        recipe: t(preset.recipe.label),
        base: preset.base.name,
        lora: preset.lora.name,
      }), "success", 5500);
    } else if (creative.mode === "image") {
      toast(t("已应用 {label} · {recipe}：{base}", {
        label,
        recipe: t(preset.recipe.label),
        base: preset.base.name,
      }), "success", 5000);
    } else {
      toast(t("已切换 {label} 主模型与 {steps} 步参数，但未找到匹配的加速 LoRA。", {
        label,
        steps: preset.steps,
      }), "warning", 5500);
    }
  };

  const applyIdeogramPreset = () => {
    const preset = resolveIdeogramPreset(models);
    if (!preset) {
      toast(t("未找到 Ideogram 4.6 主模型（ideogram_4.6_*.safetensors）。"), "warning", 7000);
      return;
    }
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    setLoras(next);
    set({
      checkpoint: preset.base.path,
      preset: "",
      precision: "int8",
      sampler: preset.recipe.sampler,
      steps: String(preset.steps),
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: "",
      shift: "",
      quant: "",
      textEncoder: preset.textEncoder?.path || "",
      imageVae: preset.imageVae?.path || "",
      snapback: "on",
      negativePrompt: "",
      dwdAdapter: "",
      pins: "",
      keyframeUntil: "",
    });
    toast(
      t("已应用 Ideogram 4.6 官方配方：12 步 CFG-free Euler · Qwen3-VL-8B + Flux.2 VAE · {model}", {
        model: preset.base.name,
      }),
      "success",
      7000
    );
  };

  const applyInt4BranchPreset = () => {
    const preset = resolveInt4BranchPreset(creative.mode, models);
    if (!preset.base || !preset.lora) {
      toast(t("INT4 4 步需要 INT4 主模型和 anyflow2 4 步 LoRA。"), "warning", 7000);
      return;
    }
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    next.set(preset.lora.path, { checked: true, strength: 1, modifier: "branch" });
    setLoras(next);
    set({
      checkpoint: preset.base.path,
      preset: "",
      precision: "int4",
      sampler: preset.recipe.sampler,
      steps: "4",
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: preset.recipe.knots,
      shift: preset.recipe.shift,
      textEncoder: preset.textEncoder?.path || "",
      quant: withDefaultVideoDecodeQuant(preset.quant, creative.mode),
      dwdAdapter: "",
      audio: creative.audio || "generate",
    });
    toast(
      t("已应用实验性 INT4 4 步配方：{base} + {lora}（:branch，不套预设）。请实测画质。", {
        base: preset.base.name,
        lora: preset.lora.name,
      }),
      "warning",
      7000
    );
  };

  const choosePrecision = (precision) => {
    const steps = Number(creative.steps) || 6;
    if (
      precision === "int4" &&
      steps === 4 &&
      creative.mode !== "image" &&
      creative.workflow !== "character"
    ) {
      applyInt4BranchPreset();
      return;
    }
    const probe = resolveQuickPreset(
      creative.mode,
      steps,
      models,
      precision,
      creative.workflow
    );
    if (!probe.base) {
      if (creative.workflow === "character") {
        toast(t("未找到可用于视频换人的 H3 Ref2VA 主模型。"), "warning", 7000);
      } else {
        toast(t("当前模型目录没有适合「{mode}」的 {precision} 主模型。", {
          mode: t(QUICK_MODE_LABELS[creative.mode] || creative.mode),
          precision: precision.toUpperCase(),
        }), "warning", 5000);
      }
      return;
    }
    applyQuickPreset(steps, precision);
  };

  const quickSteps = creative.mode === "image" || creative.workflow === "character"
    ? [6]
    : QUICK_STEPS;
  const quickPresets = quickSteps.map((steps) => {
    if (
      steps === 4 &&
      creative.precision === "int4" &&
      creative.mode !== "image" &&
      creative.workflow !== "character"
    ) {
      const preset = resolveInt4BranchPreset(creative.mode, models);
      const active = Boolean(preset.base && preset.lora)
        && creative.checkpoint === preset.base.path
        && creative.precision === "int4"
        && Number(creative.steps) === 4
        && !creative.preset
        && Boolean(loras.get(preset.lora.path)?.checked)
        && loras.get(preset.lora.path)?.modifier === "branch";
      return { ...preset, active };
    }
    const preset = resolveQuickPreset(
      creative.mode,
      steps,
      models,
      creative.precision,
      creative.workflow
    );
    const loraReady = creative.mode === "image"
      ? true
      : Boolean(preset.lora && loras.get(preset.lora.path)?.checked);
    const active = Boolean(preset.base)
      && loraReady
      && creative.checkpoint === preset.base.path
      && creative.precision === preset.precision
      && Number(creative.steps) === preset.steps
      && (!preset.preset || creative.preset === preset.preset)
      && (preset.lora ? Boolean(loras.get(preset.lora.path)?.checked) : true);
    return { ...preset, active, loraMissing: creative.mode !== "image" && !preset.lora };
  });
  const activeQuick = quickPresets.find((preset) => preset.active);
  const ideogramModel = creative.mode === "image" ? findIdeogramModel(models) : null;
  const ideogramActive = Boolean(ideogramModel)
    && creative.checkpoint === ideogramModel.path
    && Number(creative.steps) === IDEOGRAM_STEPS
    && creative.sampler === "euler";

  const visibleLoras = models.loras.filter((item) => loraVisibleFor(creative, item.name));
  const filteredLoras = visibleLoras.filter((item) =>
    item.name.toLowerCase().includes(loraQuery.trim().toLowerCase())
  );
  const imageVaes = models.vaes.filter((item) => {
    const isFlux = /flux2[-_]vae|flux_2[-_]vae/i.test(item.name);
    if (isIdeogramModel(creative.checkpoint)) return isFlux;
    return !isFlux && (/image/i.test(item.name) || item.kind === "image");
  });

  const changeCheckpoint = (value) => {
    if (!value) {
      set({ checkpoint: "" });
      return;
    }
    const lower = value.toLowerCase();
    const isIdeogram = isIdeogramModel(value);
    const isInt4 = !isIdeogram && /int4|w4a8|nvfp4/i.test(lower);
    const nextPrecision = isInt4 ? "int4" : "int8";
    const ditQuant = isInt4 ? "dit=w4a8" : "dit=int8";
    const encoders = models.text_encoders || [];
    const nextEncoder = isIdeogram
      ? encoders.find((item) => /qwen3vl.*8b/i.test(item.name))?.path || ""
      : encoders.find((item) => new RegExp(`qwen3vl.*${nextPrecision}`, "i").test(item.name))?.path || creative.textEncoder;
    const nextLoras = new Map(loras);
    for (const [path, entry] of nextLoras.entries()) {
      if (entry.checked && isInt4 && (!entry.modifier || entry.modifier === "fold")) {
        nextLoras.set(path, { ...entry, modifier: "branch" });
      }
    }
    setLoras(nextLoras);
    set({
      checkpoint: value,
      precision: nextPrecision,
      quant: isIdeogram ? "" : withDefaultVideoDecodeQuant(ditQuant, creative.mode),
      textEncoder: nextEncoder,
      imageVae: isIdeogram ? (findFlux2VaeSafe(models)?.path || "") : "",
      ...(isIdeogram ? {} : { preset: creative.preset && creative.preset.includes("ideogram") ? "" : creative.preset }),
    });
  };
  const selectedLoras = [...loras.values()].filter((value) => value.checked).length;
  const total =
    (fields.checkpoint ? models.checkpoints.length : 0) +
    visibleLoras.length +
    (fields.textEncoder ? models.text_encoders.length : 0) +
    (fields.imageVae ? imageVaes.length : 0);

  const updateLora = (path, patch) => {
    const next = new Map(loras);
    const entry = next.get(path) || { checked: false, strength: 1, modifier: "" };
    next.set(path, { ...entry, ...patch });
    setLoras(next);
  };

  return (
    <div className="model-step">
      <div className="quick-preset-card">
        <div className="quick-preset-head">
          <div>
            <span className="eyebrow">QUICK START</span>
            <h2>{t("一键步数预设")}</h2>
          </div>
          <span className="quick-preset-mode">
            {creative.workflow === "character"
              ? t("视频换人")
              : t(QUICK_MODE_LABELS[creative.mode] || creative.mode)}
          </span>
        </div>
        <div className="precision-row">
          <span className="precision-label">{t("精度")}</span>
          <div className="precision-segment" role="group" aria-label={t("模型精度")}>
            {[
              ["int4", "INT4", "低显存"],
              ["int8", "INT8", "高画质"],
            ]
              .filter(([value]) => !(creative.mode === "image" && value === "int4"))
              .map(([value, short, hint]) => (
                <button
                  key={value}
                  type="button"
                  className={`precision-segment-button${creative.precision === value ? " active" : ""}`}
                  onClick={() => choosePrecision(value)}
                  title={t("切换到 {short}（{hint}），并重新应用当前步数预设", { short, hint: t(hint) })}
                >
                  <strong>{short}</strong>
                  <small>{t(hint)}</small>
                </button>
              ))}
          </div>
        </div>
        <div className="precision-hint">
          {ideogramActive
            ? t("Ideogram 4.6 官方配方：12 步 CFG-free Euler · Qwen3-VL-8B + Flux.2 VAE，不支持负向提示词与 CFG>1；单图编辑用 Snapback on 保留背景，多参考融合用 off。")
            : creative.mode === "image"
              ? t("图片创作固定使用 INT8 主模型，不支持 INT4；H3-Image 默认 6 步 PDD，检测到 Ideogram 4.6 主模型时可一键切到 12 步官方配方。")
            : creative.workflow === "character"
              ? t("视频换人固定使用 H3 Ref2VA + Pika 6 步（官方唯一换人配方，4/8 步无官方换人方案）；可切 INT4，LoRA 会自动用 branch。切换会重新匹配主模型、文本编码器与量化参数。")
              : t("切换精度会重新匹配主模型、文本编码器与量化参数。文生视频/首尾帧默认 8 步 LightX2V（euler + shift 6/3，官方 FL2VA 稳态画质）；6 步 Pika 调度借用自官方 Ref2VA 配方，属实验性；4 步 AnyFlow2 为官方极速配方。INT4 下的 4 步改用 :branch LoRA 且不套预设，属非官方配对，需实测画质。")}
          <span>{t("当前 quant")}：{creative.quant || t("自动")}</span>
        </div>
        <div className="quick-preset-grid">
          {quickPresets.map((preset) => (
            <button
              key={preset.steps}
              type="button"
              className={`quick-preset-button${preset.active ? " active" : ""}`}
              onClick={() => preset.int4Branch ? applyInt4BranchPreset() : applyQuickPreset(preset.steps)}
              disabled={!preset.base || preset.loraMissing || (preset.int4Branch && !preset.lora)}
              title={preset.loraMissing
                ? t("当前未安装匹配的加速 LoRA，跑低步数无 LoRA 画质不可靠；请先下载该 LoRA 或改用其他步数配方。")
                : preset.base
                  ? `${t("使用")} ${preset.base.name}${preset.lora ? ` + ${preset.lora.name}${preset.int4Branch ? "（:branch）" : ""}` : ""}`
                  : t("当前模式没有可用主模型")}
            >
              <strong>{t("{n}步", { n: preset.steps })}</strong>
              <span>{t(preset.recipe.label)}{preset.experimental ? ` · ${t("实验性")}` : ""}</span>
            </button>
          ))}
          {ideogramModel && (
            <button
              type="button"
              className={`quick-preset-button${ideogramActive ? " active" : ""}`}
              onClick={applyIdeogramPreset}
              title={t("Ideogram 4.6 官方配方：12 步 CFG-free Euler · 清晰排版 / 零掩码编辑 · {model}", {
                model: ideogramModel.name,
              })}
            >
              <strong>{t("{n}步", { n: 12 })}</strong>
              <span>Ideogram</span>
            </button>
          )}
        </div>
        <div className="quick-preset-hint" title={ideogramActive ? ideogramModel.name : (activeQuick ? `${activeQuick.base.name}${activeQuick.lora ? ` + ${activeQuick.lora.name}` : ""}` : "")}>
          {ideogramActive
            ? `${t("当前")}：Ideogram 4.6 · ${shortName(ideogramModel.name, 36)}`
            : activeQuick
              ? `${t("当前")}：${shortName(activeQuick.base.name, 36)}${activeQuick.lora ? ` + ${shortName(activeQuick.lora.name, 24)}` : ""}`
              : creative.workflow === "character"
                ? t("未找到可用换人模型。请安装 Singularity / H3 Ref2VA 主模型。")
                : t("点击自动选择当前模式的主模型、加速 LoRA 与采样参数。")}
        </div>
      </div>

      <div className="model-step-grid">
        <div className="model-step-main">
          <div className="step-subtitle-row">
            <h3 className="step-subtitle">{t("主模型与编码器")}</h3>
            <span className="count-badge">{t("{n} 项可用", { n: total })}</span>
          </div>

          {fields.checkpoint && (
            <div className="form-field">
              <label htmlFor="model-checkpoint-select">{t("DiT 主模型")}</label>
              <Select id="model-checkpoint-select" value={creative.checkpoint} onChange={(e) => changeCheckpoint(e.target.value)}
                aria-invalid={!creative.checkpoint ? true : undefined}
                aria-describedby={!creative.checkpoint ? "model-checkpoint-required" : undefined}>
                <option value="">{models.checkpoints.length ? t("请选择主模型…") : t("未发现模型，请配置模型路径")}</option>
                {models.checkpoints.map((item) => (
                  <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>
                ))}
              </Select>
              {!creative.checkpoint ? <small id="model-checkpoint-required" className="field-error" role="alert">{t("缺主模型")}</small> : null}
            </div>
          )}

          {fields.textEncoder && (
            <div className="form-field">
              <label htmlFor="model-text-encoder-select">{t("文本编码器")}</label>
              <Select id="model-text-encoder-select" value={creative.textEncoder} onChange={(e) => set({ textEncoder: e.target.value })}>
                <option value="">{t("自动匹配（推荐）")}</option>
                {models.text_encoders.map((item) => <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>)}
              </Select>
            </div>
          )}

          {fields.imageVae && (
            <div className="form-field">
              <label htmlFor="model-image-vae-select">{t("图像 VAE")}</label>
              <Select id="model-image-vae-select" value={creative.imageVae} onChange={(e) => set({ imageVae: e.target.value })}>
                <option value="">{t("自动匹配（推荐）")}</option>
                {imageVaes.map((item) => <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>)}
              </Select>
            </div>
          )}

          {isIdeogramModel(creative.checkpoint) && (
            <div className="form-field">
              <label htmlFor="model-snapback-select">{t("背景保持（Snapback）")}</label>
              <Select
                id="model-snapback-select"
                value={creative.snapback || ""}
                onChange={(e) => set({ snapback: e.target.value })}
                aria-describedby="model-snapback-hint"
              >
                <option value="">{t("自动（按参考图数量）")}</option>
                <option value="on">{t("on · 单图局部编辑，保留未改区域")}</option>
                <option value="off">{t("off · 全局改图 / 多参考融合")}</option>
              </Select>
              <small id="model-snapback-hint">
                {t("on 时自动省略")} <code>--size</code> {t("并匹配参考图尺寸，实现像素级背景保持；多参考默认 off，传")} <code>--vae</code> {t("覆盖 Flux.2 VAE。")}
              </small>
            </div>
          )}

          <div className="model-root-card">
            <div className="model-root-copy">
              <span>{t("当前模型根目录")}</span>
              <code>{settings?.models_dir || t("未设置")}</code>
            </div>
            <div className="model-root-actions">
              <button type="button" className="mini-button accent-outline" onClick={onOpenSettings}>{t("更改")}</button>
            </div>
          </div>
        </div>

        <div className="model-step-lora">
          <div className="lora-heading">
            <div>
              <h2>{t("LoRA 挂载列表")}</h2>
              <span style={{ color: "var(--faint)", fontSize: 10 }}>
                {t("已选 {n} 项", { n: selectedLoras })}
              </span>
            </div>
          </div>
          <div className="search-box">
            <span className="search-icon" aria-hidden="true" />
            <input value={loraQuery} onChange={(e) => setLoraQuery(e.target.value)}
              placeholder={t("搜索 LoRA 文件名…")} aria-label={t("搜索 LoRA 文件名")} />
          </div>
          <div className="lora-list">
            {visibleLoras.length === 0 && (
              <div className="lora-empty">{t("当前工作流没有可用 LoRA。切换工作流后会显示对应配方。")}</div>
            )}
            {visibleLoras.length > 0 && filteredLoras.length === 0 && (
              <div className="lora-empty">{t("没有匹配的 LoRA。")}</div>
            )}
            {filteredLoras.map((item) => {
              const entry = loras.get(item.path) || { checked: false, strength: 1, modifier: "" };
              const showGating = entry.checked && (entry.modifier === "branch" || entry.modifier === "fold");
              return (
                <div key={item.path} className="lora-item">
                  <label className="lora-row">
                    <input
                      type="checkbox"
                      checked={entry.checked}
                      onChange={(e) => updateLora(item.path, { checked: e.target.checked })}
                    />
                    <span className="lora-copy">
                      <span className="lora-name" title={`${item.name}\n${t(loraUsageHint(item.name))}`}>
                        {shortName(item.name, 26)}
                      </span>
                      <span className="lora-tags">
                        {loraTags(item.name).map((tag) => <em key={tag}>{t(tag)}</em>)}
                      </span>
                    </span>
                    <input
                      className="lora-strength"
                      type="number"
                      min="0"
                      max="5"
                      step="0.05"
                      value={entry.strength}
                      disabled={!entry.checked}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n)) updateLora(item.path, { strength: n });
                      }}
                    />
                    <Select
                      className="lora-modifier"
                      value={entry.modifier || ""}
                      disabled={!entry.checked}
                      onChange={(e) => updateLora(item.path, { modifier: e.target.value })}
                    >
                      <option value="">{t("标准")}</option>
                      <option value="fold">{t("fold 折叠")}</option>
                      <option value="branch">{t("branch 旁路")}</option>
                      <option value="ref">{t("ref 参考")}</option>
                    </Select>
                  </label>
                  {showGating ? (
                    <div className="lora-gating-row">
                      {entry.modifier === "branch" ? (
                        <input
                          className="lora-gate-input"
                          type="text"
                          placeholder="sigma 0.76..1.0"
                          aria-label={t("LoRA sigma 门控")}
                          value={entry.sigma || ""}
                          onChange={(e) => updateLora(item.path, { sigma: e.target.value })}
                        />
                      ) : null}
                      <input
                        className="lora-gate-input"
                        type="text"
                        placeholder="blocks 0..41"
                        aria-label={t("LoRA blocks 门控")}
                        value={entry.blocks || ""}
                        onChange={(e) => updateLora(item.path, { blocks: e.target.value })}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="lora-modifier-hint">
            {t("fold 折叠 = 加载时并入主模型，仅 INT8/BF16 可用，零额外开销；branch 旁路 = 运行时挂载，INT4 可用，有少量额外开销；ref 参考 = 仅作用于参考 token，需 CodecOPSD LoRA 并配合 --ref-tokens codec。")}
          </div>
          <div className="lora-modifier-hint">
            {t("Tela 0.6.3+：branch 支持 sigma=lo..hi 步域门控（0–1）；fold / branch 支持 blocks=0..41 块门控。")}
          </div>
        </div>
      </div>
    </div>
  );
}
