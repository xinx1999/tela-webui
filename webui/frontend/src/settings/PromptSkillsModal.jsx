import React from "react";
import "../styles/prompt-skills-modal.css";
import Modal from "../ui/Modal.jsx";
import { useI18n } from "../i18n/i18n.jsx";
import { PromptSkillsPanel } from "./PromptSkillsPanel.jsx";

export function PromptSkillsModal({ onClose, onChanged }) {
  const { t } = useI18n();
  return (
    <Modal
      open
      onClose={onClose}
      title={t("提示词技能（Skill）")}
      width="xl"
      className="prompt-skills-modal"
    >
      <PromptSkillsPanel onChanged={onChanged} />
    </Modal>
  );
}
