import React, { useState } from "react";
import { toast, shortName } from "./api.js";

const QUICK_STEPS = [4, 6, 8];
const QUICK_RECIPES = {
  4: { label: "极速", sampler: "euler", cfg: 1, shift: "12/3", knots: "" },
  6: { label: "均衡", sampler: "lcm", cfg: 1, shift: "", knots: "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0" },
  8: { label: "画质", sampler: "euler", cfg: 1, shift: "12/3", knots: "" },
};
export const QUICK_MODE_LABELS = { t2va: "文本生视频", fl2va: "首尾帧", ref2va: "参考驱动", image: "H3 生图" };
const BASE_PATTERNS = {
  int8: {
    ref2va: [/ref2va.*pruned.*int8/i, /singularity.*ref2va.*int8/i, /minimax_h3_ref2va.*int8/i],
    fl2va: [/fl2va.*pruned.*int8/i, /minimax_h3_fl2va.*int8/i],
    t2va: [/fl2va.*pruned.*int8/i, /minimax_h3_fl2va.*int8/i],
    image: [/h3[-_]image.*int8/i, /minimax_h3_image.*int8/i],
  },
  int4: {
    ref2va: [/^minimax-h3-ref2va-int4/i],
    fl2va: [/^minimax-h3-fl2va-int4/i],
    t2va: [/^minimax-h3-fl2va-int4/i],
    image: [/^minimax-h3-image-int4/i],
  },
};
const TEXT_ENCODER_PATTERNS = {
  int8: [/qwen3vl.*int8/i],
  int4: [/qwen3vl.*int4/i],
};
export function quantForPrecision(precision) {
  return precision === "int4" ? "dit=w4a8 text=w4a8" : "dit=int8 text=int8";
}
export function loraModifierForPrecision(precision) {
  return precision === "int4" ? "branch" : "fold";
}
const LORA_PATTERNS = {
  ref2va: {
    4: [/ref2v.*turbo.*4step/i, /turbo.*4step.*ref2v/i],
    6: [/pika.*ref2va/i, /pika.*ref2v/i],
    8: [/ref2v.*turbo.*8step/i, /turbo.*8step.*ref2v/i],
  },
  fl2va: {
    4: [/fl2v.*turbo.*4step/i, /turbo.*4step.*fl2v/i],
    6: [/pika.*fl2va/i, /pika.*fl2v/i],
    8: [/fl2v.*turbo.*8step/i, /turbo.*8step.*fl2v/i],
  },
  image: { 4: [], 6: [], 8: [] },
};
LORA_PATTERNS.t2va = LORA_PATTERNS.fl2va;

const WORKFLOW_MODEL_FIELDS = {
  text: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  frames: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  character: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  reference: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  storyboard: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  extend: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  dub: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  edit: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  image: { checkpoint: true, textEncoder: true, imageVae: true, upscaler: false },
  upscale: { checkpoint: false, textEncoder: false, imageVae: false, upscaler: false },
};

function modelFieldsFor(creative) {
  if (creative?.workflow === "upscale" || creative?.mode === "upscale") return WORKFLOW_MODEL_FIELDS.upscale;
  if (creative?.workflow === "image" || creative?.mode === "image") return WORKFLOW_MODEL_FIELDS.image;
  return WORKFLOW_MODEL_FIELDS[creative?.workflow] || WORKFLOW_MODEL_FIELDS.text;
}

export function loraVisibleFor(target, name) {
  const workflowId = typeof target === "string" ? target : (target?.workflow || "");
  const mode = typeof target === "string" ? "" : (target?.mode || "");
  const value = String(name || "");
  if (/codecopsd/i.test(value)) return mode === "ref2va";
  if (/pi_h3.*dwd_adapter/i.test(value)) return workflowId === "text" || workflowId === "frames";
  if (/ref2v/i.test(value)) return mode === "ref2va";
  if (/fl2v/i.test(value)) return mode === "t2va" || mode === "fl2va";
  return true;
}

