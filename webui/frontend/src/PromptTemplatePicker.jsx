import React from "react";

export function PromptTemplatePicker({
  templates,
  onApply,
  title = "提示词模板",
  hint = "",
  compact = false,
}) {
  if (!templates.length) return null;

  return (
    <div className={`prompt-template-picker${compact ? " compact" : ""}`}>
      <div className="prompt-template-head">
        <div>
          <span className="eyebrow">PROMPT TEMPLATES</span>
          <h3>{title}</h3>
        </div>
        <span>{templates.length} 种写法</span>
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
              {template.assetHint && <em>{template.assetHint}</em>}
            </span>
            <small>{template.hint}</small>
            <span className="prompt-template-action">填入模板 <b aria-hidden="true">→</b></span>
          </button>
        ))}
      </div>
      {hint && <p className="prompt-template-note">{hint}</p>}
    </div>
  );
}
