// Storyboard shot card

import { memo, useCallback, useId, useMemo, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";

import { Select } from "../ui/Select.jsx";

import { DRAMA_QC_REASONS, composeShotPrompt, dramaShotSeconds, shotRequiresKeyframe } from "./dramaHelpers.js";

import { characterLooks, resolveCharacterLook } from "./dramaLooks.js";

import { ThumbImage } from "../ui/ThumbImage.jsx";

import { effectiveShotStatus } from "./dramaUtils.js";

function ShotCardBase({
  index, total, shot, characters, scenes, onChange, onOptimize, onMove, onDelete, onRender, onClearOutput, busy,
  selectable = false, checked = false, onToggleSelect, locked = false,
  requireKeyframeAll = false, qcGate = true,
}) {
  const { t } = useI18n();
  const shotStatus = effectiveShotStatus(shot);
  // T3.1：头部最多两个徽章——状态 + 聚合「待处理」（待试拍 / 风险 / 审片需修改），明细进 title。
  const pendingItems = [];
  if (qcGate && shotRequiresKeyframe(shot, requireKeyframeAll)
    && (!shot.keyframe_path || shot.review !== "approved")) {
    pendingItems.push(t("待试拍"));
  }
  if ((shot.risk_flags || []).length) {
    pendingItems.push(t("风险：{list}", { list: (shot.risk_flags || []).join("、") }));
  }
  if (shot.review === "needs_fix") {
    pendingItems.push(t("需修改"));
  }
  // 交接信息有值时在折叠区 summary 显示一行摘要。
  const blueprintBrief = [
    shot.entry_state ? t("进入：{value}", { value: shot.entry_state }) : "",
    shot.exit_state ? t("结束：{value}", { value: shot.exit_state }) : "",
    shot.transition ? t("衔接：{value}", { value: shot.transition }) : "",
    shot.wardrobe ? t("本镜换装：{wardrobe}", { wardrobe: shot.wardrobe }) : "",
    (shot.risk_flags || []).length ? t("风险：{list}", { list: (shot.risk_flags || []).join("、") }) : "",
  ].filter(Boolean).join(" · ");
  const closeShotMenu = (event) => {
    event.currentTarget.closest("details")?.removeAttribute("open");
  };
  const selectId = useId();
  const secondsId = useId();
  const chainId = useId();
  const keyframeFirstId = useId();
  const chipIdBase = useId();
  const [expanded, setExpanded] = useState(() => !String(shot.prompt || "").trim());
  const [aiState, setAiState] = useState({ busy: false, draft: "", error: "" });
  // T3.6：秒数输入本地草稿——允许清空/非法不写回；失焦或回车时 clamp 回显当前生效值。
  const [secondsDraft, setSecondsDraft] = useState(null);
  const runAi = async (mode) => {
    if (!onOptimize || aiState.busy) return;
    setAiState({ busy: true, draft: "", error: "" });
    try {
      const result = await onOptimize(shot.id, mode);
      setAiState({ busy: false, draft: String(result || "").trim(), error: "" });
    } catch (error) {
      setAiState({ busy: false, draft: "", error: error?.message || t("AI 优化失败") });
    }
  };
  const boundLook = useCallback(
    (character) => resolveCharacterLook(character, (shot.looks || {})[character.id]),
    [shot.looks],
  );
  const previewRef = useCallback(
    (character) => boundLook(character).ref_url || character.ref_url || "",
    [boundLook],
  );
  // 只有角色存在额外造型时才显示造型下拉，普通单造型角色不增加任何控件。
  const lookCharacters = useMemo(() => (shot.character_ids || [])
    .map((cid) => characters.find((item) => item.id === cid))
    .filter((item) => item && characterLooks(item).length > 1), [characters, shot.character_ids]);
  // 分镜卡上的角色/场景缩略图跟随所绑定的造型（没绑定或造型无图时退回角色默认图）。
  const selectedRefAssets = useMemo(() => [
    ...characters.filter((item) => (shot.character_ids || []).includes(item.id)),
    ...scenes.filter((item) => item.id === shot.scene_id),
  ]
    .map((item) => {
      const isChar = characters.some((c) => c.id === item.id);
      const boundLookId = isChar ? String((shot.looks || {})[item.id] || "") : "";
      return {
        id: item.id,
        name: item.name,
        lookName: boundLookId ? resolveCharacterLook(item, boundLookId).name : "",
        ref_url: isChar ? previewRef(item) : (item.ref_url || ""),
      };
    })
    .filter((item) => item.ref_url), [characters, scenes, shot.character_ids, shot.looks, shot.scene_id, previewRef]);
  const promptLine = String(shot.prompt || "").trim().split(/\r?\n/)[0] || "";
  const preview = useMemo(() => composeShotPrompt({
    style: "",
    characters,
    scenes,
  }, shot), [characters, scenes, shot]);
  // T2.2：成片 + 审片区提到卡体最上方，看片 → 过/改 的路径最短。
  const outputBlock = shot.output_url ? (
    <div className="drama-shot-output">
      <video src={shot.output_url} controls preload="metadata" />
      {shot.output_name ? <small>{shot.output_name}</small> : null}
      <div className="drama-shot-review">
        <button
          type="button"
          className={`mini-button${shot.review === "approved" ? " accent-outline" : ""}`}
          disabled={locked}
          onClick={() => onChange({ review: shot.review === "approved" ? "" : "approved" })}
        >
          {t("通过")}
        </button>
        <button
          type="button"
          className={`mini-button${shot.review === "needs_fix" ? " danger-outline" : ""}`}
          disabled={locked}
          onClick={() => onChange(shot.review === "needs_fix"
            ? { review: "" }
            : { review: "needs_fix", qc_code: shot.qc_code || "other" })}
        >
          {t("需修改")}
        </button>
      </div>
      {shot.review === "needs_fix" ? (
        <div className="drama-shot-qc">
          <Select
            className="drama-shot-qc-select"
            aria-label={t("镜头 {n} 需修改原因", { n: index + 1 })}
            value={shot.qc_code || "other"}
            disabled={locked}
            onChange={(event) => onChange({ qc_code: event.target.value })}
          >
            {DRAMA_QC_REASONS.map((reason) => (
              <option key={reason.id} value={reason.id}>{reason.label}</option>
            ))}
          </Select>
          <input
            aria-label={t("镜头 {n} 备注", { n: index + 1 })}
            value={shot.qc_note || ""}
            disabled={locked}
            placeholder={t("备注（可选）")}
            onChange={(event) => onChange({ qc_note: event.target.value })}
          />
        </div>
      ) : null}
    </div>
  ) : null;

  return (
    <article
      id={`drama-shot-${shot.id}`}
      className={`drama-shot-card${expanded ? " expanded" : ""}${checked ? " selected" : ""}`}
    >
      <header className="drama-shot-head">
        {selectable ? (
          <label className="drama-shot-select" title={t("选择镜头 {n}", { n: index + 1 })} htmlFor={selectId}>
            <input
              type="checkbox"
              checked={checked}
              disabled={locked}
              onChange={() => onToggleSelect?.()}
              aria-label={t("选择镜头 {n}", { n: index + 1 })}
              id={selectId} />
          </label>
        ) : null}
        <button
          type="button"
          className="drama-shot-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="drama-shot-caret" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          {shot.output_url ? (
            shot.job_id ? (
              <ThumbImage
                className="drama-shot-thumb"
                jobId={shot.job_id}
                fallbackUrl={shot.output_url}
                videoFallback
                width={160}
                alt=""
              />
            ) : (
              <video className="drama-shot-thumb" src={shot.output_url} muted playsInline preload="metadata" />
            )
          ) : shot.keyframe_url ? (
            <img className="drama-shot-thumb" src={shot.keyframe_url} alt={t("关键帧预览")} />
          ) : shot.keyframe_status === "generating" ? (
            <span className="drama-shot-thumb drama-keyframe-loading">{t("试拍中…")}</span>
          ) : null}
          <strong>{t("镜头 {n}", { n: index + 1 })}</strong>
          <span className="drama-shot-seconds">{t("{seconds} 秒", { seconds: Number(shot.seconds || 5).toFixed(1) })}</span>
          <span className={`drama-status ${shotStatus.tone}`}>{t(shotStatus.text)}</span>
          {pendingItems.length ? (
            <span className="drama-status busy" title={pendingItems.join("；")}>
              {t("待处理 {n}", { n: pendingItems.length })}
            </span>
          ) : null}
          {!expanded ? (
            <span className="drama-shot-summary" title={shot.prompt || ""}>
              {promptLine || t("未填写提示词")}
            </span>
          ) : null}
        </button>
        {shot.output_url ? (
          <div className="drama-shot-quick-review">
            <button
              type="button"
              className={`mini-button${shot.review === "approved" ? " accent-outline" : ""}`}
              disabled={locked}
              onClick={() => onChange(shot.review === "approved" ? { review: "" } : { review: "approved" })}
            >
              {t("通过")}
            </button>
            <button
              type="button"
              className={`mini-button${shot.review === "needs_fix" ? " danger-outline" : ""}`}
              disabled={locked}
              onClick={() => {
                if (shot.review === "needs_fix") {
                  onChange({ review: "" });
                  return;
                }
                // T2.2：折叠态一键标需修改，展开并聚焦原因下拉。
                onChange({ review: "needs_fix", qc_code: shot.qc_code || "other" });
                setExpanded(true);
                window.requestAnimationFrame(() => {
                  document.getElementById(`drama-shot-${shot.id}`)
                    ?.querySelector(".drama-shot-qc-select")?.focus?.();
                });
              }}
            >
              {t("需修改")}
            </button>
          </div>
        ) : null}
        <div className="drama-shot-head-actions">
          <button type="button" className="icon-button" disabled={locked || index === 0} onClick={() => onMove(-1)} title={t("上移")}>↑</button>
          <button type="button" className="icon-button" disabled={locked || index === total - 1} onClick={() => onMove(1)} title={t("下移")}>↓</button>
          <button type="button" className="icon-button danger-text" onClick={onDelete} disabled={locked} title={t("删除镜头")}>✕</button>
          {shot.output_url ? (
            <details className="drama-shot-menu">
              <summary className="icon-button" aria-label={t("更多镜头操作")} title={t("更多镜头操作")}>⋯</summary>
              <div className="drama-shot-menu-body">
                <a href={shot.output_url} download target="_blank" rel="noreferrer" onClick={closeShotMenu}>
                  {t("下载本镜")}
                </a>
                <button
                  type="button"
                  className="danger-text"
                  disabled={locked || busy}
                  onClick={(event) => {
                    closeShotMenu(event);
                    onClearOutput();
                  }}
                  title={t("只清除本镜在项目里的成片引用（磁盘文件保留），下次生成短剧成片会重新生成这一镜")}
                >
                  {t("移除本镜成片")}
                </button>
              </div>
            </details>
          ) : null}
        </div>
      </header>

      {!expanded && selectedRefAssets.length ? (
        <div className="drama-shot-cast-row">
          {selectedRefAssets.map((item) => (
            <span key={item.id} className="drama-shot-cast-chip">
              <img src={item.ref_url} alt="" />
              {item.name}{item.lookName ? ` · ${item.lookName}` : ""}
            </span>
          ))}
        </div>
      ) : null}

      {expanded ? (
      <div className="drama-shot-body">
      {outputBlock}
      <textarea
        rows="4"
        value={shot.prompt || ""}
        disabled={locked}
        placeholder={t("镜头 {n}：主体动作、景别、机位、光线、环境与同步声音…", { n: index + 1 })}
        onChange={(event) => onChange({ prompt: event.target.value })}
      />

      {onOptimize ? (
        <div className="drama-shot-ai-row">
          <button
            type="button"
            className="mini-button"
            disabled={locked || aiState.busy || !String(shot.prompt || "").trim()}
            onClick={() => runAi("optimize")}
            title={t("结合角色、场景与前后镜优化本镜手写描述")}
          >
            {aiState.busy ? t("AI 处理中…") : t("AI 优化本镜")}
          </button>
          <button
            type="button"
            className="mini-button"
            disabled={locked || aiState.busy || !String(shot.prompt || "").trim()}
            onClick={() => runAi("generate")}
            title={t("把本镜的一句话扩写成标准单镜描述")}
          >
            {t("AI 一句话生成")}
          </button>
          {aiState.error ? <span className="drama-shot-ai-error">{aiState.error}</span> : null}
        </div>
      ) : null}

      {aiState.draft ? (
        <div className="drama-shot-ai-preview">
          <div className="drama-shot-ai-head">{t("AI 建议（仅替换本镜描述，角色/场景/风格仍自动拼装）")}</div>
          <pre>{aiState.draft}</pre>
          <div className="drama-shot-ai-actions">
            <button
              type="button"
              className="mini-button accent-button"
              disabled={locked}
              onClick={() => {
                onChange({ prompt: aiState.draft });
                setAiState({ busy: false, draft: "", error: "" });
              }}
            >
              {t("应用建议")}
            </button>
            <button
              type="button"
              className="mini-button"
              onClick={() => setAiState({ busy: false, draft: "", error: "" })}
            >
              {t("放弃")}
            </button>
          </div>
        </div>
      ) : null}

      <div className="drama-shot-meta">
        <label htmlFor={secondsId}>
          <span>{t("时长")}</span>
          <input
            type="number"
            min="0.2"
            max="120"
            step="0.5"
            value={secondsDraft ?? String(shot.seconds ?? "")}
            disabled={locked}
            onChange={(event) => {
              const raw = event.target.value;
              setSecondsDraft(raw);
              const parsed = Number(raw);
              if (String(raw).trim() !== "" && Number.isFinite(parsed) && parsed >= 0.2 && parsed <= 120) {
                onChange({ seconds: parsed });
              }
            }}
            onBlur={() => {
              if (secondsDraft == null) return;
              setSecondsDraft(null);
              const seconds = dramaShotSeconds(shot);
              if (Number(shot.seconds) !== seconds) onChange({ seconds });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            id={secondsId} />
          <em>{t("秒")}</em>
        </label>
        <label className="drama-check" htmlFor={chainId}>
          <input
            type="checkbox"
            checked={index > 0 && Boolean(shot.chain)}
            disabled={locked || index === 0}
            onChange={(event) => onChange({ chain: event.target.checked })}
            id={chainId} />
          <span>{index === 0 ? t("首镜独立起拍") : t("承接上一镜尾帧")}</span>
        </label>
        {shot.keyframe_url ? (
          <label className="drama-check" htmlFor={keyframeFirstId}>
            <input
              type="checkbox"
              checked={Boolean(shot.keyframe_first)}
              disabled={locked}
              onChange={(event) => onChange({ keyframe_first: event.target.checked })}
              id={keyframeFirstId} />
            <span>{t("用本镜关键帧作首帧")}</span>
          </label>
        ) : null}
        {shot.anchor || shot.wardrobe || Number(shot.rerun_count) > 0 ? (
          <div className="drama-shot-state-chips">
            {shot.anchor ? (
              <span className="drama-status ok" title={t("重新定妆：本镜不承接上一镜，改用定妆图或关键帧重新开始")}>{t("重新定妆")}</span>
            ) : null}
            {shot.wardrobe ? (
              <span className="drama-status" title={t("本镜换装：{wardrobe}", { wardrobe: shot.wardrobe })}>{t("换装")}</span>
            ) : null}
            {Number(shot.rerun_count) > 0 ? (
              <span className="drama-status" title={t("累计重新生成次数")}>{t("重新生成 {n} 次", { n: shot.rerun_count })}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="drama-shot-casting">
        <div>
          <span className="drama-mini-label">{t("出场角色")}</span>
          <div className="drama-chip-grid">
            {characters.length ? characters.map((character) => {
              const checked = (shot.character_ids || []).includes(character.id);
              return (
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`} htmlFor={`${chipIdBase}-${character.id}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={(event) => {
                      const current = shot.character_ids || [];
                      onChange({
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
          {lookCharacters.length ? (
            <div className="drama-shot-looks">
              {lookCharacters.map((character) => {
                const looks = characterLooks(character);
                const current = (shot.looks || {})[character.id] || "";
                return (
                  <label key={character.id} className="drama-shot-look-select">
                    <span className="drama-mini-label">{t("{name} · 造型", { name: character.name })}</span>
                    <Select
                      size="sm"
                      value={current}
                      disabled={locked}
                      aria-label={t("{name}造型", { name: character.name })}
                      onChange={(event) => {
                        const next = { ...(shot.looks || {}) };
                        if (event.target.value) next[character.id] = event.target.value;
                        else delete next[character.id];
                        onChange({ looks: next });
                      }}
                    >
                      {looks.map((look) => (
                        <option key={look.id || "default"} value={look.id}>
                          {look.is_default ? t("默认造型") : look.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                );
              })}
            </div>
          ) : null}
        </div>
        <label>
          <span className="drama-mini-label">{t("所在场景")}</span>
          <Select size="sm" value={shot.scene_id || ""} disabled={locked} onChange={(event) => onChange({ scene_id: event.target.value })}>
            <option value="">{t("不指定场景")}</option>
            {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
          </Select>
        </label>
      </div>

      {selectedRefAssets.length ? (
        <div className="drama-shot-refs">
          {selectedRefAssets.map((item) => (
            <figure key={item.id}>
              <img src={item.ref_url} alt={item.name} />
              <figcaption>{item.name}{item.lookName ? ` · ${item.lookName}` : ""}</figcaption>
            </figure>
          ))}
        </div>
      ) : null}

      <details className="drama-shot-blueprint">
        <summary>
          {t("镜头交接信息：状态 · 衔接 · 换装 · 风险")}
          {blueprintBrief ? <span className="drama-shot-blueprint-brief">{blueprintBrief}</span> : null}
        </summary>
        <div className="drama-shot-blueprint-grid">
          <input
            value={shot.entry_state || ""}
            disabled={locked}
            aria-label={t("镜头 {n} 进入状态", { n: index + 1 })}
            placeholder={t("进入状态：人物位置、姿态、服装与道具")}
            onChange={(event) => onChange({ entry_state: event.target.value })}
          />
          <input
            value={shot.exit_state || ""}
            disabled={locked}
            aria-label={t("镜头 {n} 结束状态", { n: index + 1 })}
            placeholder={t("结束状态：将作为下一镜的进入状态")}
            onChange={(event) => onChange({ exit_state: event.target.value })}
          />
          <input
            value={shot.transition || ""}
            disabled={locked}
            aria-label={t("镜头 {n} 衔接方式", { n: index + 1 })}
            placeholder={t("衔接方式：尾帧延续/动作接续/声音桥接/硬切")}
            onChange={(event) => onChange({ transition: event.target.value })}
          />
          <input
            value={shot.wardrobe || ""}
            disabled={locked}
            aria-label={t("镜头 {n} 本镜换装", { n: index + 1 })}
            placeholder={t("本镜换装（填写后本镜不承接上一镜）")}
            onChange={(event) => onChange({ wardrobe: event.target.value })}
          />
          <input
            value={(shot.risk_flags || []).join("、")}
            disabled={locked}
            aria-label={t("镜头 {n} 风险标注", { n: index + 1 })}
            placeholder={t("风险标注：多人同框、手部特写、大幅运动…")}
            onChange={(event) => onChange({
              risk_flags: event.target.value
                .split(/[、,，/]/)
                .map((item) => item.trim())
                .filter(Boolean)
                .slice(0, 8),
            })}
          />
        </div>
      </details>

      <details className="drama-shot-advanced">
        <summary>{t("本镜提示词预览")}</summary>
        <pre className="drama-shot-prompt-preview">{preview}</pre>
      </details>

      <details className="drama-shot-advanced">
        <summary>{t("本镜高级设置")}</summary>
        <div>
          <input
            type="number"
            placeholder="seed"
            value={shot.seed ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ seed: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="1"
            max="200"
            placeholder="steps"
            value={shot.steps ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ steps: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="0"
            max="20"
            step="0.1"
            placeholder="cfg"
            value={shot.cfg ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ cfg: event.target.value === "" ? null : Number(event.target.value) })}
          />
        </div>
        <textarea
          rows="2"
          value={shot.negative_prompt || ""}
          disabled={locked}
          placeholder={t("本镜负向提示词（可选）")}
          onChange={(event) => onChange({ negative_prompt: event.target.value })}
        />
        <small title={preview}>{t("提交时会自动拼接统一风格、角色外观与场景设定。")}</small>
      </details>
      <div className="drama-shot-actions">
        <button
          type="button"
          className="mini-button accent-outline"
          disabled={locked || busy || !shot.prompt}
          onClick={onRender}
        >
          {busy ? t("生成中…") : t("生成本镜")}
        </button>
        <button
          type="button"
          className="mini-button drama-shot-collapse"
          onClick={() => setExpanded(false)}
        >
          {t("收起本镜 ▴")}
        </button>
      </div>

      </div>
      ) : null}
    </article>
  );
}

/**
 * T3.8：单镜卡 memo——父级每渲染都会生成新的内联回调，比较器忽略回调引用，
 * 只比较影响输出的数据 props；编辑某一镜时其余卡片整体跳过重渲染。
 */
export const ShotCard = memo(ShotCardBase, (prev, next) => (
  prev.shot === next.shot
  && prev.index === next.index
  && prev.total === next.total
  && prev.characters === next.characters
  && prev.scenes === next.scenes
  && prev.busy === next.busy
  && prev.selectable === next.selectable
  && prev.checked === next.checked
  && prev.locked === next.locked
  && prev.requireKeyframeAll === next.requireKeyframeAll
  && prev.qcGate === next.qcGate
));
