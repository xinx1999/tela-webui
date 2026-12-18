import React from "react";

export function Topbar({ system, models, onRefresh, onOpenSettings }) {
  const gpu = system.gpu || {};
  const gpus = system.gpus || [];
  const telaOk = Boolean(system.version);
  const gpuOk = Boolean(gpu.ok);
  const modelsOk = models.checkpoints.length > 0;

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
      <div className="status-chips">
        <span className="chip" data-state={telaOk && gpuOk ? "ok" : "error"}>
          <span className="chip-dot" />{telaOk && gpuOk ? `引擎就绪 · v${system.version}` : "引擎异常"}
        </span>
        <span className="chip" data-state={gpuOk ? "ok" : "error"}>
          <span className="chip-dot" />{gpuOk ? `${gpuLabel} · ${vram}` : "显卡不可用"}
        </span>
        <span className="chip" data-state={modelsOk ? "ok" : "warning"}>
          <span className="chip-dot" />{modelsOk ? `${models.checkpoints.length} 个主模型` : "未发现模型"}
        </span>
      </div>
      <div className="topbar-spacer" />
      <div className="topbar-actions">
        <button className="mini-button" onClick={onRefresh}>刷新检测</button>
        <button className="mini-button accent-outline" onClick={onOpenSettings}>模型路径</button>
      </div>
    </header>
  );
}
