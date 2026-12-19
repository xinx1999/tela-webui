import React from "react";

export function Topbar({
  system, models, view = "create", onNavigate, jobCount = 0,
  onRefresh, onOpenSettings, onUpgrade, onOpenAIConfig, settings,
  updateAvailable = false, loading = false,
}) {
  const gpu = system.gpu || {};
  const gpus = system.gpus || [];
  const telaOk = Boolean(system.version);
  const gpuOk = Boolean(gpu.ok);
  const modelsOk = models.checkpoints.length > 0;
  const aiReady = Boolean(settings?.ai_base_url && settings?.ai_model);

  const gpuLabel = gpus.length > 1
    ? `${gpus.length} 张显卡 · ${gpu.name || ""}`.trim()
    : gpu.name || "NVIDIA GPU";
  const vram = gpu.vram_total_mb ? `${Math.max(1, Math.round(gpu.vram_total_mb / 1024))} GB` : "显存未知";

  return (
    <header className="topbar">
      <div className="brand-group">
        <div className="brand-mark">T</div>
        <div>
          <div className="brand-title">Tela WebUI</div>
          <div className="brand-sub">本地创作台 · 本地渲染引擎</div>
        </div>
      </div>
      <nav className="top-nav" aria-label="主导航">
        <button
          type="button"
          className={`top-nav-item${view === "create" ? " active" : ""}`}
          onClick={() => onNavigate?.("create")}
        >
          创作台
        </button>
        <button
          type="button"
          className={`top-nav-item${view === "drama" ? " active" : ""}`}
          onClick={() => onNavigate?.("drama")}
        >
          短剧创作
        </button>
        <button
          type="button"
          className={`top-nav-item${view === "library" ? " active" : ""}`}
          onClick={() => onNavigate?.("library")}
        >
          作品库
          {jobCount > 0 && <span className="nav-count">{jobCount}</span>}
        </button>
        <button
          type="button"
          className={`top-nav-item${view === "examples" ? " active" : ""}`}
          onClick={() => onNavigate?.("examples")}
        >
          示例
        </button>
      </nav>
      <div className="topbar-spacer" />
      <div className="status-chips" aria-busy={loading ? "true" : "false"}>
        <span
          className="chip"
          data-state={loading ? "checking" : telaOk && gpuOk ? "ok" : "error"}
          title={loading ? "正在检测引擎与显卡" : system.error || ""}
        >
          <span className="chip-dot" />
          {loading ? "引擎检测中…" : telaOk && gpuOk ? `引擎就绪 · v${system.version}` : "引擎异常"}
        </span>
        <span className="chip" data-state={loading ? "checking" : gpuOk ? "ok" : "error"}>
          <span className="chip-dot" />
          {loading ? "显卡检测中…" : gpuOk ? `${gpuLabel} · ${vram}` : "显卡不可用"}
        </span>
        <span className="chip" data-state={loading ? "checking" : modelsOk ? "ok" : "warning"}>
          <span className="chip-dot" />
          {loading ? "模型检测中…" : modelsOk ? `${models.checkpoints.length} 个主模型` : "未发现模型"}
        </span>
      </div>
      <div className="topbar-actions">
        <button className="mini-button" onClick={onRefresh}>刷新检测</button>
        <button className="mini-button accent-outline" onClick={onOpenSettings}>模型路径</button>
        <button className="mini-button upgrade-button" onClick={onUpgrade}>
          升级引擎{updateAvailable && <span className="upgrade-dot" />}
        </button>
        <button className="mini-button ai-config-button" onClick={onOpenAIConfig} title="配置提示词助手使用的 AI 模型">
          AI 模型{aiReady && <span className="ai-ready-dot" />}
        </button>
      </div>
    </header>
  );
}
