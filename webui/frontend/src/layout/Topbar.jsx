import React, { useEffect, useRef, useState } from "react";
import { HardwareDock } from "./HardwareDock.jsx";
import { useI18n } from "../i18n/i18n.jsx";

export function Topbar({
  system, models, view = "create", onNavigate, jobCount = 0,
  onRefresh, onOpenSettings, onUpgrade, onOpenAIConfig, onOpenPromptSkills, onCleanupUploads, onFreeVram, settings,
  updateAvailable = false, loading = false, renderPayload = null,
}) {
  const { lang, setLang, t } = useI18n();
  const gpu = system.gpu || {};
  const gpus = system.gpus || [];
  const telaOk = Boolean(system.version);
  const gpuOk = Boolean(gpu.ok);
  // gpu.ok 只是 cuda_ok（驱动可用），还要看显卡是否被当前包支持：
  // support = supported/untested/unsupported/cuda_error/no_kernel_image。
  const gpuSupport = String(gpu.support || "");
  const gpuSupported = gpuOk
    && gpu.kernel_image_ok !== false
    && gpuSupport !== "unsupported"
    && gpuSupport !== "cuda_error"
    && gpuSupport !== "no_kernel_image";
  const gpuIssue = !gpuOk
    ? t("显卡不可用")
    : gpuSupport === "no_kernel_image"
      ? t("缺少内核镜像")
      : gpuSupport === "unsupported"
        ? t("显卡不受支持")
        : gpuSupport === "cuda_error"
          ? t("CUDA 异常")
          : t("显卡不可用");
  const cudaVersion = (value) => {
    const num = Number(value) || 0;
    return num > 0 ? `${Math.floor(num / 1000)}.${Math.floor((num % 1000) / 10)}` : "";
  };
  const modelsOk = models.checkpoints.length > 0;
  const aiReady = Boolean(settings?.ai_base_url && settings?.ai_model);
  const [openMenu, setOpenMenu] = useState(null);
  const [freeBusy, setFreeBusy] = useState(false);
  const wrapRef = useRef(null);

  const handleFreeVram = async () => {
    if (freeBusy) return;
    setFreeBusy(true);
    try {
      await onFreeVram?.();
    } finally {
      setFreeBusy(false);
    }
  };

  const gpuLabel = gpus.length > 1
    ? t("{n} 张显卡 · {name}", { n: gpus.length, name: gpu.name || "" }).trim()
    : gpu.name || "NVIDIA GPU";
  const vram = gpu.vram_total_mb ? `${Math.max(1, Math.round(gpu.vram_total_mb / 1024))} GB` : t("显存未知");

  const statusState = loading
    ? "checking"
    : telaOk && gpuSupported
      ? (modelsOk ? "ok" : "warning")
      : "error";
  const statusLabel = loading
    ? t("环境检测中…")
    : !telaOk
      ? t("引擎异常")
      : !gpuSupported
        ? t("显卡异常")
        : (modelsOk ? t("环境就绪") : t("未发现模型"));

  useEffect(() => {
    if (!openMenu) return undefined;
    const onPointerDown = (event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpenMenu(null);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const toggle = (name) => setOpenMenu((current) => (current === name ? null : name));
  const runAction = (action) => {
    setOpenMenu(null);
    action?.();
  };

  return (
    <header className="topbar">
      <div className="brand-group">
        <div className="brand-mark">T</div>
        <div>
          <div className="brand-title">Tela WebUI</div>
          <div className="brand-sub">{t("本地创作台 · 本地渲染引擎")}</div>
        </div>
      </div>
      <nav className="top-nav" aria-label={t("主导航")}>
        <button
          type="button"
          className={`top-nav-item${view === "create" ? " active" : ""}`}
          onClick={() => onNavigate?.("create")}
        >
          {t("创作台")}
        </button>
        <button
          type="button"
          className={`top-nav-item${view === "drama" ? " active" : ""}`}
          onClick={() => onNavigate?.("drama")}
        >
          {t("短剧创作")}
        </button>
        <button
          type="button"
          className={`top-nav-item${view === "canvas" ? " active" : ""}`}
          onClick={() => onNavigate?.("canvas")}
          title={t("无限画布（快捷键 5）")}
        >
          {t("画布")}
        </button>
        <button
          type="button"
          className={`top-nav-item${view === "library" ? " active" : ""}`}
          onClick={() => onNavigate?.("library")}
        >
          {t("作品库")}
          {jobCount > 0 && <span className="nav-count">{jobCount}</span>}
        </button>
        <button
          type="button"
          className={`top-nav-item${view === "examples" ? " active" : ""}`}
          onClick={() => onNavigate?.("examples")}
        >
          {t("示例")}
        </button>
      </nav>
      <div className="topbar-spacer" />
      <div className="topbar-tools" ref={wrapRef}>
        <div className="lang-switch" role="group" aria-label="Language / 语言">
          <button
            type="button"
            className={lang === "zh-CN" ? "active" : ""}
            aria-pressed={lang === "zh-CN"}
            title="简体中文"
            onClick={() => setLang("zh-CN")}
          >
            中
          </button>
          <button
            type="button"
            className={lang === "en" ? "active" : ""}
            aria-pressed={lang === "en"}
            title="English"
            onClick={() => setLang("en")}
          >
            EN
          </button>
        </div>
        <HardwareDock
          payload={renderPayload}
          open={openMenu === "hardware"}
          onToggle={() => toggle("hardware")}
          onOpenSettings={() => runAction(onOpenSettings)}
        />
        <div className="topbar-status-wrap">
        <button
          type="button"
          className={`status-pill${openMenu === "status" ? " open" : ""}`}
          data-state={loading ? "checking" : statusState}
          aria-expanded={openMenu === "status"}
          aria-haspopup="true"
          aria-busy={loading ? "true" : "false"}
          title={loading ? t("正在检测引擎与显卡") : (system.error || t("查看环境状态"))}
          onClick={() => toggle("status")}
        >
          <span className="chip-dot" />
          <span>{statusLabel}</span>
          {telaOk ? <em>v{system.version}</em> : null}
          <span className="caret" aria-hidden="true">▾</span>
        </button>
        {openMenu === "status" ? (
          <div className="topbar-popover status-popover" role="dialog" aria-label={t("环境状态")}>
            <div className="popover-title">{t("运行环境")}</div>
            <dl className="status-list">
              <div>
                <dt>{t("渲染引擎")}</dt>
                <dd data-state={loading ? "checking" : telaOk ? "ok" : "error"}>
                  {loading ? t("检测中…") : telaOk ? `Tela v${system.version}` : (system.error || t("引擎异常"))}
                </dd>
              </div>
              <div>
                <dt>{t("显卡")}</dt>
                <dd data-state={loading ? "checking" : gpuSupported ? "ok" : "error"}>
                  {loading ? t("检测中…") : gpuSupported ? `${gpuLabel} · ${vram}` : gpuIssue}
                </dd>
              </div>
              {!loading && gpuSupported && gpuSupport === "untested" ? (
                <div>
                  <dt>{t("兼容性")}</dt>
                  <dd data-state="warning">{t("未官方测试，可尝试生成")}</dd>
                </div>
              ) : null}
              {!loading && cudaVersion(gpu.driver_version) ? (
                <div>
                  <dt>{t("CUDA 驱动")}</dt>
                  <dd>{cudaVersion(gpu.driver_version)}</dd>
                </div>
              ) : null}
              <div>
                <dt>{t("主模型")}</dt>
                <dd data-state={loading ? "checking" : modelsOk ? "ok" : "warning"}>
                  {loading ? t("检测中…") : modelsOk ? t("{n} 个主模型", { n: models.checkpoints.length }) : t("未发现模型")}
                </dd>
              </div>
              <div>
                <dt>{t("提示词助手")}</dt>
                <dd data-state={aiReady ? "ok" : "idle"}>{aiReady ? t("AI 模型已配置") : t("未配置")}</dd>
              </div>
            </dl>
            <button type="button" className="popover-action" onClick={() => runAction(onRefresh)}>
              {t("重新检测")}
            </button>
          </div>
        ) : null}
        </div>

        <button
          type="button"
          className="topbar-free"
          disabled={freeBusy}
          title={t("释放常驻引擎权重与本地 LLM 占用的显存（服务保持运行）")}
          onClick={handleFreeVram}
        >
          <span aria-hidden="true">◈</span>
          <span>{freeBusy ? t("释放中…") : t("释放显存")}</span>
        </button>

        <div className="topbar-menu-wrap">
          <button
            type="button"
            className={`topbar-gear${openMenu === "settings" ? " open" : ""}`}
            aria-expanded={openMenu === "settings"}
            aria-haspopup="true"
            title={t("设置与模型")}
            onClick={() => toggle("settings")}
          >
            <span aria-hidden="true">⚙</span>
            <span>{t("设置")}</span>
            {(updateAvailable || aiReady) ? <span className="gear-dot" aria-hidden="true" /> : null}
          </button>
          {openMenu === "settings" ? (
            <div className="topbar-popover menu-popover" role="menu" aria-label={t("设置与模型")}>
              <button type="button" role="menuitem" onClick={() => runAction(onOpenSettings)}>
                <strong>{t("模型路径")}</strong>
                <small>{t("设置模型目录与输出目录")}</small>
              </button>
              <button type="button" role="menuitem" onClick={() => runAction(onUpgrade)}>
                <strong>
                  {t("升级引擎")}
                  {updateAvailable ? <span className="menu-badge">{t("有更新")}</span> : null}
                </strong>
                <small>{t("检查并安装新版 Tela 引擎")}</small>
              </button>
              <button type="button" role="menuitem" onClick={() => runAction(onOpenAIConfig)}>
                <strong>
                  {t("AI 模型")}
                  {aiReady ? <span className="menu-badge ok">{t("已配置")}</span> : null}
                </strong>
                <small>{t("配置提示词助手使用的模型")}</small>
              </button>
              <button type="button" role="menuitem" onClick={() => runAction(onOpenPromptSkills)}>
                <strong>{t("提示词技能（Skill）")}</strong>
                <small>{t("在线编辑或添加自定义提示词规则")}</small>
              </button>
              <button type="button" role="menuitem" onClick={() => runAction(onCleanupUploads)}>
                <strong>{t("清理素材缓存")}</strong>
                <small>{t("删除未被任务或项目引用的素材文件")}</small>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
