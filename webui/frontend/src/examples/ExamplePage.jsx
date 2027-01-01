import React, { useId, useMemo, useState } from "react";
import { toast } from "../shared/api.js";
import Modal from "../ui/Modal.jsx";
import { useI18n } from "../i18n/i18n.jsx";
import {
  EXAMPLES,
  EXAMPLE_CATEGORIES,
  EXAMPLE_SOURCES,
  examplePromptForCopy,
} from "./examples.js";

function writeToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  return copied ? Promise.resolve() : Promise.reject(new Error("复制失败"));
}

function exampleSearchText(example) {
  return [
    example.title,
    example.eyebrow,
    example.summary,
    example.difficulty,
    example.vram,
    example.prompt,
    example.promptZh,
    ...(EXAMPLE_CATEGORIES.filter((item) => example.categories.includes(item.id)).map((item) => item.label)),
    ...(example.tags || []),
    ...(example.recommended || []),
    ...(example.assets || []),
    ...((example.storyboard || []).flatMap((shot) => [shot.prompt, shot.promptZh])),
  ].join(" ").toLowerCase();
}

function estimatedMinutes(example) {
  if (Number(example.estimated_minutes) > 0) return Math.ceil(Number(example.estimated_minutes));
  const shots = Array.isArray(example.storyboard) ? example.storyboard : [];
  const seconds = shots.reduce((sum, shot) => sum + (Number(shot.seconds) || 0), 0);
  if (seconds > 0) return Math.max(1, Math.ceil(seconds * 0.5));
  const match = String(example.duration || "").match(/(\d+(?:\.\d+)?)\s*秒/);
  return match && Number(match[1]) > 0 ? Math.max(1, Math.ceil(Number(match[1]) * 0.5)) : null;
}

function ExampleCard({ example, onOpen, onCopy, onApply }) {
  const { t } = useI18n();
  const hasPrompt = Boolean(examplePromptForCopy(example));
  const eta = estimatedMinutes(example);
  const [coverFailed, setCoverFailed] = useState(false);
  const coverSrc = example.cover || "";
  const showCover = Boolean(coverSrc) && !coverFailed;
  return (
    <article className="example-card">
      <button type="button" className={`example-cover tone-${example.tone}${showCover ? " has-cover" : ""}`} onClick={() => onOpen(example)} aria-label={t("查看示例详情：{title}", { title: example.title })}>
        {showCover ? (
          <img
            className="example-cover-media"
            src={coverSrc}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setCoverFailed(true)}
          />
        ) : null}
        <span className="example-cover-grid" aria-hidden="true" />
        <span className="example-index">EXAMPLE {example.index}</span>
        <span className="example-glyph" aria-hidden="true">{example.icon}</span>
        <span className="example-cover-foot">
          <span>{example.ratio}</span>
          <span>{example.duration}</span>
        </span>
      </button>
      <div className="example-card-body">
        <div className="example-card-kicker">
          <span>{example.eyebrow}</span>
          <em>{example.difficulty}</em>
        </div>
        <h2>{example.title}</h2>
        <p>{example.summary}</p>
        <div className="example-tags">
          {example.tags.map((tag) => <span key={tag}>{tag}</span>)}
        </div>
        <div className="example-card-meta">
          <span>{t("{n} 项准备", { n: example.assets.length })}</span>
          {eta ? <span title={t("按同规格近期平均耗时估算")}>{t("预计 ≈ {n} 分", { n: eta })}</span> : null}
          <span>{example.vram}</span>
        </div>
        <div className="example-card-actions">
          <button type="button" className="mini-button" onClick={() => onOpen(example)}>{t("查看步骤")}</button>
          {hasPrompt && <button type="button" className="mini-button" onClick={() => onCopy(example, "both")}>{t("复制双语")}</button>}
          <button type="button" className="mini-button accent-button" onClick={() => onApply(example)}>{t("套用")}</button>
        </div>
      </div>
    </article>
  );
}

