import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";

function splitItems(value) {
  return String(value || "")
    .split(/[\n；;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function BriefComposer({ language = "zh", onUse, onGenerate, busy = false }) {
  const { lang, t } = useI18n();
  const [catalog, setCatalog] = useState(null);
  const [catalogError, setCatalogError] = useState("");
  const [story, setStory] = useState("");
  const [preset, setPreset] = useState("cinematic");
  const [seed, setSeed] = useState(null);
  const [selections, setSelections] = useState({});
  const [mustKeep, setMustKeep] = useState("");
  const [avoid, setAvoid] = useState("");
  const [extra, setExtra] = useState("");
  const [composed, setComposed] = useState("");
  const [composing, setComposing] = useState(false);
  const [error, setError] = useState("");
  const composeRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/prompt/brief-options")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("HTTP " + response.status))))
      .then((data) => {
        if (!cancelled) {
          setCatalog(data);
          setCatalogError("");
        }
      })
      .catch(() => {
        if (!cancelled) setCatalogError(t("无法加载结构化 Brief 选项表。"));
      });
    return () => { cancelled = true; };
  }, [t]);

  useEffect(() => {
    if (!catalog || !story.trim()) {
      setComposed("");
      setError("");
      setComposing(false);
      return undefined;
    }
    const requestId = composeRef.current + 1;
    composeRef.current = requestId;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setComposing(true);
      setError("");
      try {
        const response = await fetch("/api/prompt/brief-compose", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            story: story.trim(),
            preset,
            ...(preset === "random" && seed !== null ? { seed } : {}),
            selections,
            must_keep: splitItems(mustKeep),
            avoid: splitItems(avoid),
            extra: extra.trim(),
            language,
          }),
          signal: controller.signal,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "HTTP " + response.status);
        if (composeRef.current !== requestId) return;
        setComposed(data.brief || "");
      } catch (requestError) {
        if (requestError.name === "AbortError" || composeRef.current !== requestId) return;
        setError(requestError.message);
        setComposed("");
      } finally {
        if (composeRef.current === requestId) setComposing(false);
      }
    }, 280);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [catalog, story, preset, seed, selections, mustKeep, avoid, extra, language]);

  if (catalogError) return <div className="prompt-ai-error">{catalogError}</div>;
  if (!catalog) return <p className="prompt-ai-note">{t("正在加载选项表…")}</p>;

  const groups = catalog.groups || [];
  const presets = catalog.presets || [];
  const maxStory = catalog.max_story_chars || 3000;
  const presetObject = presets.find((item) => item.id === preset);
  const resolved = { ...(presetObject?.selections || {}), ...selections };
  const optionText = (option) => (lang === "en" ? option.label_en : option.label_zh);

  const choosePreset = (id) => {
    setPreset(id);
    setSelections({});
    if (id === "random") setSeed(Date.now());
  };

  const setAxis = (groupId, value) => {
    setSelections((previous) => ({ ...previous, [groupId]: value }));
  };

  return (
    <div className="brief-composer">
      <div className="brief-composer-head">
        <strong>{t("结构化 Brief 构造器")}</strong>
        <small>{t("离线点选参数，生成结构化 brief 后交给 AI，减少自由发挥")}</small>
      </div>

      <div className="brief-composer-presets">
        <span>{t("预设")}</span>
        {presets.map((item) => (
          <button
            key={item.id}
            type="button"
            className={preset === item.id ? "active" : ""}
            onClick={() => choosePreset(item.id)}
            disabled={busy}
          >
            {optionText(item)}
          </button>
        ))}
      </div>

      <label className="prompt-ai-field">
        <span>{t("原文 / 梗概 / 分镜（必填）")}</span>
        <textarea
          rows="3"
          value={story}
          onChange={(event) => setStory(event.target.value.slice(0, maxStory))}
          placeholder={t("例如：雨夜便利店门口，女孩撑伞等车，镜头缓缓推近…")}
          maxLength={maxStory}
          disabled={busy}
        />
      </label>

      <div className="brief-composer-grid">
        {groups.map((group) => (
          <label key={group.id} className="brief-composer-axis">
            <span>{optionText(group)}</span>
            <select
              value={selections[group.id] ?? ""}
              onChange={(event) => setAxis(group.id, event.target.value)}
              disabled={busy}
            >
              <option value="">{t("— 跟随预设 / 由导演代选 —")}</option>
              {(group.options || []).map((option) => (
                <option key={option.value} value={option.value}>
                  {optionText(option)}
                </option>
              ))}
            </select>
            {resolved[group.id] && resolved[group.id] !== "auto" ? (
              <small>{t("已定：")}{(group.options || []).find((item) => item.value === resolved[group.id])?.[lang === "en" ? "label_en" : "label_zh"] || resolved[group.id]}</small>
            ) : null}
          </label>
        ))}
      </div>

      <div className="brief-composer-extras">
        <label className="prompt-ai-field">
          <span>{t("必须保留（可选，分号分隔）")}</span>
          <input value={mustKeep} onChange={(event) => setMustKeep(event.target.value)} placeholder={t("例如：透明伞；红色围巾；原台词逐字保留")} disabled={busy} />
        </label>
        <label className="prompt-ai-field">
          <span>{t("不要做（可选，分号分隔）")}</span>
          <input value={avoid} onChange={(event) => setAvoid(event.target.value)} placeholder={t("例如：不要切镜；不要出现路人")} disabled={busy} />
        </label>
        <label className="prompt-ai-field">
          <span>{t("补充要求（可选）")}</span>
          <input value={extra} onChange={(event) => setExtra(event.target.value)} placeholder={t("例如：单个镜头内完成全部动作")} disabled={busy} />
        </label>
      </div>

      {error ? <div className="prompt-ai-error">{error}</div> : null}

      <div className="brief-composer-preview">
        <div className="prompt-ai-block-head">
          <span>{t("结构化 Brief 预览")}</span>
          <small>{composing ? t("组装中…") : `${composed.length} ${t("字符")}`}</small>
        </div>
        <textarea
          rows="8"
          value={composed}
          readOnly
          spellCheck="false"
          placeholder={t("填写原文后自动生成，可直接填入「一句话描述」或交给 AI 生成提示词。")}
        />
        <div className="brief-composer-actions">
          <button
            type="button"
            className="mini-button"
            disabled={!composed || busy}
            onClick={() => onUse?.(composed)}
          >
            {t("填入一句话描述")}
          </button>
          <button
            type="button"
            className="mini-button accent-button"
            disabled={!composed || busy}
            onClick={() => onGenerate?.(composed)}
          >
            {t("直接用它生成提示词")}
          </button>
        </div>
      </div>
    </div>
  );
}
