import React, { useEffect, useMemo, useState } from "react";
import { api, formatBytes, postJson, toast } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { useI18n } from "../i18n/i18n.jsx";

const TABS = [
  { key: "plan", label: "要下哪些", hint: "官方配方会拉下来的组件" },
  { key: "local", label: "本地已有", hint: "扫描到的模型文件" },
  { key: "project", label: "项目要用", hint: "创作向导实际依赖的模型" },
];

/**
 * 独立的模型下载 / 清单弹窗。
 *
 * 从设置面板里拆出来，集中回答三个问题：配方要下哪些、本地已有哪些、
 * 项目实际用哪些。40g 档（BF16 / >32GB）由后端过滤，这里只展示可用档位。
 */
export function ModelDownloadModal({ open, onClose, onRefresh, modelsDir = "" }) {
  const { t } = useI18n();
  const [info, setInfo] = useState(null);
  const [tab, setTab] = useState("plan");
  const [recipe, setRecipe] = useState("");
  const [gpu, setGpu] = useState("auto");
  const [quant, setQuant] = useState({});
  const [starting, setStarting] = useState(false);
  const trapRef = useFocusTrap(open, onClose);

  const load = async () => {
    try {
      const data = await api("/api/tela-pull");
      setInfo(data);
      setRecipe((current) => current || (data.recipes?.[0]?.name || ""));
    } catch (error) {
      setInfo({ ok: false, error: error.message, recipes: [], status: {} });
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    load();
    return undefined;
  }, [open]);

  const status = info?.status || {};
  const running = status.status === "running";
  useEffect(() => {
    if (!open || !running) return undefined;
    const timer = setInterval(async () => {
      try {
        const data = await api("/api/tela-pull");
        setInfo((prev) => (prev ? { ...prev, status: data.status } : data));
      } catch {
        // 轮询失败时保留上一次状态，下次再取。
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [open, running]);

  const recipes = info?.recipes || [];
  const selected = recipes.find((item) => item.name === recipe) || recipes[0] || null;
  const arch = info?.arch || "";

  const defaultFormat = (comp) => {
    const auto = comp?.auto?.[arch];
    return quant[comp?.name] || auto || comp?.default || comp?.variants?.[0]?.format || "";
  };

  const plan = useMemo(() => {
    if (!selected) return [];
    return (selected.components || []).map((comp) => {
      const format = defaultFormat(comp);
      const variant = (comp.variants || []).find((item) => item.format === format) || comp.variants?.[0] || null;
      return { comp, format, variant };
    });
  }, [selected, quant, arch]);

  const totalBytes = plan.reduce((sum, item) => sum + Number(item.variant?.bytes || 0), 0);

  const start = async () => {
    if (!recipe || running) return;
    setStarting(true);
    try {
      const chosen = {};
      plan.forEach(({ comp, format }) => {
        if (format && format !== ((comp.auto || {})[arch] || comp.default)) chosen[comp.name] = format;
      });
      const data = await postJson("/api/tela-pull", { recipe, gpu, quant: chosen });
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

  const onSaved = async () => {
    await load();
    onRefresh?.();
  };

  if (!open) return null;

  const percent = Math.max(0, Math.min(100, Number(status.percent) || 0));
  const downloadedBytes = Number(status.downloaded) || 0;
  const statusTotal = Number(status.total) || totalBytes;
  const local = info?.local_models || [];
  const project = info?.project_models || [];
  const installedCount = plan.filter((item) => item.variant?.installed).length;

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !running) onClose?.(); }}>
      <section
        ref={trapRef}
        className="modal-card model-download-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("模型下载与管理")}
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <span className="eyebrow">MODELS</span>
            <h2>{t("模型下载与管理")}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} disabled={running} aria-label={t("关闭")}>×</button>
        </header>

        <div className="model-download-path">
          <span>{t("模型根目录（下载位置）")}</span>
          <code title={modelsDir || info?.models_dir || ""}>{modelsDir || info?.models_dir || t("未配置")}</code>
          <small>{t("配方下载与本地模型共用此目录；如需更改，请在「模型路径」设置中修改模型根目录。")}</small>
        </div>

        <div className="model-download-tabs" role="tablist">
          {TABS.map((item) => (
            <button
              type="button"
              key={item.key}
              role="tab"
              aria-selected={tab === item.key}
              className={`model-download-tab${tab === item.key ? " active" : ""}`}
              onClick={() => setTab(item.key)}
              title={t(item.hint)}
            >
              {t(item.label)}
              {item.key === "local" ? <span className="tab-count">{local.length}</span> : null}
            </button>
          ))}
        </div>

        <div className="model-download-body">
          {!info ? (
            <div className="model-download-empty">{t("正在读取模型信息…")}</div>
          ) : !info.ok ? (
            <div className="model-download-empty error-text">{info.error || t("无法读取模型信息。")}</div>
          ) : tab === "plan" ? (
            <>
              <div className="model-download-controls">
                <div className="model-download-control">
                  <label>{t("官方配方")}</label>
                  <Select value={recipe} onChange={(event) => { setRecipe(event.target.value); setQuant({}); }} disabled={running}>
                    {recipes.map((item) => (
                      <option key={item.name} value={item.name}>{item.name}{item.description ? ` · ${item.description}` : ""}</option>
                    ))}
                  </Select>
                </div>
                <div className="model-download-control narrow">
                  <label>{t("GPU 档位")}</label>
                  <Select value={gpu} onChange={(event) => setGpu(event.target.value)} disabled={running}>
                    <option value="auto">{t("按架构自动")}</option>
                    <option value="off">{t("配方默认")}</option>
                    <option value="sm_120">sm_120</option>
                    <option value="sm_89">sm_89</option>
                    <option value="sm_86">sm_86</option>
                    <option value="sm_75">sm_75</option>
                  </Select>
                </div>
              </div>

              {selected?.license?.name ? (
                <p className="model-download-license">{t("许可")}：{selected.license.name}{selected.license.url ? <a href={selected.license.url} target="_blank" rel="noreferrer">{t("查看条款")}</a> : null}</p>
              ) : null}

              <div className="model-download-components">
                {plan.length === 0 ? (
                  <div className="model-download-empty">{t("该配方没有可下载的组件。")}</div>
                ) : plan.map(({ comp, format, variant }) => (
                  <div className="model-component" key={comp.name}>
                    <div className="model-component-head">
                      <div>
                        <strong>{comp.name}</strong>
                        {variant?.installed ? <span className="model-installed-badge">{t("本地已有")}</span> : null}
                      </div>
                      <span className="model-component-size">{variant ? formatBytes(variant.bytes) : "—"}</span>
                    </div>
                    {comp.purpose ? <p className="model-component-purpose">{comp.purpose}</p> : null}
                    <div className="model-component-formats">
                      <span>{t("档位")}</span>
                      {(comp.variants || []).map((item) => (
                        <button
                          type="button"
                          key={item.format}
                          disabled={running}
                          className={`model-format-chip${format === item.format ? " active" : ""}`}
                          onClick={() => setQuant((prev) => ({ ...prev, [comp.name]: item.format }))}
                          title={`${item.format} · ${formatBytes(item.bytes)}`}
                        >
                          {item.format}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {selected?.components?.some((comp) => comp.hidden_formats?.length) ? (
                <p className="model-download-note">{t("已隐藏 40g 档（BF16 / 32GB 以上），仅保留 INT8 / INT4 / 20g 档位。")}</p>
              ) : null}

              <div className="model-download-summary">
                <span>{t("共 {n} 个组件 · 已安装 {i} 个 · 预计下载 {size}", { n: plan.length, i: installedCount, size: formatBytes(totalBytes) })}</span>
                <button type="button" className="mini-button accent-button" disabled={running || starting || !recipe} onClick={start}>
                  {running ? t("下载中…") : t("按配方下载")}
                </button>
                {running ? <button type="button" className="mini-button" onClick={cancel}>{t("取消")}</button> : null}
              </div>

              {status.status && status.status !== "idle" ? (
                <div className="download-row" data-status={status.status === "done" ? "completed" : status.status === "error" ? "failed" : ""}>
                  <div className="download-row-head">
                    <div>
                      <strong>{running ? t("正在下载…") : status.status === "done" ? t("下载完成") : t("下载失败")}</strong>
                      <span>{status.error || status.message || ""}</span>
                    </div>
                    <span className="download-status">{percent}%</span>
                  </div>
                  <div className="download-progress"><span style={{ width: `${percent}%` }} /></div>
                  <div className="download-row-foot">
                    <span>{formatBytes(downloadedBytes)} / {formatBytes(statusTotal)}</span>
                    {status.status === "done" ? <button type="button" className="mini-button" onClick={onSaved}>{t("重新扫描")}</button> : null}
                  </div>
                </div>
              ) : null}
            </>
          ) : tab === "local" ? (
            local.length === 0 ? (
              <div className="model-download-empty">{t("当前模型目录里没有扫描到 .safetensors 文件。")}</div>
            ) : (
              <div className="model-inventory">
                {local.map((item) => (
                  <div className="model-inventory-row" key={item.relative}>
                    <span className="model-inventory-role">{t(item.role)}</span>
                    <span className="model-inventory-name" title={item.relative}>{item.name}</span>
                    <span className="model-inventory-size">{formatBytes(item.size)}</span>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="model-inventory">
              <p className="model-download-note">{t("以下为 WebUI 创作向导实际依赖的模型；已安装标记按文件名匹配，手动下载后也可在这里核对。")}</p>
              {project.map((item) => (
                <div className="model-project-row" key={item.key}>
                  <div className="model-project-head">
                    <strong>{item.name}</strong>
                    <span className={item.installed ? "model-installed-badge" : "model-missing-badge"}>
                      {item.installed ? t("已安装") : t("未安装")}
                    </span>
                  </div>
                  <p className="model-component-purpose">{item.purpose}</p>
                  <small className="model-project-source">{t("来源")}：{t(item.source)}{item.local_names?.length ? ` · ${t("匹配")}：${item.local_names.join("、")}` : ""}</small>
                </div>
              ))}
            </div>
          )}
        </div>

        <footer className="modal-actions">
          <button type="button" className="button secondary-button" onClick={onClose} disabled={running}>{t("关闭")}</button>
        </footer>
      </section>
    </div>
  );
}
