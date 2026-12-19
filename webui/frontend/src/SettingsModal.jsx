import React, { useEffect, useState } from "react";
import { api, postJson, toast } from "./api.js";
import { Select } from "./Select.jsx";

const BUDGET_STEPS = [6, 8, 12, 16, 24, 32];

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function recommendedBudget(gpu) {
  if (!gpu?.vram_total_mb) return "";
  const totalGb = gpu.vram_total_mb / 1024;
  const fit = BUDGET_STEPS.filter((gb) => gb <= totalGb);
  return fit.length ? `${fit[fit.length - 1]}gb` : "";
}

function PathPicker({ kind, extensions, initial, onPick, onClose }) {
  const [current, setCurrent] = useState("");
  const [parent, setParent] = useState("");
  const [address, setAddress] = useState(initial || "");
  const [entries, setEntries] = useState([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);

  const load = async (path) => {
    setLoading(true);
    try {
      const data = await postJson("/api/browse-paths", { path, kind, extensions });
      setCurrent(data.current || "");
      setParent(data.parent || "");
      setAddress(data.current || "");
      setEntries(data.entries || []);
      setSelected("");
    } catch (error) {
      toast(error.message, "error", 5000);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(initial || "");
  }, []);

  const openItem = (item) => {
    if (item.kind === "directory") {
      load(item.path);
    } else {
      onPick(item.path);
    }
  };

  return (
    <div className="picker-backdrop" onClick={onClose}>
      <div className="picker-card" onClick={(e) => e.stopPropagation()}>
        <div className="picker-header">
          <div>
            <span className="eyebrow">LOCAL PATH</span>
            <h3>{kind === "file" ? "选择文件" : "选择目录"}</h3>
          </div>
          <button type="button" className="icon-button" onClick={onClose}>✕</button>
        </div>
        <div className="picker-toolbar">
          <button type="button" className="mini-button" onClick={() => load(parent)}>↑ 上级</button>
          <button type="button" className="mini-button" onClick={() => load("")}>此电脑</button>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") load(address); }}
            spellCheck="false"
            placeholder="输入路径后按回车"
          />
          <button type="button" className="mini-button" onClick={() => load(address)} disabled={loading}>前往</button>
        </div>
        <div className="picker-list">
          {entries.length === 0 && !loading ? (
            <div className="picker-empty">没有可显示的项目</div>
          ) : null}
          {entries.map((item) => (
            <button
              type="button"
              key={item.path}
              className={`picker-item${selected === item.path ? " selected" : ""}`}
              onClick={() => setSelected(item.path)}
              onDoubleClick={() => openItem(item)}
              title={item.path}
            >
              <span className="picker-icon">{item.kind === "directory" ? "▣" : "◇"}</span>
              <span className="picker-name">{item.name}</span>
            </button>
          ))}
        </div>
        <div className="picker-footer">
          <span className="picker-current" title={current || "此电脑"}>{current || "此电脑"}</span>
          <div className="picker-actions">
            <button type="button" className="mini-button" onClick={onClose}>取消</button>
            <button
              type="button"
              className="mini-button accent-outline"
              onClick={() => onPick(selected || current)}
              disabled={loading || (!selected && !current)}
            >
              确定
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function PathRow({ label, value, onChange, kind, extensions, hint, emphasized }) {
  const [picking, setPicking] = useState(false);
  return (
    <div className={`settings-field${emphasized ? " emphasized" : ""}`}>
      <label>{label}</label>
      <div className="input-with-button">
        <input value={value} onChange={(e) => onChange(e.target.value)} spellCheck="false" />
        <button type="button" className="mini-button" onClick={() => setPicking(true)}>选择</button>
      </div>
      {hint ? <small>{hint}</small> : null}
      {picking ? (
        <PathPicker
          kind={kind}
          extensions={extensions}
          initial={value}
          onClose={() => setPicking(false)}
          onPick={(path) => { onChange(path); setPicking(false); }}
        />
      ) : null}
    </div>
  );
}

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
  const [pickingSpill, setPickingSpill] = useState(false);
  const [uploadStats, setUploadStats] = useState(null);
  const [confirmClean, setConfirmClean] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    api("/api/uploads/stats").then(setUploadStats).catch(() => setUploadStats(null));
  }, []);

  const cleanUploads = async () => {
    if (!confirmClean) { setConfirmClean(true); return; }
    setCleaning(true);
    try {
      const result = await postJson("/api/uploads/cleanup", {});
      toast(`已清理 ${result.removed.length} 个未引用文件，释放 ${formatBytes(result.bytes)}。`, "success");
      setUploadStats(await api("/api/uploads/stats"));
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setConfirmClean(false);
      setCleaning(false);
    }
  };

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
  const selectedGpu = gpus.find((g) => String(g.index) === String(draft.device)) || gpus[0] || null;
  const selectedVramGb = selectedGpu?.vram_total_mb ? Math.round(selectedGpu.vram_total_mb / 1024) : 0;
  const recommended = recommendedBudget(selectedGpu);
  const budgetGb = draft.vram_budget ? Number(String(draft.vram_budget).replace(/gb$/i, "")) : 0;
  const budgetTooHigh = selectedVramGb > 0 && budgetGb > selectedVramGb;
  const deviceOptions = gpus.length
    ? gpus.map((g) => [String(g.index), `显卡 ${g.index} · ${g.name}（${Math.round(g.vram_total_mb / 1024)} GB）`])
    : [["0", "显卡 0（默认）"], ["1", "显卡 1"], ["2", "显卡 2"], ["3", "显卡 3"]];
  if (String(draft.device) !== "auto" && !deviceOptions.some(([value]) => value === String(draft.device))) {
    deviceOptions.push([String(draft.device), `显卡 ${draft.device}`]);
  }
  deviceOptions.push(["auto", "自动"]);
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
          <PathRow
            emphasized
            label="模型根目录"
            value={draft.models_dir}
            onChange={(value) => setDraft({ ...draft, models_dir: value })}
            kind="directory"
            hint={<>对应 <code>TELA_MODELS</code>。Tela 会从 <code>diffusion_models</code>、<code>loras</code>、<code>text_encoders</code>、<code>vae</code> 等子目录读取。</>}
          />
          <PathRow
            label="Tela 可执行文件"
            value={draft.tela_path}
            onChange={(value) => setDraft({ ...draft, tela_path: value })}
            kind="file"
            extensions={[".exe"]}
          />
          <PathRow
            label="作品输出目录"
            value={draft.output_dir}
            onChange={(value) => setDraft({ ...draft, output_dir: value })}
            kind="directory"
          />
          <div className="settings-field">
            <label>使用显卡</label>
            <Select value={draft.device} onChange={(e) => setDraft({ ...draft, device: e.target.value })}>
              {deviceOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Select>
            <small>多卡机器可指定渲染所用显卡。检测到的显卡见扫描摘要。</small>
          </div>
          <div className="settings-field split-field">
            <div>
              <label>显存预算</label>
              <Select value={draft.vram_budget} onChange={(e) => setDraft({ ...draft, vram_budget: e.target.value })}>
                <option value="">自动</option>
                <option value="6gb">6 GB</option>
                <option value="8gb">8 GB</option>
                <option value="12gb">12 GB</option>
                <option value="16gb">16 GB</option>
                <option value="24gb">24 GB</option>
                <option value="32gb">32 GB</option>
              </Select>
              {recommended ? (
                <small className="budget-hint">
                  {selectedVramGb} GB 显存，推荐 {recommended.replace("gb", " GB")}
                  {draft.vram_budget !== recommended ? (
                    <button type="button" className="budget-apply" onClick={() => setDraft({ ...draft, vram_budget: recommended })}>应用</button>
                  ) : null}
                </small>
              ) : null}
              {budgetTooHigh ? <small className="budget-warning">预算高于显卡显存，可能触发换出或 OOM。</small> : null}
            </div>
            <div>
              <label>内存预算</label>
              <Select value={draft.ram_budget} onChange={(e) => setDraft({ ...draft, ram_budget: e.target.value })}>
                <option value="">自动</option>
                <option value="8gb">8 GB</option>
                <option value="16gb">16 GB</option>
                <option value="32gb">32 GB</option>
                <option value="64gb">64 GB</option>
              </Select>
            </div>
          </div>
          <div className="settings-field">
            <label>显存溢出目录</label>
            <div className="input-with-button">
              <input value={draft.spill_dir} onChange={(e) => setDraft({ ...draft, spill_dir: e.target.value })} spellCheck="false" placeholder="留空使用默认缓存目录" />
              <button type="button" className="mini-button" onClick={() => setPickingSpill(true)}>选择</button>
              <button type="button" className="mini-button" onClick={() => postJson("/api/open-spill", {}).catch((err) => toast(err.message, "error"))}>打开</button>
            </div>
            {pickingSpill ? (
              <PathPicker
                kind="directory"
                initial={draft.spill_dir}
                onClose={() => setPickingSpill(false)}
                onPick={(path) => { setDraft({ ...draft, spill_dir: path }); setPickingSpill(false); }}
              />
            ) : null}
            <small>显存不足时将中间张量换出到该目录。留空使用 Tela 默认缓存目录。</small>
          </div>
          <label className="switch-row modal-switch">
            <span><strong>离线模式</strong><small>禁止 Tela 从网络下载缺失权重。模型已齐全时建议开启。</small></span>
            <input type="checkbox" checked={draft.offline} onChange={(e) => setDraft({ ...draft, offline: e.target.checked })} />
            <span className="switch-track" />
          </label>
          <div className="settings-field upload-cleanup">
            <label>上传素材缓存</label>
            <small>
              共 {uploadStats?.count ?? "--"} 个文件（{formatBytes(uploadStats?.bytes)}），其中未被任务引用 {uploadStats?.unused_count ?? "--"} 个，可释放 {formatBytes(uploadStats?.unused_bytes)}。
              清理只删除未引用文件，历史任务仍在用的素材会保留。
            </small>
            <button
              type="button"
              className={`mini-button${confirmClean ? " danger-button" : ""}`}
              onClick={cleanUploads}
              disabled={cleaning || !uploadStats?.unused_count}
            >
              {cleaning ? "清理中…" : confirmClean ? `确认清理 ${uploadStats?.unused_count ?? 0} 个` : "清理未引用素材"}
            </button>
            {confirmClean && <small className="budget-warning">再次点击确认删除，此操作不可撤销。</small>}
          </div>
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