export function loraSteps(name) {
  const value = String(name || "");
  return [...new Set(
    [...value.matchAll(/(?:^|[^0-9])(4|6|8)[-_]?step/gi)].map((match) => match[1])
  )].sort();
}

export function loraUsageHint(name) {
  const value = String(name || "");
  if (/codecopsd/i.test(value)) return "仅 Ref2VA：LoRA 修饰符选 ref，高级参数参考编码填 codec。";
  if (/pi_h3.*dwd_adapter/i.test(value)) return "pi-H3 DWD：仅文生视频/首尾帧，推荐填到高级参数的 DWD 适配器，不要当普通 LoRA。";
  const steps = loraSteps(value);
  const stepText = steps.length ? ` ${steps.join("、")} 步` : "";
  if (/ref2v/i.test(value)) return `Ref2VA${stepText}自动配方。`;
  if (/fl2v/i.test(value)) return `文生视频 / 首尾帧${stepText}自动配方。`;
  return "通用 LoRA，可手动挂载。";
}

export function loraTags(name) {
  const value = String(name || "");
  const tags = [];
  if (/codecopsd|dwd_adapter/i.test(value)) tags.push("特殊");
  for (const step of loraSteps(value)) tags.push(`${step}步`);
  if (/ref2v/i.test(value)) tags.push("Ref2VA");
  if (/fl2v/i.test(value)) tags.push("FL2VA");
  if (/int4|w4a8/i.test(value)) tags.push("INT4");
  else if (/int8/i.test(value)) tags.push("INT8");
  return [...new Set(tags)].slice(0, 4);
}

function firstMatch(items, patterns) {
  for (const pattern of patterns || []) {
    const found = items.find((item) => pattern.test(item.name));
    if (found) return found;
  }
  return null;
}

export function resolveQuickPreset(mode, steps, models, precision = "int4") {
  const normalizedMode = BASE_PATTERNS.int8[mode] ? mode : "t2va";
  const normalizedPrecision = precision === "int4" ? "int4" : "int8";
  const recipe = QUICK_RECIPES[steps] || QUICK_RECIPES[6];
  const base = firstMatch(models.checkpoints || [], BASE_PATTERNS[normalizedPrecision][normalizedMode]);
  const lora = firstMatch(models.loras || [], LORA_PATTERNS[normalizedMode]?.[steps]);
  const textEncoder = firstMatch(models.text_encoders || [], TEXT_ENCODER_PATTERNS[normalizedPrecision]);
  return {
    steps,
    precision: normalizedPrecision,
    recipe: normalizedMode === "image" ? { ...recipe, sampler: "lcm", shift: "", knots: "" } : recipe,
    base,
    lora,
    textEncoder,
    quant: quantForPrecision(normalizedPrecision),
  };
}

