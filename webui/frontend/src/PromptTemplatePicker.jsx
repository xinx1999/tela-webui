import React from "react";

export function PromptTemplatePicker({
  templates,
  onApply,
  title = "提示词模板",
  titleEn = "Prompt templates",
  hint = "",
  hintEn = "",
  compact = false,
  language = "zh",
  onLanguageChange,
}) {
  if (!templates.length) return null;
  const english = language === "en";
  const heading = english ? titleEn : title;
  const note = english ? hintEn : hint;
  const countLabel = english ? `${templates.length} styles` : `${templates.length} 种写法`;
  const actionLabel = english ? "Use template" : "填入模板";

  return (
    <div className={`prompt-template-picker${compact ? " compact" : ""}`}>
      <div className="prompt-template-head">
        <div>
          <span className="eyebrow">PROMPT TEMPLATES</span>
          <h3>{heading}</h3>
        </div>
        <div className="prompt-template-head-tools">
          <span>{countLabel}</span>
          <div className="prompt-template-language" role="group" aria-label="模板语言">
            <button type="button" className={!english ? "active" : ""} onClick={() => onLanguageChange?.("zh")}>中文</button>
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
              <strong>{english ? (template.labelEn || template.label) : template.label}</strong>
              {(english ? (template.assetHintEn || template.assetHint) : template.assetHint) && (
                <em>{english ? (template.assetHintEn || template.assetHint) : template.assetHint}</em>
              )}
            </span>
            <small>{english ? (template.hintEn || template.hint) : template.hint}</small>
            <span className="prompt-template-action">{actionLabel} <b aria-hidden="true">→</b></span>
          </button>
        ))}
      </div>
      {note && <p className="prompt-template-note">{note}</p>}
    </div>
  );
}
