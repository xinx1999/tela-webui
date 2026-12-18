import React, { useState } from "react";

export function ModelPanel({ models, presets, settings, creative, set, loras, setLoras, onOpenSettings }) {
  const [loraQuery, setLoraQuery] = useState("");

  const filteredLoras = models.loras.filter((item) =>
    item.name.toLowerCase().includes(loraQuery.trim().toLowerCase())
  );
  const imageVaes = models.vaes.filter((item) => /image/i.test(item.name));
  const total =
    models.checkpoints.length + models.loras.length + models.text_encoders.length +
    models.vaes.length + (models.upscalers?.length || 0);

  const updateLora = (path, patch) => {
    const next = new Map(loras);
    const entry = next.get(path) || { checked: false, strength: 1, modifier: "" };
    next.set(path, { ...entry, ...patch });
    setLoras(next);
  };

  return (
    <aside className="left-column">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">MODELS</span>
            <h1>模型与权重</h1>
          </div>
          <span className="count-badge">{total} 项</span>
        </div>
        <div style={{ padding: 16 }}>
          <div className="form-field">
            <label>DiT 主模型</label>
            <select value={creative.checkpoint} onChange={(e) => set({ checkpoint: e.target.value })}>
              <option value="">{models.checkpoints.length ? "请选择主模型…" : "未发现模型，请配置模型路径"}</option>
              {models.checkpoints.map((item) => (
                <option key={item.path} value={item.path}>{item.name}</option>
              ))}
            </select>
          </div>

          <div className="form-field">
            <label>引擎预设</label>
            <select value={creative.preset} onChange={(e) => set({ preset: e.target.value })}>
              <option value="">不启用预设覆盖</option>
              {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            </select>
          </div>

          <div className="form-field">
            <label>文本编码器</label>
            <select value={creative.textEncoder} onChange={(e) => set({ textEncoder: e.target.value })}>
              <option value="">自动匹配（推荐）</option>
              {models.text_encoders.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
            </select>
          </div>

          <div className="form-field">
            <label>图像 VAE</label>
            <select value={creative.imageVae} onChange={(e) => set({ imageVae: e.target.value })}>
              <option value="">自动匹配（推荐）</option>
              {imageVaes.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
            </select>
          </div>

          <div className="form-field">
            <label>管线超分</label>
            <select value={creative.upscaler} onChange={(e) => set({ upscaler: e.target.value })}>
              <option value="">{models.upscalers?.length ? "不启用超分" : "无可用超分模型"}</option>
              {(models.upscalers || []).map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
            </select>
            <small>在输出后追加超分，支持 RelayVSR / SeedVR2 等模型。</small>
          </div>

          <div className="divider" />

          <div className="lora-heading">
            <div>
              <h2>LoRA 挂载列表</h2>
              <span style={{ color: "var(--faint)", fontSize: 10 }}>
                已选 {[...loras.values()].filter((v) => v.checked).length} 项
              </span>
            </div>
          </div>
          <div className="search-box">
            <span className="search-icon" />
            <input value={loraQuery} onChange={(e) => setLoraQuery(e.target.value)} placeholder="搜索 LoRA 文件名…" />
          </div>
          <div className="lora-list">
            {models.loras.length === 0 && (
              <div className="lora-empty">未发现 LoRA。将 .safetensors 放入模型目录的 loras 子文件夹后重新检测。</div>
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
                  <span className="lora-name">{item.name}</span>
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

          <div className="model-root-card">
            <div className="model-root-copy">
              <span>当前模型根目录</span>
              <code>{settings?.models_dir || "未设置"}</code>
            </div>
            <button className="mini-button accent-outline" onClick={onOpenSettings}>更改</button>
          </div>
        </div>
      </section>
    </aside>
  );
}