export function ModelStep({
  models, settings, creative, set, loras, setLoras,
  onOpenSettings,
}) {
  const [loraQuery, setLoraQuery] = useState("");
  const fields = modelFieldsFor(creative);

  const applyQuickPreset = (steps, precisionOverride) => {
    const precision = precisionOverride || creative.precision || "int4";
    const preset = resolveQuickPreset(creative.mode, steps, models, precision);
    if (!preset.base) {
      toast(`当前模型目录没有适合「${QUICK_MODE_LABELS[creative.mode] || creative.mode}」的 ${precision.toUpperCase()} 主模型。`, "warning", 5000);
      return;
    }
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    if (preset.lora) {
      next.set(preset.lora.path, {
        checked: true,
        strength: 1,
        modifier: loraModifierForPrecision(precision),
      });
    }
    setLoras(next);
    set({
      checkpoint: preset.base.path,
      preset: "",
      precision,
      sampler: preset.recipe.sampler,
      steps: String(steps),
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: preset.recipe.knots,
      shift: preset.recipe.shift,
      textEncoder: preset.textEncoder?.path || "",
      quant: preset.quant,
      dwdAdapter: "",
    });
    const label = precision === "int4" ? "INT4 低显存" : "INT8 高画质";
    if (preset.lora) {
      toast(`已应用 ${label} · ${steps} 步${preset.recipe.label}：${preset.base.name} + ${preset.lora.name}`, "success", 5500);
    } else if (creative.mode === "image") {
      toast(`已应用 ${label} · ${steps} 步预设：${preset.base.name}`, "success", 5000);
    } else {
      toast(`已切换 ${label} 主模型与 ${steps} 步参数，但未找到匹配的加速 LoRA。`, "warning", 5500);
    }
  };

  const choosePrecision = (precision) => {
    const steps = Number(creative.steps) || 6;
    const probe = resolveQuickPreset(creative.mode, steps, models, precision);
    if (!probe.base) {
      toast(`当前模型目录没有适合「${QUICK_MODE_LABELS[creative.mode] || creative.mode}」的 ${precision.toUpperCase()} 主模型。`, "warning", 5000);
      return;
    }
    applyQuickPreset(steps, precision);
  };

  const quickPresets = QUICK_STEPS.map((steps) => {
    const preset = resolveQuickPreset(creative.mode, steps, models, creative.precision);
    const active = Boolean(preset.base)
      && creative.checkpoint === preset.base.path
      && creative.precision === preset.precision
      && Number(creative.steps) === steps
      && (preset.lora ? Boolean(loras.get(preset.lora.path)?.checked) : true);
    return { ...preset, active };
  });
  const activeQuick = quickPresets.find((preset) => preset.active);

  const visibleLoras = models.loras.filter((item) => loraVisibleFor(creative, item.name));
  const filteredLoras = visibleLoras.filter((item) =>
    item.name.toLowerCase().includes(loraQuery.trim().toLowerCase())
  );
  const imageVaes = models.vaes.filter((item) => /image/i.test(item.name));
  const selectedLoras = [...loras.values()].filter((value) => value.checked).length;
  const total =
    (fields.checkpoint ? models.checkpoints.length : 0) +
    visibleLoras.length +
    (fields.textEncoder ? models.text_encoders.length : 0) +
    (fields.imageVae ? imageVaes.length : 0) +
    (fields.upscaler ? (models.upscalers?.length || 0) : 0);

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
            <h2>一键步数预设</h2>
          </div>
          <span className="quick-preset-mode">{QUICK_MODE_LABELS[creative.mode] || creative.mode}</span>
        </div>
        <div className="precision-row">
          <span className="precision-label">精度</span>
          <div className="precision-segment" role="group" aria-label="模型精度">
            {[
              ["int4", "INT4", "低显存"],
              ["int8", "INT8", "高画质"],
            ].map(([value, short, hint]) => (
              <button
                key={value}
                type="button"
                className={`precision-segment-button${creative.precision === value ? " active" : ""}`}
                onClick={() => choosePrecision(value)}
                title={`切换到 ${short}（${hint}），并重新应用当前步数预设`}
              >
                <strong>{short}</strong>
                <small>{hint}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="precision-hint">
          INT4（W4A8）更省显存，为默认；INT8 画质更稳。切换会重新匹配主模型、文本编码器与量化参数。
          <span>当前 quant：{creative.quant || "自动"}</span>
        </div>
        <div className="quick-preset-grid">
          {quickPresets.map((preset) => (
            <button
              key={preset.steps}
              type="button"
              className={`quick-preset-button${preset.active ? " active" : ""}`}
              onClick={() => applyQuickPreset(preset.steps)}
              disabled={!preset.base}
              title={preset.base ? `使用 ${preset.base.name}${preset.lora ? ` + ${preset.lora.name}` : ""}` : "当前模式没有可用主模型"}
            >
              <strong>{preset.steps}步</strong>
              <span>{preset.recipe.label}</span>
            </button>
          ))}
        </div>
        <div className="quick-preset-hint" title={activeQuick ? `${activeQuick.base.name}${activeQuick.lora ? ` + ${activeQuick.lora.name}` : ""}` : ""}>
          {activeQuick
            ? `当前：${shortName(activeQuick.base.name, 36)}${activeQuick.lora ? ` + ${shortName(activeQuick.lora.name, 24)}` : ""}`
            : "点击自动选择当前模式的主模型、加速 LoRA 与采样参数。"}
        </div>
      </div>

      <div className="model-step-grid">
        <div className="model-step-main">
          <div className="step-subtitle-row">
            <h3 className="step-subtitle">主模型与编码器</h3>
            <span className="count-badge">{total} 项可用</span>
          </div>

          {fields.checkpoint && (
            <div className="form-field">
              <label>DiT 主模型</label>
              <select value={creative.checkpoint} onChange={(e) => set({ checkpoint: e.target.value })}>
                <option value="">{models.checkpoints.length ? "请选择主模型…" : "未发现模型，请配置模型路径"}</option>
                {models.checkpoints.map((item) => (
                  <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>
                ))}
              </select>
            </div>
          )}

          {fields.textEncoder && (
            <div className="form-field">
              <label>文本编码器</label>
              <select value={creative.textEncoder} onChange={(e) => set({ textEncoder: e.target.value })}>
                <option value="">自动匹配（推荐）</option>
                {models.text_encoders.map((item) => <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>)}
              </select>
            </div>
          )}

          {fields.imageVae && (
            <div className="form-field">
              <label>图像 VAE</label>
              <select value={creative.imageVae} onChange={(e) => set({ imageVae: e.target.value })}>
                <option value="">自动匹配（推荐）</option>
                {imageVaes.map((item) => <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>)}
              </select>
            </div>
          )}

          {fields.upscaler && (
            <div className="form-field">
              <label>管线超分</label>
              <select value={creative.upscaler} onChange={(e) => set({ upscaler: e.target.value })}>
                <option value="">{models.upscalers?.length ? "不启用超分" : "无可用超分模型"}</option>
                {(models.upscalers || []).map((item) => <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>)}
              </select>
              <small>在输出后追加超分，支持 RelayVSR / SeedVR2 等模型。</small>
            </div>
          )}

          <div className="model-root-card">
            <div className="model-root-copy">
              <span>当前模型根目录</span>
              <code>{settings?.models_dir || "未设置"}</code>
            </div>
            <div className="model-root-actions">
              <button type="button" className="mini-button accent-outline" onClick={onOpenSettings}>更改</button>
            </div>
          </div>
        </div>

        <div className="model-step-lora">
          <div className="lora-heading">
            <div>
              <h2>LoRA 挂载列表</h2>
              <span style={{ color: "var(--faint)", fontSize: 10 }}>
                已选 {selectedLoras} 项
              </span>
            </div>
          </div>
          <div className="search-box">
            <span className="search-icon" />
            <input value={loraQuery} onChange={(e) => setLoraQuery(e.target.value)} placeholder="搜索 LoRA 文件名…" />
          </div>
          <div className="lora-list">
            {visibleLoras.length === 0 && (
              <div className="lora-empty">当前工作流没有可用 LoRA。切换工作流后会显示对应配方。</div>
            )}
            {visibleLoras.length > 0 && filteredLoras.length === 0 && (
              <div className="lora-empty">没有匹配的 LoRA。</div>
            )}
            {filteredLoras.map((item) => {
              const entry = loras.get(item.path) || { checked: false, strength: 1, modifier: "" };
              return (
                <label key={item.path} className="lora-row">
                  <input
                    type="checkbox"
                    checked={entry.checked}
                    onChange={(e) => updateLora(item.path, { checked: e.target.checked })}
                  />
                  <span className="lora-copy">
                    <span className="lora-name" title={`${item.name}\n${loraUsageHint(item.name)}`}>
                      {shortName(item.name, 26)}
                    </span>
                    <span className="lora-tags">
                      {loraTags(item.name).map((tag) => <em key={tag}>{tag}</em>)}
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
                  <select
                    className="lora-modifier"
                    value={entry.modifier || ""}
                    disabled={!entry.checked}
                    onChange={(e) => updateLora(item.path, { modifier: e.target.value })}
                  >
                    <option value="">标准</option>
                    <option value="fold">fold</option>
                    <option value="branch">branch</option>
                    <option value="ref">ref</option>
                  </select>
                </label>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
