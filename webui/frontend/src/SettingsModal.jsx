import React, { useEffect, useState } from "react";
import { api, formatBytes, postJson, toast } from "./api.js";
import { Select } from "./Select.jsx";

const BUDGET_STEPS = [6, 8, 12, 16, 24, 32];

function ServeSection({ settings, draft, setDraft }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const running = Boolean(status?.running);

  const refresh = () => api("/api/serve/status").then(setStatus).catch(() => {});
  useEffect(() => { refresh(); }, []);

  const act = async (path) => {
    setBusy(true);
    try {
      const result = await postJson(`/api/serve/${path}`, {});
      if (path === "free") {
        // /free 只卸载显存、进程保持存活；重新拉真实 status，别用 /free 的原始响应覆盖界面状态
        await refresh();
      } else {
        setStatus(result);
      }
      toast(path === "start" ? "Tela Serve 已启动。" : path === "stop" ? "Tela Serve 已停止。" : "已释放 Tela Serve 显存（服务仍在运行）。", "success", 4000);
    } catch (error) {
      toast(error.message, "error", 6000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-section serve-section">
      <h3>常驻引擎（tela serve）</h3>
      <p className="serve-intro">可选：启动一个常驻 Tela HTTP 服务，供 ComfyUI 等 OpenAI 兼容客户端复用热权重。WebUI 自身的创作向导仍走 <code>tela render</code>，功能不受影响。</p>
      <div className="settings-field split-field">
        <div>
          <label>监听地址</label>
          <input value={draft.serve_listen} placeholder="127.0.0.1:8765" onChange={(e) => setDraft({ ...draft, serve_listen: e.target.value })} />
          <small>非本机地址必须设置 API Key。</small>
        </div>
        <div>
          <label>空闲卸载（秒）</label>
          <input type="number" min="0" max="31536000" value={draft.serve_idle_unload_seconds} onChange={(e) => setDraft({ ...draft, serve_idle_unload_seconds: e.target.value })} />
          <small>0 表示常驻不卸载；空闲后自动释放显存，下次请求透明重载。</small>
        </div>
      </div>
      <label className="switch-row modal-switch">
        <span><strong>零权重启动（--start-free）</strong><small>服务先启动，首次请求再加载权重。</small></span>
        <input type="checkbox" checked={draft.serve_start_free} onChange={(e) => setDraft({ ...draft, serve_start_free: e.target.checked })} />
        <span className="switch-track" />
      </label>
      <label className="switch-row modal-switch">
        <span><strong>允许本地路径（--allow-local-paths）</strong><small>允许客户端传本机文件路径；仅建议可信本地客户端开启。</small></span>
        <input type="checkbox" checked={draft.serve_allow_local_paths} onChange={(e) => setDraft({ ...draft, serve_allow_local_paths: e.target.checked })} />
        <span className="switch-track" />
      </label>
      <div className="settings-field">
        <label>API Key（可选）</label>
        <input type="password" placeholder={settings?.serve_api_key_set ? "已设置，留空保持不变" : "留空则不校验"} value={draft.serve_api_key} onChange={(e) => setDraft({ ...draft, serve_api_key: e.target.value })} />
        <small>加密保存；用于 /v1/* 等接口的 Bearer 鉴权。</small>
      </div>
      <div className="serve-status-row">
        <span className={`serve-dot${running ? " on" : ""}`} />
        <span>{running ? `运行中 · ${status?.listen || ""} · PID ${status?.pid || "-"}` : "未运行"}</span>
        <button type="button" className="mini-button" disabled={busy || running} onClick={() => act("start")}>启动</button>
        <button type="button" className="mini-button" disabled={busy || !running} onClick={() => act("stop")}>停止</button>
        <button type="button" className="mini-button" disabled={busy || !running} onClick={() => act("free")}>释放显存</button>
      </div>
      {running && status?.health && (
        <div className="serve-metrics-hint">
          <code>/health</code>: {String(status.health.status || "unknown")} · <code>/metrics</code>: {(status.metrics || "").split("\n").length} 行
        </div>
      )}
      {status?.error && <div className="serve-error">{status.error}</div>}
    </div>
  );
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

function TelaPullSection() {
  const [info, setInfo] = useState(null);
  const [recipe, setRecipe] = useState("");
  const [gpu, setGpu] = useState("auto");
  const [starting, setStarting] = useState(false);

  const load = async () => {
    try {
      const data = await api("/api/tela-pull");
      setInfo(data);
      setRecipe((current) => current || (data.recipes?.[0]?.name || ""));
    } catch (error) {
      setInfo({ ok: false, error: error.message, recipes: [], status: {} });
    }
  };

  useEffect(() => { load(); }, []);

  const status = info?.status || {};
  const running = status.status === "running";

  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(async () => {
      try {
        const data = await api("/api/tela-pull");
        setInfo(data);
      } catch {
        // 轮询失败时保留上一次状态
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [running]);

  const start = async () => {
    if (!recipe || running) return;
    setStarting(true);
    try {
      const data = await postJson("/api/tela-pull", { recipe, gpu });
      setInfo((prev) => (prev ? { ...prev, status: data } : prev));
    } catch (error) {
      toast(error.message, "error", 5000);
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    try {
      const data = await postJson("/api/tela-pull/cancel", {});
      setInfo((prev) => (prev ? { ...prev, status: data } : prev));
    } catch (error) {
      toast(error.message, "error", 4000);
    }
  };

  const recipes = info?.recipes || [];
  const selected = recipes.find((item) => item.name === recipe);
  const arch = info?.arch || "";
  const chosenFormats = (selected?.components || []).map((comp) => {
    const fmt = (gpu === "auto" && arch && comp.auto?.[arch]) || comp.default;
    return `${comp.name}:${fmt}`;
  });
  const percent = Math.max(0, Math.min(100, Number(status.percent) || 0));
  const totalBytes = Number(status.total) || 0;
  const downloadedBytes = Number(status.downloaded) || 0;

  return (
    <div className="settings-field">
      <label>官方配方下载（tela pull）</label>
      {!info ? (
        <small>正在读取配方…</small>
      ) : !info.ok ? (
        <small className="budget-warning">{info.error || "无法读取 recipes.json。"}</small>
      ) : (
        <>
          <div className="input-with-button">
            <Select value={recipe} onChange={(e) => setRecipe(e.target.value)} disabled={running}>
              {recipes.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}{item.description ? ` · ${item.description}` : ""}
                </option>
              ))}
            </Select>
            <Select value={gpu} onChange={(e) => setGpu(e.target.value)} disabled={running}>
              <option value="auto">GPU 自动</option>
              <option value="off">配方默认</option>
              <option value="sm_120">sm_120</option>
              <option value="sm_89">sm_89</option>
              <option value="sm_86">sm_86</option>
              <option value="sm_75">sm_75</option>
            </Select>
            <button type="button" className="button" disabled={running || starting || !recipe} onClick={start}>
              {running ? "下载中…" : "按配方下载"}
            </button>
            {running ? <button type="button" className="mini-button" onClick={cancel}>取消</button> : null}
          </div>
          {selected ? (
            <small>
              将下载：{chosenFormats.join(" · ")}
              {arch ? `（本机架构：${arch}）` : ""}
              {selected.license?.name ? ` · 许可：${selected.license.name}` : ""}
            </small>
          ) : null}
          {status.status && status.status !== "idle" ? (
            <div
              className="download-row"
              data-status={status.status === "done" ? "completed" : status.status === "error" ? "failed" : ""}
            >
              <div className="download-row-head">
                <div>
                  <strong>{running ? "正在下载…" : status.status === "done" ? "下载完成" : "下载失败"}</strong>
                  <span>{status.error || status.message || ""}</span>
                </div>
                <span className="download-status">{percent}%</span>
              </div>
              <div className="download-progress"><span style={{ width: `${percent}%` }} /></div>
              <div className="download-row-foot">
                <span>{formatBytes(downloadedBytes)} / {formatBytes(totalBytes)}</span>
              </div>
            </div>
          ) : null}
        </>
      )}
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
    auto_shutdown: settings?.auto_shutdown || "",
    shutdown_delay_s: String(settings?.shutdown_delay_s || "60"),
    desktop_notify: settings?.desktop_notify !== false,
    notify_sound: settings?.notify_sound !== false,
    serve_listen: settings?.serve_listen || "127.0.0.1:8765",
    serve_start_free: settings?.serve_start_free !== false,
    serve_idle_unload_seconds: String(settings?.serve_idle_unload_seconds ?? "300"),
    serve_allow_local_paths: Boolean(settings?.serve_allow_local_paths),
    serve_api_key: "",
  });
  const [saving, setSaving] = useState(false);
  const [pickingSpill, setPickingSpill] = useState(false);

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
  const GPU_SUPPORT_LABELS = {
    supported: "已支持",
    untested: "未测试",
    unsupported: "不支持",
    cuda_error: "CUDA 异常",
    no_kernel_image: "缺少内核镜像",
  };
  const summary = [
    `引擎：${system.version || "未检测到"}`,
    `显卡：${gpus.map((g) => `${g.name}(${Math.round(g.vram_total_mb / 1024)}GB${g.support ? ` · ${GPU_SUPPORT_LABELS[g.support] || g.support}` : ""})`).join("、") || "无"}`,
    `主模型：${models.checkpoints.length} · LoRA：${models.loras.length}`,
  ].join("\n");

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card settings-modal" onClick={(e) => e.stopPropagation()}>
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
                <option value="3gb">3 GB</option>
                <option value="6gb">6 GB</option>
                <option value="8gb">8 GB</option>
                <option value="12gb">12 GB</option>
                <option value="16gb">16 GB</option>
                <option value="24gb">24 GB</option>
                <option value="32gb">32 GB</option>
                <option value="48gb">48 GB</option>
                <option value="64gb">64 GB</option>
              </Select>
              <small>
                桌面系统建议比物理内存小 2–4 GB；预算越大，Tela 预留越多，解码余量反而越少。
                「自动」会按物理内存换算成保守预算（如 16 GB → 8 GB），避免可用内存偏低时直接报 headroom 不足。
                内存紧张时请同时设置内存换出目录到 NVMe。
              </small>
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
          <div className="settings-field split-field">
            <div>
              <label>任务完成后自动关机</label>
              <Select value={draft.auto_shutdown} onChange={(e) => setDraft({ ...draft, auto_shutdown: e.target.value })}>
                <option value="">关闭</option>
                <option value="success">仅全部成功</option>
                <option value="always">任意结果</option>
              </Select>
              <small>队列清空后执行，默认倒计时 60 秒，可在顶部横幅取消。</small>
            </div>
            <div>
              <label>关机倒计时（秒）</label>
              <input
                type="number"
                min="10"
                max="3600"
                value={draft.shutdown_delay_s}
                disabled={!draft.auto_shutdown}
                onChange={(e) => setDraft({ ...draft, shutdown_delay_s: e.target.value })}
              />
              <small>10–3600 秒；留出取消与保存时间。</small>
            </div>
          </div>
          <div className="modal-switch-group">
            <label className="switch-row modal-switch">
              <span><strong>桌面通知</strong><small>任务完成/失败时发送浏览器通知（需授予通知权限）。</small></span>
              <input type="checkbox" checked={draft.desktop_notify} onChange={(e) => setDraft({ ...draft, desktop_notify: e.target.checked })} />
              <span className="switch-track" />
            </label>
            <label className="switch-row modal-switch">
              <span><strong>提示音</strong><small>任务完成或失败时播放提示音。</small></span>
              <input type="checkbox" checked={draft.notify_sound} onChange={(e) => setDraft({ ...draft, notify_sound: e.target.checked })} />
              <span className="switch-track" />
            </label>
            <label className="switch-row modal-switch">
              <span><strong>离线模式</strong><small>禁止 Tela 从网络下载缺失权重。模型已齐全时建议开启。</small></span>
              <input type="checkbox" checked={draft.offline} onChange={(e) => setDraft({ ...draft, offline: e.target.checked })} />
              <span className="switch-track" />
            </label>
          </div>
          <div className="scan-summary">{summary}</div>
          <ServeSection settings={settings} draft={draft} setDraft={setDraft} />
          <TelaPullSection />
          <div className="modal-actions">
            <button type="button" className="button secondary-button" onClick={onClose}>取消</button>
            <button type="submit" className="button model-path-button" disabled={saving}>{saving ? "正在扫描…" : "保存并重新扫描"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