function ExampleDetail({ example, onClose, onCopy, onApply }) {
  const { t } = useI18n();
  const hasPrompt = Boolean(examplePromptForCopy(example));
  const [promptLanguage, setPromptLanguage] = useState("both");
  const promptLanguages = promptLanguage === "both" ? ["zh", "en"] : [promptLanguage];
  const promptCopyLabel = promptLanguage === "both" ? t("复制中英对照") : promptLanguage === "zh" ? t("复制中文") : t("复制英文");
  const eta = estimatedMinutes(example);

  return (
    <Modal
      open
      onClose={onClose}
      title={example.title}
      width="xl"
      className="examples-modal"
    >
        <div className="examples-modal-body">
          <div className="examples-detail-main">
            <section className="example-detail-section">
              <div className="example-detail-heading">
                <div>
                  <span className="eyebrow">PLAYBOOK</span>
                  <h3>{t("操作步骤")}</h3>
                </div>
                <span className="example-step-count">{t("{n} 步", { n: example.steps.length })}</span>
              </div>
              <ol className="example-steps">
                {example.steps.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </section>

            <section className="example-detail-section">
              <div className="example-detail-heading">
                <div>
                  <span className="eyebrow">PROMPT</span>
                  <h3>
                    {hasPrompt
                      ? t("{kind} · 中英双语", { kind: Array.isArray(example.storyboard) ? t("逐镜提示词") : t("示例提示词") })
                      : t("无需提示词")}
                  </h3>
                </div>
                {hasPrompt && (
                  <div className="example-prompt-tools">
                    <div className="example-language-switch" role="group" aria-label={t("提示词语言")}>
                      {[
                        ["both", t("对照")],
                        ["zh", t("中文")],
                        ["en", "English"],
                      ].map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className={promptLanguage === id ? "active" : ""}
                          onClick={() => setPromptLanguage(id)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="mini-button" onClick={() => onCopy(example, promptLanguage)}>
                      {promptCopyLabel}
                    </button>
                  </div>
                )}
              </div>
              {hasPrompt && (
                <p className="example-prompt-note">{t("中文版便于阅读和理解；正式提交时建议优先使用 English 版，台词保留")} <code>&lt;d&gt;[Chinese] …&lt;/d&gt;</code>。</p>
              )}
              {Array.isArray(example.storyboard) ? (
                <div className="example-shot-prompts">
                  {example.storyboard.map((shot, index) => (
                    <article key={`${example.id}-shot-${index}`}>
                      <div className="example-shot-meta">
                        <strong>{t("镜头 {n}", { n: index + 1 })}</strong>
                        <span>{t("{n} 秒 · {mode}", { n: shot.seconds, mode: shot.chain ? t("承接上一镜") : t("独立起镜") })}</span>
                      </div>
                      <div className="example-prompt-variants">
                        {promptLanguages.map((language) => (
                          <div className="example-prompt-variant" key={language}>
                            <span className="example-prompt-lang">{language === "zh" ? t("中文版") : "English"}</span>
                            <pre>{language === "zh" ? (shot.promptZh || shot.prompt) : shot.prompt}</pre>
                          </div>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              ) : example.prompt ? (
                <div className="example-prompt-variants">
                  {promptLanguages.map((language) => (
                    <div className="example-prompt-variant" key={language}>
                      <span className="example-prompt-lang">{language === "zh" ? t("中文版") : "English"}</span>
                      <pre className="example-prompt">
                        {language === "zh" ? (example.promptZh || example.prompt) : example.prompt}
                      </pre>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="example-no-prompt">
                  <strong>{t("这个工作流不需要提示词")}</strong>
                  <span>{t("上传源图片或视频，确认模型与放大倍数即可开始。")}</span>
                </div>
              )}
            </section>
          </div>

          <aside className="examples-detail-aside">
            <section className="example-detail-section compact">
              <span className="eyebrow">ASSETS</span>
              <h3>{t("需要准备")}</h3>
              <ul className="example-assets">
                {example.assets.map((asset) => <li key={asset}>{asset}</li>)}
              </ul>
              <p className="example-asset-note">{t("套用只填参数与提示词，不替代本地上传，也不会写入虚假文件路径。")}</p>
            </section>

            <section className="example-detail-section compact">
              <span className="eyebrow">RECOMMENDED</span>
              <h3>{t("推荐配置")}</h3>
              <div className="example-recommended">
                {example.recommended.map((item) => <span key={item}>{item}</span>)}
                {eta ? <span>{t("预计耗时 ≈ {n} 分", { n: eta })}</span> : null}
              </div>
            </section>

            <section className="example-detail-section compact">
              <span className="eyebrow">AUTO FILL</span>
              <h3>{t("套用会填入")}</h3>
              <dl className="example-params">
                {example.params.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <div className="example-caution">
              <strong>{t("注意事项")}</strong>
              <span>{example.note}</span>
            </div>
          </aside>
        </div>

        <footer className="examples-modal-foot">
          <span>{t("主模型、LoRA 与采样预设沿用你当前的选择")}</span>
          <div>
            {hasPrompt && <button type="button" className="mini-button" onClick={() => onCopy(example, promptLanguage)}>{promptCopyLabel}</button>}
            <button type="button" className="button model-path-button" onClick={() => onApply(example)}>
              {t("套用并打开工作区")}
            </button>
          </div>
        </footer>
    </Modal>
  );
}

export function ExamplePage({ onApply }) {
  const { t } = useI18n();
  const searchId = useId();
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [detailId, setDetailId] = useState(null);

  const counts = useMemo(() => {
    const next = { all: EXAMPLES.length };
    for (const item of EXAMPLE_CATEGORIES) {
      if (item.id === "all") continue;
      next[item.id] = EXAMPLES.filter((example) => example.categories.includes(item.id)).length;
    }
    return next;
  }, []);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return EXAMPLES.filter((example) => (
      (category === "all" || example.categories.includes(category))
      && (!term || exampleSearchText(example).includes(term))
    ));
  }, [category, query]);

  const detail = detailId ? EXAMPLES.find((example) => example.id === detailId) || null : null;
  const workflowCount = useMemo(() => new Set(EXAMPLES.map((example) => example.workflow)).size, []);

  const copyExample = async (example, language = "en") => {
    const text = examplePromptForCopy(example, language);
    if (!text) {
      toast(t("这个示例不需要提示词。"), "warning");
      return;
    }
    try {
      await writeToClipboard(text);
      const label = language === "both" ? t("中英双语提示词") : language === "zh" ? t("中文提示词") : t("英文提示词");
      toast(t("已复制「{title}」的{label}。", { title: example.title, label }), "success");
    } catch {
      toast(t("复制失败，请手动选中文本复制。"), "error");
    }
  };

  const applyExample = (example) => {
    setDetailId(null);
    onApply?.(example);
  };

  return (
    <div className="examples-page">
      <section className="panel examples-panel">
        <header className="examples-head">
          <div className="examples-head-copy">
            <span className="eyebrow">EXAMPLES</span>
            <h1>{t("示例灵感库")}</h1>
            <p>{t("从 Tela 官方 Showcase 和 MiniMax-H3 提示词指南整理的本地可套用案例。按创作目标筛选，详情里提供中文、英文和对照提示词。")}</p>
            <div className="example-source-links">
              <span>{t("参考来源")}</span>
              {EXAMPLE_SOURCES.map((source) => (
                <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.label}</a>
              ))}
            </div>
          </div>
          <div className="examples-head-side">
            <div className="example-stats">
              <div><strong>{EXAMPLES.length}</strong><span>{t("个完整案例")}</span></div>
              <div><strong>{workflowCount}</strong><span>{t("个主工作流")}</span></div>
              <div><strong>8 GB</strong><span>{t("显存友好参数")}</span></div>
            </div>
            <div className="example-tip">
              <strong>{t("只预填安全参数")}</strong>
              <span>{t("不会替换你当前的 checkpoint、LoRA 或采样步数，也不会把示例图当成上传素材。")}</span>
            </div>
          </div>
        </header>

        <div className="examples-toolbar">
          <div className="example-categories">
            <span className="example-filter-caption">{t("按创作目标")}</span>
            {EXAMPLE_CATEGORIES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`library-filter${category === item.id ? " active" : ""}`}
                onClick={() => setCategory(item.id)}
              >
                {item.label}<span>{counts[item.id] || 0}</span>
              </button>
            ))}
          </div>
          <label className="example-search" htmlFor={searchId}>
            <span aria-hidden="true">⌕</span>
            <input
              id={searchId}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("搜索换装、短剧、动作参考、超分…")}
            />
            {query && <button type="button" onClick={() => setQuery("")} aria-label={t("清空搜索")}>✕</button>}
          </label>
        </div>

        <div className="examples-scroll">
          <div className="example-guide-strip">
            <div><span>01</span><strong>{t("先选一个接近你目标成片的案例")}</strong></div>
            <div><span>02</span><strong>{t("复制提示词，或直接套用参数")}</strong></div>
            <div><span>03</span><strong>{t("按右侧清单上传本机素材再生成")}</strong></div>
          </div>

          {filtered.length ? (
            <div className="examples-grid">
              {filtered.map((example) => (
                <ExampleCard
                  key={example.id}
                  example={example}
                  onOpen={(item) => setDetailId(item.id)}
                  onCopy={copyExample}
                  onApply={applyExample}
                />
              ))}
            </div>
          ) : (
            <div className="examples-empty">
              <strong>{t("没有找到匹配的案例")}</strong>
              <span>{t("换个关键词，或切回“全部案例”。")}</span>
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={() => { setCategory("all"); setQuery(""); }}
              >
                {t("清空筛选")}
              </button>
            </div>
          )}

          <footer className="examples-footnote">
            <strong>{t("当前主工作流共 8 个")}</strong>
            <span>{t("配音重制和局部重绘仍作为兼容能力保留，但不出现在新任务主入口，因此没有放进示例卡。图片换脸/换装使用“图片创作”的整图参考重建，不是像素级脸部融合。")}</span>
          </footer>
        </div>
      </section>

      {detail && (
        <ExampleDetail
          example={detail}
          onClose={() => setDetailId(null)}
          onCopy={copyExample}
          onApply={applyExample}
        />
      )}
    </div>
  );
}
