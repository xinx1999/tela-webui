import React from "react";
import { PromptSkillsPanel } from "./PromptSkillsPanel.jsx";

export function PromptSkillsModal({ onClose, onChanged }) {
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <section
        className="modal-card prompt-skills-modal"
        role="dialog"
        aria-modal="true"
        aria-label="提示词技能（Skill）"
      >
        <button
          type="button"
          className="icon-button prompt-skills-modal-close"
          onClick={onClose}
          aria-label="关闭"
        >
          ×
        </button>
        <PromptSkillsPanel onChanged={onChanged} />
      </section>
    </div>
  );
}
