import React, { useState } from "react";
import { postJson, toast } from "./api.js";

export function SettingsModal({ settings, system, models, onClose, onSaved }) {
  const [draft, setDraft] = useState({
    models_dir: settings?.models_dir || "",
    tela_path: settings?.tela_path || "",
    output_dir: settings?.output_dir || "",
    offline: Boolean(settings?.offline),
    device: String(settings?.device ?? "0"),
    vram_budget: settings?.vram_budget || "",
    ram_budget: settings?.ram_budget || "",
    spill_dir: settings?.spill_dir || "",
  });
  const [saving, setSaving] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = await postJson("/api/settings", draft);
      onSaved(payload);
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setSaving(false);
    }
  };

  const gpus = system.gpus || [];
  const summary = [
    `引擎：${system.version || "未检测到"}`,
    `显卡：${gpus.map((g) => `${g.name}(${Math.round(g.vram_total_mb / 1024)}GB)`).join("、") || "无"}`,
    `主模型：${models.checkpoints.length} · LoRA：${models.loras.length}`,
  ].join("\n");

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">CONFIGURATION</span>
            <h2>模型与运行路径</h2>
          </div>
          <button className="icon-button" onClick={onClose}>✕</button>
        </div>
        <form onSubmit={save}>
          <div className="settings-field emphasized">
            <label>模型根目录</label>
            <input value={draft.models_dir} onChange={(e) => setDraft({ ...draft, models_dir: e.target.value })} spellCheck="false" />
            <small>对应 <code>TELA_MODELS</code>。Tela 会从 <code>diffusion_models</code>、<code>loras</code>、<code>text_encoders</code>、<code>vae</code> 等子目录读取。</small>
          </div>
          <div className="settings-field">
            <label>Tela 可执行文件</label>
            <input value={draft.tela_path} onChange={(e) => setDraft({ ...draft, tela_path: e.target.value })} spellCheck="false" />
          </div>
          <div className="settings-field">
            <label>作品输出目录</label>
            <input value={draft.output_dir} onChange={(e) => setDraft({ ...draft, output_dir: e.target.value })} spellCheck="false" />
          </div>
          <div className="settings-field">
            <label>使用显卡</label>
            <select value={draft.device} onChange={(e) => setDraft({ ...draft, device: e.target.value })}>
              <option value="0">显卡 0（默认）</option>
              <option value="1">显卡 1</option>
              <option value="2">显卡 2</option>
              <option value="3">显卡 3</option>
              <option value="auto">自动</option>
            </select>
            <small>多卡机器可指定渲染所用显卡。检测到的显卡见扫描摘要。</small>
          </div>
          <div className="settings-field split-field">
            <div>
              <label>显存预算</label>
              <select value={draft.vram_budget} onChange={(e) => setDraft({ ...draft, vram_budget: e.target.value })}>
                <option value="">自动</option>
                <option value="6gb">6 GB</option>
                <option value="8gb">8 GB</option>
                <option value="12gb">12 GB</option>
                <option value="16gb">16 GB</option>
                <option value="24gb">24 GB</option>
                <option value="32gb">32 GB</option>
              </select>
            </div>
            <div>
              <label>内存预算</label>
              <select value={draft.ram_budget} onChange={(e) => setDraft({ ...draft, ram_budget: e.target.value })}>
                <option value="">自动</option>
                <option value="8gb">8 GB</option>
                <option value="16gb">16 GB</option>
                <option value="32gb">32 GB</option>
                <option value="64gb">64 GB</option>
              </select>
            </div>
          </div>
          <div className="settings-field">
            <label>显存溢出目录</label>
            <div className="input-with-button">
              <input value={draft.spill_dir} onChange={(e) => setDraft({ ...draft, spill_dir: e.target.value })} spellCheck="false" placeholder="留空使用默认缓存目录" />
              <button type="button" className="mini-button" onClick={() => postJson("/api/open-spill", {}).catch((err) => toast(err.message, "error"))}>打开</button>
            </div>
            <small>显存不足时将中间张量换出到该目录。留空使用 Tela 默认缓存目录。</small>
          </div>
          <label className="switch-row modal-switch">
            <span><strong>离线模式</strong><small>禁止 Tela 从网络下载缺失权重。模型已齐全时建议开启。</small></span>
            <input type="checkbox" checked={draft.offline} onChange={(e) => setDraft({ ...draft, offline: e.target.checked })} />
            <span className="switch-track" />
          </label>
          <div className="scan-summary">{summary}</div>
          <div className="modal-actions">
            <button type="button" className="button secondary-button" onClick={onClose}>取消</button>
            <button type="submit" className="button model-path-button" disabled={saving}>{saving ? "正在扫描…" : "保存并重新扫描"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
