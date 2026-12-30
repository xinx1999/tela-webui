import React, { useEffect, useRef, useState } from "react";
import { HardwareDock } from "./HardwareDock.jsx";
import { useI18n } from "../i18n/i18n.jsx";
import { useActiveJobProgress } from "../shared/jobStore.js";
import { formatBytes } from "../shared/api.js";

function formatEta(seconds, t) {
  if (seconds === null || seconds === undefined) return "";
  if (seconds < 60) return t("约 {n} 秒", { n: Math.max(1, Math.round(seconds)) });
  return t("约 {n} 分", { n: Math.max(1, Math.round(seconds / 60)) });
}

export function Topbar({
  system, models, view = "create", onNavigate, jobCount = 0,
  onRefresh, onOpenSettings, onUpgrade, onOpenAIConfig, onOpenPromptSkills, onCleanupUploads,
  onFreeVram, onOpenModels, settings,
  updateAvailable = false, loading = false, renderPayload = null, activeJobProgress,
}) {
  const { lang, setLang, t } = useI18n();
  const storeProgress = useActiveJobProgress();
  const activeJob = activeJobProgress !== undefined ? activeJobProgress : storeProgress;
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
  const [uploadStats, setUploadStats] = useState(null);
  const [menuCursor, setMenuCursor] = useState(0);
  const wrapRef = useRef(null);
  const menuRef = useRef(null);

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

  useEffect(() => {
    if (openMenu !== "settings" || typeof fetch !== "function") return undefined;
    let alive = true;
    fetch("/api/uploads/stats", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (alive && data) setUploadStats(data); })
      .catch(() => {});
    return () => { alive = false; };
  }, [openMenu]);

  useEffect(() => {
    if (openMenu === "settings") {
      setMenuCursor(0);
      window.setTimeout(() => {
        menuRef.current?.querySelector('[role="menuitem"]')?.focus?.();
      }, 0);
    }
  }, [openMenu]);

  const toggle = (name) => setOpenMenu((current) => (current === name ? null : name));
  const runAction = (action) => {
    setOpenMenu(null);
    action?.();
  };

  const menuGroups = [
    {
      title: t("环境与引擎"),
      items: [
        {
          key: "settings",
          label: t("设置"),
          hint: t("路径 · 显存 · 通知 · 常驻服务"),
          action: onOpenSettings,
        },
        {
          key: "upgrade",
          label: t("升级引擎"),
          hint: t("检查并安装新版 Tela 引擎"),
          badge: updateAvailable ? t("有更新") : null,
          action: onUpgrade,
        },
        {
          key: "free",
          label: t("释放显存"),
          hint: t("释放常驻引擎与本地 LLM 占用的显存"),
          action: handleFreeVram,
        },
      ],
    },
    {
      title: t("模型"),
      items: [
        {
          key: "models",
          label: t("模型管理"),
          hint: t("下载缺失模型与查看模型路径"),
          action: onOpenModels || onOpenSettings,
        },
      ],
    },
    {
      title: t("AI 与提示词"),
      items: [
        {
          key: "ai",
          label: t("AI 模型"),
          hint: t("配置提示词助手使用的模型"),
          badge: aiReady ? t("已配置") : null,
          badgeOk: aiReady,
          action: onOpenAIConfig,
        },
        {
          key: "skills",
          label: t("提示词技能（Skill）"),
          hint: t("在线编辑或添加自定义提示词规则"),
          action: onOpenPromptSkills,
        },
      ],
    },
    {
      title: t("存储"),
      items: [
        {
          key: "cleanup",
          label: t("清理素材缓存"),
          hint: uploadStats && uploadStats.unused_count > 0
            ? t("{n} 个未引用文件 · {size}", {
              n: uploadStats.unused_count,
              size: formatBytes(uploadStats.unused_bytes),
            })
            : t("删除未被任务或项目引用的素材文件"),
          danger: true,
          action: onCleanupUploads,
        },
      ],
    },
  ];
  const menuItems = menuGroups.flatMap((group) => group.items);

  const onMenuKeyDown = (event) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    let next;
    if (event.key === "ArrowDown") next = (menuCursor + 1) % menuItems.length;
    else if (event.key === "ArrowUp") next = (menuCursor - 1 + menuItems.length) % menuItems.length;
    else if (event.key === "Home") next = 0;
    else next = menuItems.length - 1;
    setMenuCursor(next);
    menuRef.current?.querySelectorAll('[role="menuitem"]')[next]?.focus?.();
  };

  const activeJobTitle = String(activeJob?.title || activeJob?.id || "").trim();
  const activeJobEta = activeJob ? formatEta(activeJob.etaSeconds, t) : "";
  const activeJobMeta = activeJob
    ? `${activeJob.percent}%${activeJobEta ? ` · ${activeJobEta}` : ""}`
    : "";
  const capsuleText = activeJob
    ? t("任务 {title} {p}% · {eta}", {
      title: activeJobTitle,
      p: activeJob.percent,
      eta: activeJobEta,
    }).replace(/\s*·\s*$/, "")
    : "";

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
        {activeJob ? (
          <button
            type="button"
            className="topbar-job-progress"
            onClick={() => onNavigate?.("create", activeJob.id)}
            title={`${activeJobTitle}\n${t("点击查看当前任务进度")}`}
            aria-label={capsuleText}
          >
            <span className="topbar-job-dot" aria-hidden="true" />
            <span className="topbar-job-tag">{t("任务")}</span>
            <span className="topbar-job-text">{activeJobTitle}</span>
            <span className="topbar-job-meta">{activeJobMeta}</span>
          </button>
        ) : null}
        <div className="lang-switch" role="group" aria-label={t("Language / 语言")}>
          <button
            type="button"
            className={lang === "zh-CN" ? "active" : ""}
            aria-pressed={lang === "zh-CN"}
            title={t("简体中文")}
            onClick={() => setLang("zh-CN")}
          >
            {"\u4e2d"}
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
            <div
              ref={menuRef}
              className="topbar-popover menu-popover"
              role="menu"
              aria-label={t("设置与模型")}
              onKeyDown={onMenuKeyDown}
            >
              {menuGroups.map((group) => (
                <div className="menu-group" key={group.title}>
                  <div className="menu-group-title" role="presentation">{group.title}</div>
                  {group.items.map((item) => {
                    const index = menuItems.findIndex((candidate) => candidate.key === item.key);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="menuitem"
                        tabIndex={index === menuCursor ? 0 : -1}
                        className={`menu-item${item.danger ? " menu-danger" : ""}`}
                        onMouseEnter={() => setMenuCursor(index)}
                        onClick={() => runAction(item.action)}
                      >
                        <strong style={item.danger ? { color: "var(--error)" } : undefined}>
                          {item.label}
                          {item.badge ? <span className={`menu-badge${item.badgeOk ? " ok" : ""}`}>{item.badge}</span> : null}
                        </strong>
                        <small>{item.hint}</small>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
