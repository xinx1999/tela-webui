import React, { useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { Select } from "../ui/Select.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { DRAMA_QC_REASONS } from "./dramaShotUtils.js";

/**
 * T2.1 审片模式：全屏覆层逐镜过片（只收有 output_url 的镜头）。
 * 通过 / 需修改立即写回现有 review/qc_code/qc_note 字段（由宿主自动保存落盘），
 * 重新生成本镜需二次确认；任何操作都不会自动开始新的生成任务。
 */
export function DramaReviewMode({
  shots = [],
  characters = [],
  scenes = [],
  locked = false,
  onClose,
  onUpdateShot,
  onRenderShot,
}) {
  const { t } = useI18n();
  const reviewable = useMemo(() => (Array.isArray(shots) ? shots : []).filter((shot) => Boolean(shot.output_url)), [shots]);
  const total = reviewable.length;
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const [confirmRerun, setConfirmRerun] = useState(false);
  const trapRef = useFocusTrap(true, onClose);
  const current = reviewable[Math.min(index, Math.max(0, total - 1))] || null;
  const characterNames = new Map((Array.isArray(characters) ? characters : []).map((item) => [item.id, item.name]));
  const sceneNames = new Map((Array.isArray(scenes) ? scenes : []).map((item) => [item.id, item.name]));

  const goPrev = () => {
    setConfirmRerun(false);
    setIndex((value) => Math.max(0, value - 1));
  };
  const goNext = () => {
    setConfirmRerun(false);
    if (index + 1 >= total) {
      setFinished(true);
      return;
    }
    setIndex(index + 1);
  };
  const approve = () => {
    if (!current || locked) return;
    onUpdateShot?.(current.id, { review: "approved" });
    goNext();
  };
  const markNeedsFix = () => {
    if (!current || locked) return;
    onUpdateShot?.(current.id, {
      review: "needs_fix",
      qc_code: current.qc_code || "other",
      qc_note: current.qc_note || "",
    });
    goNext();
  };
  const rerun = () => {
    setConfirmRerun(false);
    if (!current || locked) return;
    onRenderShot?.(current.id);
  };

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return;
      const target = event.target;
      if (target && target.closest?.("input, textarea, select, [contenteditable='true']")) return;
      const key = String(event.key || "").toLowerCase();
      if (key === "escape") {
        event.preventDefault();
        onClose?.();
        return;
      }
      if (finished) return;
      if (key === "a") { event.preventDefault(); approve(); return; }
      if (key === "d") { event.preventDefault(); markNeedsFix(); return; }
      if (key === "j" || key === "arrowleft") { event.preventDefault(); goPrev(); return; }
      if (key === "k" || key === "arrowright") { event.preventDefault(); goNext(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const stats = useMemo(() => ({
    approved: reviewable.filter((shot) => shot.review === "approved").length,
    needsFix: reviewable.filter((shot) => shot.review === "needs_fix").length,
    pending: reviewable.filter((shot) => Boolean(shot.output_url) && !shot.review).length,
  }), [reviewable]);

  const backToNeedsFix = () => {
    setFinished(false);
    setConfirmRerun(false);
    const first = reviewable.findIndex((shot) => shot.review === "needs_fix");
    setIndex(first >= 0 ? first : 0);
  };

  return (
    <div
      className="modal-backdrop drama-review-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <section
        ref={trapRef}
        className="modal-card drama-review-mode"
        role="dialog"
        aria-modal="true"
        aria-label={t("审片模式")}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {finished || !current ? (
          <div className="drama-review-summary">
            <header>
              <span className="eyebrow">REVIEW</span>
              <h2>{t("本轮审片完成")}</h2>
            </header>
            <p>{t("通过 {approved} · 需修改 {needsFix} · 未审 {pending}", stats)}</p>
            <div className="drama-review-summary-actions">
              {stats.needsFix > 0 ? (
                <button type="button" className="mini-button danger-outline" onClick={backToNeedsFix}>
                  {t("回看需修改镜头")}
                </button>
              ) : null}
              <button type="button" className="button model-path-button" onClick={() => onClose?.()}>
                {t("退出审片")}
              </button>
            </div>
          </div>
        ) : (
          <>
            <header className="drama-review-head">
              <div>
                <span className="eyebrow">REVIEW</span>
                <h2>{t("镜头 {index}/{total}", { index: index + 1, total })}</h2>
              </div>
              <button type="button" className="icon-button" data-autofocus="true" onClick={() => onClose?.()} aria-label={t("退出审片")}>
                ×
              </button>
            </header>
            <div className="drama-review-body">
              <div className="drama-review-player">
                <video
                  key={current.id}
                  src={current.output_url}
                  controls
                  autoPlay
                  muted
                  playsInline
                  preload="metadata"
                />
              </div>
              <aside className="drama-review-info">
                <div className="drama-review-meta">
                  <span>{t("{seconds} 秒", { seconds: Number(current.seconds || 5).toFixed(1) })}</span>
                  {(current.character_ids || []).map((id) => (
                    characterNames.get(id) ? <span key={id}>{characterNames.get(id)}</span> : null
                  ))}
                  {sceneNames.get(current.scene_id) ? <span>{sceneNames.get(current.scene_id)}</span> : null}
                  {current.review === "approved" ? <span className="drama-status ok">{t("已通过")}</span> : null}
                  {current.review === "needs_fix" ? <span className="drama-status error">{t("需修改")}</span> : null}
                </div>
                <p className="drama-review-prompt" title={current.prompt}>{current.prompt}</p>
                <div className="drama-review-qc">
                  <Select
                    className="drama-shot-qc-select"
                    aria-label={t("需修改原因")}
                    value={current.qc_code || "other"}
                    onChange={(event) => onUpdateShot?.(current.id, { qc_code: event.target.value })}
                  >
                    {DRAMA_QC_REASONS.map((reason) => (
                      <option key={reason.id} value={reason.id}>{reason.label}</option>
                    ))}
                  </Select>
                  <input
                    aria-label={t("审片备注")}
                    value={current.qc_note || ""}
                    placeholder={t("备注（可选）")}
                    onChange={(event) => onUpdateShot?.(current.id, { qc_note: event.target.value })}
                  />
                </div>
                <div className="drama-review-actions">
                  <span className="drama-review-help">{t("快捷键：A 通过 · D 需修改 · J/← 上一镜 · K/→ 下一镜 · Esc 退出")}</span>
                  <button type="button" className="mini-button accent-outline" onClick={approve} disabled={locked}>
                    {t("通过 (A)")}
                  </button>
                  <button type="button" className="mini-button danger-outline" onClick={markNeedsFix} disabled={locked}>
                    {t("需修改 (D)")}
                  </button>
                  {confirmRerun ? (
                    <span className="drama-review-confirm">
                      <span>{t("重新生成本镜？")}</span>
                      <button type="button" className="mini-button danger-outline" onClick={rerun} disabled={locked}>
                        {t("确认重新生成")}
                      </button>
                      <button type="button" className="mini-button" onClick={() => setConfirmRerun(false)}>{t("取消")}</button>
                    </span>
                  ) : (
                    <button type="button" className="mini-button" onClick={() => setConfirmRerun(true)} disabled={locked}>
                      {t("重新生成本镜")}
                    </button>
                  )}
                  <span className="drama-review-nav">
                    <button type="button" className="mini-button" onClick={goPrev} disabled={index <= 0}>
                      {t("上一镜 (J)")}
                    </button>
                    <button type="button" className="mini-button" onClick={goNext} disabled={index >= total - 1}>
                      {t("下一镜 (K)")}
                    </button>
                  </span>
                </div>
              </aside>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
