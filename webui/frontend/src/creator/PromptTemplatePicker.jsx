import React from "react";
import { useI18n } from "../i18n/i18n.jsx";

export function PromptTemplatePicker({
  templates,
  onApply,
  title = "提示词模板",
  hint = "",
  compact = false,
  language = "zh",
  onLanguageChange,
}) {
  const { t } = useI18n();
  if (!templates.length) return null;
  const english = language === "en";
  const countLabel = t("{n} 种写法", { n: templates.length });
  const languageLabel = english ? t("写入 English") : t("写入中文");

  return (
    <div className={`prompt-template-picker${compact ? " compact" : ""}`}>
      <div className="prompt-template-head">
        <div>
          <span className="eyebrow">PROMPT TEMPLATES</span>
          <h3>{t(title)}</h3>
        </div>
        <div className="prompt-template-head-tools">
          <span>{countLabel}</span>
          <span>{languageLabel}</span>
          <div className="prompt-template-language" role="group" aria-label={t("提示词语言")}>
            <button type="button" className={!english ? "active" : ""} onClick={() => onLanguageChange?.("zh")}>{t("中文")}</button>
            <button type="button" className={english ? "active" : ""} onClick={() => onLanguageChange?.("en")}>English</button>
          </div>
        </div>
      </div>
      <div className="prompt-template-grid">
        {templates.map((template) => (
          <button
            type="button"
            key={template.id}
            className="prompt-template-card"
            onClick={() => onApply(template)}
          >
            <span className="prompt-template-card-head">
              <strong>{template.label}</strong>
              {template.assetHint && (
                <em>{template.assetHint}</em>
              )}
            </span>
            <small>{template.hint}</small>
            <span className="prompt-template-action">{t("替换提示词")} <b aria-hidden="true">→</b></span>
          </button>
        ))}
      </div>
      {hint && <p className="prompt-template-note">{t(hint)}</p>}
    </div>
  );
}
