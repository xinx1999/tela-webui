// Shot extension card

import { useId } from "react";
import { useI18n } from "../i18n/i18n.jsx";

import { Select } from "../ui/Select.jsx";

import { composeExtensionPrompt } from "./dramaHelpers.js";

import { statusText, statusTone } from "./dramaUtils.js";

export function ExtensionCard({
  extension, characters, scenes, busy, onUpdate, onUpload, onRender, onDelete, onContinue,
}) {
  const { t } = useI18n();
  const sourceInputId = useId();
  const chipIdBase = useId();
  const secondsId = useId();
  const replaceInputId = useId();
  return (
    <article className="drama-extension-card">
      <header>
        <div>
          <strong>{extension.source_name || t("未选择前续视频")}</strong>
          <span className={`drama-status ${statusTone(extension.status)}`}>{t(statusText(extension.status))}</span>
        </div>
        <button type="button" className="icon-button danger-text" onClick={onDelete} title={t("删除续写段")}>✕</button>
      </header>

      <div className="drama-extension-media">
        {extension.output_url ? (
          <video src={extension.output_url} controls preload="metadata" />
        ) : extension.source_url ? (
          <video src={extension.source_url} controls preload="metadata" />
        ) : (
          <label className="drama-extension-drop" htmlFor={sourceInputId}>
            <strong>{t("上传前续视频")}</strong>
            <span>MP4 / MOV / WEBM / MKV</span>
            <input
              type="file"
              accept="video/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={sourceInputId} />
          </label>
        )}
      </div>

      <textarea
        rows="4"
        value={extension.prompt || ""}
        placeholder={t("从上一段结尾继续：人物接下来做什么、镜头如何运动、环境与声音如何变化…")}
        onChange={(event) => onUpdate({ prompt: event.target.value })}
      />

      <details className="drama-shot-advanced">
        <summary>{t("续写提示词预览")}</summary>
        <pre className="drama-shot-prompt-preview">
          {composeExtensionPrompt({ style: "", characters, scenes }, extension)}
        </pre>
      </details>

      <div className="drama-shot-casting">
        <div>
          <span className="drama-mini-label">{t("出场角色")}</span>
          <div className="drama-chip-grid">
            {characters.length ? characters.map((character) => {
              const checked = (extension.character_ids || []).includes(character.id);
              return (
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`} htmlFor={`${chipIdBase}-${character.id}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      const current = extension.character_ids || [];
                      onUpdate({
                        character_ids: event.target.checked
                          ? [...current, character.id]
                          : current.filter((id) => id !== character.id),
                      });
                    }}
                    id={`${chipIdBase}-${character.id}`} />
                  {character.ref_url ? <img src={character.ref_url} alt="" /> : <span>◉</span>}
                  {character.name}
                </label>
              );
            }) : <small>{t("先到「角色」页添加角色。")}</small>}
          </div>
        </div>
        <label>
          <span className="drama-mini-label">{t("所在场景")}</span>
          <Select
            size="sm"
            value={extension.scene_id || ""}
            onChange={(event) => onUpdate({ scene_id: event.target.value })}
          >
            <option value="">{t("不指定场景")}</option>
            {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
          </Select>
        </label>
      </div>

      <div className="drama-extension-meta">
        <label htmlFor={secondsId}>
          <span>{t("新增时长")}</span>
          <input
            type="number"
            min="2"
            max="120"
            step="0.5"
            value={extension.seconds}
            onChange={(event) => onUpdate({ seconds: Number(event.target.value) || 2 })}
            id={secondsId} />
          <em>{t("秒")}</em>
        </label>
        <span>{t("默认锚定前 39 帧，保持人物、空间和声音连续")}</span>
      </div>
      <div className="drama-extension-actions">
        {extension.source_path ? (
          <label className="mini-button" htmlFor={replaceInputId}>
            {t("更换源视频")}
            <input
              type="file"
              accept="video/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={replaceInputId} />
          </label>
        ) : null}
        <button
          type="button"
          className="mini-button accent-outline"
          disabled={busy || !extension.source_path || ["queued", "running", "generating"].includes(extension.status)}
          onClick={onRender}
        >
          {["queued", "running", "generating"].includes(extension.status) ? t("续写中…") : t("生成续写")}
        </button>
        {extension.output_path ? (
          <button type="button" className="mini-button" onClick={onContinue}>{t("以本段继续")}</button>
        ) : null}
      </div>
    </article>
  );
}
