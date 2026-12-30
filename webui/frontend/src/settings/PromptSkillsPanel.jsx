import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, postJson, toast } from "../shared/api.js";
import { checkSkillVersion } from "../shared/skillVersion.js";
import { Select } from "../ui/Select.jsx";
import { useI18n } from "../i18n/i18n.jsx";

const LAYERS = ["base", "constraint", "schema", "task", "repair"];
const LAYER_LABELS = {
  base: "基础",
  constraint: "约束",
  schema: "结构",
  task: "任务",
  repair: "纠偏",
};

function parseList(value) {
  return String(value || "")
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}
function parseJsonObject(value, label, t) {
  const raw = String(value || "").trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(t("{label} 不是有效的 JSON。", { label }));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(t("{label} 必须是 JSON 对象。", { label }));
  }
  return parsed;
}

function toDraft(skill) {
  return {
    id: skill.id,
    name: skill.name,
    version: skill.version || "1.0.0",
    layer: skill.layer,
    priority: Number(skill.priority ?? 50),
    enabled: skill.enabled !== false,
    auto_apply: skill.auto_apply !== false,
    modes: (skill.modes || []).join(", "),
    workflows: (skill.workflows || []).join(", "),
    languages: (skill.languages || []).join(", "),
    when_all: (skill.when_all || []).join(", "),
    when_any: (skill.when_any || []).join(", "),
    constraints: JSON.stringify(skill.constraints || {}, null, 2),
    issue_messages: JSON.stringify(skill.issue_messages || {}, null, 2),
    body: skill.body || "",
  };
}

function newDraft(t) {
  return {
    id: "custom.my-rule",
    name: t("自定义提示词规则"),
    version: "1.0.0",
    layer: "task",
    priority: 85,
    enabled: true,
    auto_apply: true,
    modes: "",
    workflows: "",
    languages: "",
    when_all: "",
    when_any: "",
    constraints: "{}",
    issue_messages: "{}",
    body: t("在这里写要追加到系统提示词中的规则。"),
  };
}

export function PromptSkillsPanel({ onChanged }) {
  const { t } = useI18n();
  const [skills, setSkills] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importSource, setImportSource] = useState("");
  const [importId, setImportId] = useState("");
  const [importAutoApply, setImportAutoApply] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importWarnings, setImportWarnings] = useState([]);

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const load = useCallback(async (keepSelection = true, checkVersion = false) => {
    setLoading(true);
    setError("");
    try {
      const data = await api("/api/prompt/skills");
      if (checkVersion && checkSkillVersion(data.skill_version)) {
        toast(t("检测到提示词技能变更，请刷新页面以同步全部设置。"), "success", 4200);
      }
      const next = data.skills || [];
      setSkills(next);
      const currentSelection = selectedIdRef.current;
      if (keepSelection && currentSelection && currentSelection !== "__new__") {
        const found = next.find((item) => item.id === currentSelection);
        if (found) setDraft(toDraft(found));
      }
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load(false, true);
  }, [load]);

  const grouped = useMemo(
    () => LAYERS.map((layer) => ({
      layer,
      items: skills.filter((skill) => skill.layer === layer),
    })).filter((group) => group.items.length),
    [skills]
  );

  const selectedSkill = useMemo(
    () => skills.find((skill) => skill.id === selectedId) || null,
    [skills, selectedId]
  );

  const update = (key, value) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setError("");
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError("");
    let constraints;
    let issueMessages;
    try {
      constraints = parseJsonObject(draft.constraints, t("技能约束"), t);
      issueMessages = parseJsonObject(draft.issue_messages, t("校验文案"), t);
    } catch (parseError) {
      setError(parseError.message);
      toast(parseError.message, "error", 6000);
      setSaving(false);
      return;
    }
    try {
      const payload = {
        id: draft.id.trim(),
        name: draft.name.trim(),
        version: draft.version.trim(),
        layer: draft.layer,
        priority: Number(draft.priority),
        enabled: Boolean(draft.enabled),
        auto_apply: Boolean(draft.auto_apply),
        modes: parseList(draft.modes),
        workflows: parseList(draft.workflows),
        languages: parseList(draft.languages),
        when_all: parseList(draft.when_all),
        when_any: parseList(draft.when_any),
        constraints,
        issue_messages: issueMessages,
        body: draft.body,
      };
      const data = await postJson("/api/prompt/skills/save", payload);
      setSkills(data.skills || []);
      setSelectedId(payload.id);
      const saved = (data.skills || []).find((item) => item.id === payload.id);
      if (saved) setDraft(toDraft(saved));
      toast(t("提示词技能已保存并生效。"), "success", 3600);
      onChanged?.(data.skills || []);
    } catch (requestError) {
      setError(requestError.message);
      toast(requestError.message, "error", 7000);
    } finally {
      setSaving(false);
    }
  };

  const importSkill = async () => {
    const source = importSource.trim();
    if (!source) {
      setError(t("请填写 GitHub 链接或粘贴 SKILL.md 原文。"));
      return;
    }
    setImporting(true);
    setError("");
    setImportWarnings([]);
    try {
      const data = await postJson("/api/prompt/skills/import", {
        source,
        auto_apply: importAutoApply,
        ...(importId.trim() ? { id: importId.trim() } : {}),
      });
      const next = data.skills || [];
      setSkills(next);
      setSelectedId(data.skill.id);
      const imported = next.find((item) => item.id === data.skill.id);
      if (imported) setDraft(toDraft(imported));
      setImportWarnings(data.warnings || []);
      setImportSource("");
      setImportId("");
      setImportAutoApply(false);
      setImportOpen(false);
      toast(t("已导入技能「{name}」并生效。", { name: data.skill.name }), "success", 4200);
      onChanged?.(next);
    } catch (requestError) {
      setError(requestError.message);
      toast(requestError.message, "error", 7000);
    } finally {
      setImporting(false);
    }
  };

  const toggleEnabled = async (skill) => {
    setSaving(true);
    setError("");
    try {
      const data = await postJson("/api/prompt/skills/save", {
        id: skill.id,
        enabled: !skill.enabled,
      });
      setSkills(data.skills || []);
      if (selectedId === skill.id) {
        const updated = (data.skills || []).find((item) => item.id === skill.id);
        if (updated) setDraft(toDraft(updated));
      }
      toast(
        t(!skill.enabled ? "已启用技能 {id}。" : "已禁用技能 {id}。", { id: skill.id }),
        "success",
        3000
      );
      onChanged?.(data.skills || []);
    } catch (requestError) {
      setError(requestError.message);
      toast(requestError.message, "error", 7000);
    } finally {
      setSaving(false);
    }
  };

  const removeOverride = async () => {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      const data = await postJson("/api/prompt/skills/delete", { id: draft.id });
      setSkills(data.skills || []);
      setSelectedId(null);
      setDraft(null);
      toast(t("已恢复内置技能默认内容。"), "success", 3400);
      onChanged?.(data.skills || []);
    } catch (requestError) {
      setError(requestError.message);
      toast(requestError.message, "error", 7000);
    } finally {
      setSaving(false);
    }
  };

  const reload = async () => {
    setSaving(true);
    try {
      const data = await postJson("/api/prompt/skills/reload", {});
      setSkills(data.skills || []);
      if (selectedId && selectedId !== "__new__") {
        const found = (data.skills || []).find((item) => item.id === selectedId);
        if (found) setDraft(toDraft(found));
      }
      toast(t("已重新读取技能文件。"), "success", 3000);
      onChanged?.(data.skills || []);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="prompt-skills-panel">
      <div className="prompt-skills-head">
        <div>
          <strong>{t("提示词技能（Skill）")}</strong>
          <small>
            {t("系统提示词按技能文件组合；修改后即时生效，无需重启。用户技能保存在")} <code>webui/data/skills/</code>{t("。")}
          </small>
        </div>
        <div className="prompt-skills-head-actions">
          <button type="button" className="mini-button" onClick={reload} disabled={saving || loading}>
            {loading ? t("读取中…") : t("重新读取")}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={() => {
              setImportOpen((value) => !value);
              setError("");
              setImportWarnings([]);
            }}
            disabled={saving || importing}
          >
            {importOpen ? t("收起导入") : t("从 GitHub 导入")}
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={() => {
              setSelectedId("__new__");
              setDraft(newDraft(t));
              setError("");
            }}
            disabled={saving}
          >
            {t("新建技能")}
          </button>
        </div>
      </div>

      {importOpen ? (
        <div className="prompt-skills-import">
          <label>
            <span>{t("GitHub 链接或 SKILL.md 原文")}</span>
            <textarea
              value={importSource}
              onChange={(event) => setImportSource(event.target.value)}
              placeholder={t("https://github.com/owner/repo（自动定位 SKILL.md），或直接粘贴 SKILL.md 全文")}
              rows={5}
              disabled={importing}
            />
          </label>
          <label>
            <span>{t("技能 ID（可选，留空自动从 name 生成）")}</span>
            <input
              type="text"
              value={importId}
              onChange={(event) => setImportId(event.target.value)}
              placeholder="custom.my-skill"
              disabled={importing}
            />
          </label>
          <label className="prompt-skills-enabled">
            <input
              type="checkbox"
              checked={importAutoApply}
              onChange={(event) => setImportAutoApply(event.target.checked)}
              disabled={importing}
            />
            {t("加入自动匹配（默认关闭，需在 AI 提示词助手中勾选才追加使用）")}
          </label>
          <div className="prompt-skills-import-actions">
            <small>{t("自动定位 SKILL.md、补齐本项目 frontmatter，并保存为可编辑的用户技能。")}</small>
            <button type="button" className="mini-button accent-button" onClick={importSkill} disabled={importing}>
              {importing ? t("导入中…") : t("导入技能")}
            </button>
          </div>
        </div>
      ) : null}

      {importWarnings.length ? (
        <div className="prompt-skills-import-warnings">
          {importWarnings.map((warning) => <div key={warning}>{warning}</div>)}
        </div>
      ) : null}

      <div className="prompt-skills-grid">
        <div className="prompt-skills-list">
          {grouped.map((group) => (
            <div key={group.layer} className="prompt-skills-group">
              <div className="prompt-skills-group-label">
                {t(LAYER_LABELS[group.layer])} · {group.layer}
              </div>
              {group.items.map((skill) => (
                <div
                  key={skill.id}
                  className={`prompt-skills-item${selectedId === skill.id ? " active" : ""}`}
                >
                  <label className="prompt-skills-toggle" title={t("总开关：禁用后即使手动勾选也不会生效")}>
                    <input
                      type="checkbox"
                      checked={skill.enabled !== false}
                      onChange={() => toggleEnabled(skill)}
                      disabled={saving || Boolean(skill.deprecated)}
                    />
                  </label>
                  <button
                    type="button"
                    className="prompt-skills-select"
                    onClick={() => {
                      setSelectedId(skill.id);
                      setDraft(toDraft(skill));
                      setError("");
                    }}
                  >
                    <span className="prompt-skills-name">{skill.name}</span>
                    <code>{skill.id}</code>
                    <span className="prompt-skills-badges">
                      {skill.source === "user" ? <em className="user">{t("自定义")}</em> : null}
                      {skill.overrides_builtin ? <em>{t("覆盖内置")}</em> : null}
                      {skill.auto_apply === false ? <em>{t("仅手动")}</em> : null}
                      {skill.deprecated ? <em>{t("已弃用")}</em> : null}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="prompt-skills-editor">
          {!draft ? (
            <div className="prompt-skills-empty">{t("选择左侧技能进行在线编辑，或点击「新建技能」。")}</div>
          ) : (
            <div className="prompt-skills-form">
              <div className="prompt-skills-form-head">
                <strong>{selectedId === "__new__" ? t("新建技能") : draft.name}</strong>
                {selectedSkill ? (
                  <span className="prompt-skills-source">
                    {selectedSkill.source === "user" ? t("用户覆盖") : t("内置只读 · 保存后生成用户覆盖")}
                  </span>
                ) : null}
              </div>

              <div className="prompt-skills-row">
                <div className="settings-field">
                  <label htmlFor="skill-id">{t("技能 ID")}</label>
                  <input
                    id="skill-id"
                    value={draft.id}
                    onChange={(event) => update("id", event.target.value)}
                    disabled={selectedId !== "__new__"}
                    spellCheck="false"
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="skill-name">{t("名称")}</label>
                  <input
                    id="skill-name"
                    value={draft.name}
                    onChange={(event) => update("name", event.target.value)}
                  />
                </div>
              </div>

              <div className="prompt-skills-row">
                <div className="settings-field">
                  <label htmlFor="skill-layer">{t("层级")}</label>
                  <Select
                    id="skill-layer"
                    value={draft.layer}
                    onChange={(event) => update("layer", event.target.value)}
                  >
                    {LAYERS.map((layer) => (
                      <option key={layer} value={layer}>
                        {t("{label} ({id})", { label: t(LAYER_LABELS[layer]), id: layer })}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="settings-field">
                  <label htmlFor="skill-priority">{t("优先级（0-999）")}</label>
                  <input
                    id="skill-priority"
                    type="number"
                    min="0"
                    max="999"
                    value={draft.priority}
                    onChange={(event) => update("priority", event.target.value)}
                  />
                </div>
              </div>

              <div className="prompt-skills-row">
                <div className="settings-field">
                  <label htmlFor="skill-modes">{t("适用模式（逗号分隔）")}</label>
                  <input
                    id="skill-modes"
                    value={draft.modes}
                    onChange={(event) => update("modes", event.target.value)}
                    placeholder="optimize, generate"
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="skill-workflows">{t("适用工作流")}</label>
                  <input
                    id="skill-workflows"
                    value={draft.workflows}
                    onChange={(event) => update("workflows", event.target.value)}
                    placeholder="text, character, frames, image"
                  />
                </div>
              </div>

              <div className="prompt-skills-row">
                <div className="settings-field">
                  <label htmlFor="skill-when-all">{t("必须满足条件")}</label>
                  <input
                    id="skill-when-all"
                    value={draft.when_all}
                    onChange={(event) => update("when_all", event.target.value)}
                    placeholder="is_video_prompt, frames_workflow"
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="skill-when-any">{t("满足任一条件")}</label>
                  <input
                    id="skill-when-any"
                    value={draft.when_any}
                    onChange={(event) => update("when_any", event.target.value)}
                    placeholder="reference_workflow, source_has_reference_sections"
                  />
                </div>
              </div>

              <div className="settings-field">
                <label htmlFor="skill-body">{t("技能正文（支持 {vars} 与 {blocks}", { vars: "{{变量}}", blocks: "{{#if 标志}}...{{/if}}" })}</label>
                <textarea
                  id="skill-body"
                  className="prompt-skills-body"
                  rows={9}
                  value={draft.body}
                  onChange={(event) => update("body", event.target.value)}
                  spellCheck="false"
                />
                <small>
                  {t("可用变量：language_label、dialogue_language、source_segments、explicit_segments、frame_alignment、 workflow_label；可用标志：is_video_prompt、reference_workflow、frames_workflow、edit_workflow、 has_explicit_segments、source_has_sections 及其 not_ 取反。")}
                </small>
              </div>

              <details
                className="prompt-skills-advanced"
                open={Boolean(error && (error.includes("技能约束") || error.includes("校验文案")))}
              >
                <summary>{t("守卫约束与校验文案（JSON）")}</summary>
                <div className="prompt-skills-row">
                  <div className="settings-field">
                    <label htmlFor="skill-constraints">{t("约束（constraints）")}</label>
                    <textarea
                      id="skill-constraints"
                      className="prompt-skills-body"
                      rows={5}
                      value={draft.constraints}
                      onChange={(event) => update("constraints", event.target.value)}
                      spellCheck="false"
                    />
                    <small>
                      {t("支持 max_chars、retention_tokens、required_sections、required_schema、 require_sections、forbid_sections、require_nondiegetic_na、 forbid_reference_tags、require_frame_alignment。")}
                    </small>
                  </div>
                  <div className="settings-field">
                    <label htmlFor="skill-issue-messages">{t("校验文案（issue_messages）")}</label>
                    <textarea
                      id="skill-issue-messages"
                      className="prompt-skills-body"
                      rows={5}
                      value={draft.issue_messages}
                      onChange={(event) => update("issue_messages", event.target.value)}
                      spellCheck="false"
                    />
                    <small>
                      {t("按 key 覆盖 Guard 报错文案，如 empty_prompt、max_chars_exceeded、 output_language_wrong、timeline_duplicate_number；支持 {vars} 等变量。", { vars: "{max_chars}" })}
                    </small>
                  </div>
                </div>
              </details>

              {error ? <div className="prompt-skills-error" role="alert">{error}</div> : null}
              {selectedSkill?.deprecated ? (
                <div className="prompt-skills-error" role="alert">
                  {t("该技能 ID 已弃用，请将需要保留的规则复制到 {replacement} 后删除此文件。", {
                    replacement: selectedSkill.replacement,
                  })}
                </div>
              ) : null}

              <div className="prompt-skills-actions">
                <label className="prompt-skills-enabled">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.enabled)}
                    onChange={(event) => update("enabled", event.target.checked)}
                    disabled={Boolean(selectedSkill?.deprecated)}
                  />
                  {t("启用（总开关）")}
                </label>
                <label className="prompt-skills-enabled">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.auto_apply)}
                    onChange={(event) => update("auto_apply", event.target.checked)}
                    disabled={Boolean(selectedSkill?.deprecated)}
                  />
                  {t("加入自动匹配")}
                </label>
                <span className="prompt-skills-spacer" />
                {selectedSkill?.source === "user" ? (
                  <button
                    type="button"
                    className="mini-button danger-button"
                    onClick={removeOverride}
                    disabled={saving}
                  >
                    {t("删除 / 恢复默认")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="mini-button accent-button"
                  onClick={save}
                  disabled={saving || !draft.body.trim() || Boolean(selectedSkill?.deprecated)}
                >
                  {saving ? t("保存中…") : t("保存技能")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
