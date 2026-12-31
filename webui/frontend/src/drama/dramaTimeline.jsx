// Episode shot timeline

import { useCallback, useId, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";

import { dramaShotSeconds, planDramaRender } from "./dramaHelpers.js";

import { effectiveShotStatus } from "./dramaUtils.js";

export function DramaTimeline({ project, characters = [], scenes = [], jobMap = {}, renderQueue = [], rerunImpact = null, onOpenJob = null, onUpdateShot = null, onReorderShot = null, locked = false, onJumpToShot = null }) {
  const { t } = useI18n();
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const totalSeconds = shots.reduce((sum, shot) => sum + dramaShotSeconds(shot), 0);
  // T3.4：拖拽调序与拖时长——仅在未锁定且提供回调时启用。
  const [orderDrag, setOrderDrag] = useState(null);
  const [durationPreview, setDurationPreview] = useState(null);
  // T3.6 同口径：时间线的秒数输入也用本地草稿，允许清空/非法不写回。
  const [secondsDrafts, setSecondsDrafts] = useState({});
  const orderDragRef = useRef(null);
  const durationDragRef = useRef(null);
  const listRef = useRef(null);

  const beginOrderDrag = useCallback((event, index) => {
    if (locked || !onReorderShot || event.button !== 0) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* pointerId 未激活或环境不支持时忽略，拖拽逻辑不依赖捕获 */
    }
    orderDragRef.current = {
      from: index, to: index, pointerId: event.pointerId,
      startY: event.clientY, started: false,
    };
  }, [locked, onReorderShot]);

  const moveOrderDrag = useCallback((event) => {
    const state = orderDragRef.current;
    if (!state || event.pointerId !== state.pointerId) return;
    if (!state.started) {
      if (Math.abs(event.clientY - state.startY) < 6) return;
      state.started = true;
      setOrderDrag({ from: state.from, to: state.from });
    }
    const rows = Array.from(listRef.current?.querySelectorAll(".drama-timeline-row") || []);
    let target = -1;
    rows.forEach((row, rowIndex) => {
      const rect = row.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY <= rect.bottom) target = rowIndex;
    });
    if (target >= 0 && target !== state.to) {
      state.to = target;
      setOrderDrag({ from: state.from, to: target });
    }
  }, []);

  const endOrderDrag = useCallback((event) => {
    const state = orderDragRef.current;
    if (!state || event.pointerId !== state.pointerId) return;
    orderDragRef.current = null;
    const { from, to, started } = state;
    setOrderDrag(null);
    if (started && to !== from) onReorderShot?.(from, to);
  }, [onReorderShot]);

  const handleOrderKey = useCallback((event, index) => {
    if (locked || !onReorderShot || !event.altKey) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const to = event.key === "ArrowUp" ? index - 1 : index + 1;
    if (to >= 0 && to < shots.length) onReorderShot(index, to);
  }, [locked, onReorderShot, shots.length]);

  const beginDurationDrag = useCallback((event, shot) => {
    if (locked || !onUpdateShot || event.button !== 0) return;
    event.preventDefault();
    const cell = event.currentTarget.closest(".drama-timeline-bar-cell");
    const width = cell?.getBoundingClientRect().width || 0;
    if (!width || !totalSeconds) return;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* pointerId 未激活或环境不支持时忽略，拖拽逻辑不依赖捕获 */
    }
    durationDragRef.current = {
      id: shot.id, pointerId: event.pointerId, startX: event.clientX,
      seconds: dramaShotSeconds(shot), pxPerSec: width / totalSeconds,
    };
    setDurationPreview({ id: shot.id, seconds: dramaShotSeconds(shot) });
  }, [locked, onUpdateShot, totalSeconds]);

  const moveDurationDrag = useCallback((event) => {
    const state = durationDragRef.current;
    if (!state || event.pointerId !== state.pointerId) return;
    const delta = (event.clientX - state.startX) / state.pxPerSec;
    const next = Math.max(0.2, Math.min(120, Math.round((state.seconds + delta) * 2) / 2));
    setDurationPreview((previous) => (
      previous && previous.id === state.id && previous.seconds !== next
        ? { id: state.id, seconds: next }
        : previous
    ));
  }, []);

  const endDurationDrag = useCallback((event) => {
    const state = durationDragRef.current;
    if (!state || event.pointerId !== state.pointerId) return;
    durationDragRef.current = null;
    const delta = (event.clientX - state.startX) / state.pxPerSec;
    const next = Math.max(0.2, Math.min(120, Math.round((state.seconds + delta) * 2) / 2));
    setDurationPreview(null);
    if (onUpdateShot && next !== state.seconds) onUpdateShot(state.id, { seconds: next });
  }, [onUpdateShot]);
  const characterNames = new Map((Array.isArray(characters) ? characters : []).map((item) => [item.id, item.name]));
  const sceneNames = new Map((Array.isArray(scenes) ? scenes : []).map((item) => [item.id, item.name]));
  const plan = planDramaRender({ ...project, characters, scenes });
  const secondsIdPrefix = useId();
  if (!shots.length) {
    return (
      <section>
        <header className="drama-section-head">
          <div>
            <span className="eyebrow">TIMELINE</span>
            <h2>{t("本集时间线")}</h2>
            <p>{t("还没有分镜。先在「分镜」里添加或用 AI 拆解剧本，时间线会自动排好。")}</p>
          </div>
        </header>
      </section>
    );
  }
  let elapsed = 0;
  return (
    <section>
      <header className="drama-section-head">
        <div>
          <span className="eyebrow">TIMELINE</span>
          <h2>{t("本集时间线")}</h2>
          <p>{t("{n} 镜 · 约 {seconds} 秒。每格代表一镜的时长，悬停可看镜头详情。", { n: shots.length, seconds: totalSeconds.toFixed(1) })}</p>
        </div>
        <div className="drama-section-actions">
          {rerunImpact && rerunImpact.pendingCount ? (
            <span className="drama-upscale-chip" title={t("按当前衔接与关键帧设置，预计需要重新生成的镜头数")}>
              {t("预计重新生成 {n} 镜", { n: rerunImpact.pendingCount })}
            </span>
          ) : null}
        </div>
      </header>
      <div className="drama-timeline-ruler">
        <div className="drama-timeline-total">{t("总时长 {seconds} 秒", { seconds: totalSeconds.toFixed(1) })}</div>
        <div className="drama-timeline-bar" aria-hidden="true">
          {shots.map((shot, index) => {
            const width = totalSeconds ? (dramaShotSeconds(shot) / totalSeconds) * 100 : 0;
            const status = effectiveShotStatus(shot);
            return (
              <div
                key={shot.id || index}
                className={`drama-timeline-seg drama-status-${status.tone}`}
                style={{ width: `${width}%` }}
                title={t("第 {n} 镜 · {seconds} 秒", { n: index + 1, seconds: dramaShotSeconds(shot).toFixed(1) })}
              />
            );
          })}
        </div>
      </div>
      <ol className="drama-timeline-list" ref={listRef}>
        {shots.map((shot, index) => {
          const entry = plan.entries[index];
          const status = effectiveShotStatus(shot);
          const start = elapsed;
          const duration = dramaShotSeconds(shot);
          elapsed += duration;
          const jobId = jobMap[shot.id] || String(shot.job_id || "");
          const queued = renderQueue.includes(shot.id);
          const chained = entry?.chain ? t("衔接上一镜") : entry?.chain === false ? t("独立") : t("自动");
          return (
            <li
              key={shot.id || index}
              className={`drama-timeline-row${orderDrag?.from === index ? " dragging" : ""}${orderDrag && orderDrag.to === index && orderDrag.from !== index ? " drop-target" : ""}`}
            >
              <button
                type="button"
                className="drama-timeline-handle"
                aria-label={t("调整镜头顺序（拖动或 Alt+方向键）")}
                title={t("拖动调序；或聚焦后按 Alt+↑/↓")}
                disabled={locked || !onReorderShot}
                onPointerDown={(event) => beginOrderDrag(event, index)}
                onPointerMove={moveOrderDrag}
                onPointerUp={endOrderDrag}
                onPointerCancel={endOrderDrag}
                onKeyDown={(event) => handleOrderKey(event, index)}
              >
                ⠿
              </button>
              <div className="drama-timeline-index">
                <span className="drama-timeline-index-num">{String(index + 1).padStart(2, "0")}</span>
                <span className="drama-timeline-time">
                  {t("{start}–{end} 秒", { start: start.toFixed(1), end: elapsed.toFixed(1) })}
                </span>
              </div>
              <div className="drama-timeline-bar-cell">
                <div
                  className={`drama-timeline-bar-fill drama-status-${status.tone}`}
                  style={{ width: `${totalSeconds ? ((durationPreview?.id === shot.id ? durationPreview.seconds : duration) / totalSeconds) * 100 : 0}%` }}
                  title={t("{seconds} 秒", { seconds: (durationPreview?.id === shot.id ? durationPreview.seconds : duration).toFixed(1) })}
                />
                {onUpdateShot && !locked ? (
                  <span
                    className="drama-timeline-duration-handle"
                    role="presentation"
                    title={t("左右拖动调整本镜时长")}
                    onPointerDown={(event) => beginDurationDrag(event, shot)}
                    onPointerMove={moveDurationDrag}
                    onPointerUp={endDurationDrag}
                    onPointerCancel={endDurationDrag}
                  />
                ) : null}
              </div>
              <div className="drama-timeline-info">
                {(shot.output_url || shot.keyframe_url) ? (
                  <div className="drama-timeline-thumbs">
                    {shot.keyframe_url ? (
                      <button
                        type="button"
                        className="drama-timeline-thumb"
                        onClick={() => onJumpToShot?.(index)}
                        title={t("关键帧 · 跳转分镜台")}
                      >
                        <img src={shot.keyframe_url} alt="" />
                      </button>
                    ) : null}
                    {shot.output_url ? (
                      <button
                        type="button"
                        className="drama-timeline-thumb drama-timeline-thumb-video"
                        onClick={() => onJumpToShot?.(index)}
                        title={t("成片 · 跳转分镜台")}
                      >
                        <span>{t("成片")}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <div className="drama-timeline-info-main">
                  <span className={`drama-status ${status.tone}`}>{t(status.text)}</span>
                  {shot.review === "approved" ? <span className="drama-timeline-review approved">{t("已通过")}</span> : null}
                  {shot.review === "needs_fix" ? <span className="drama-timeline-review needs-fix">{t("需修改")}</span> : null}
                  <span className="drama-timeline-chain">{chained}</span>
                  {shot.keyframe_url || shot.keyframe_status ? (
                    <span className="drama-timeline-keyframe">{t("关键帧就绪")}</span>
                  ) : null}
                  {entry && !entry.reusable ? (
                    <span className="drama-timeline-rerun">{t("待重跑")}</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="drama-timeline-prompt"
                  onClick={() => onJumpToShot?.(index)}
                  title={`${shot.prompt || ""}\n${t("点击跳转分镜台")}`}
                >
                  {shot.prompt || t("（未填写提示词）")}
                </button>
                <div className="drama-timeline-meta">
                  <label className="drama-timeline-seconds" htmlFor={`${secondsIdPrefix}-${index}`}>
                    <span>{t("时长")}</span>
                    <input
                      type="number"
                      min="0.2"
                      max="120"
                      step="0.5"
                      value={secondsDrafts[shot.id] ?? String(dramaShotSeconds(shot))}
                      disabled={!onUpdateShot}
                      onChange={(event) => {
                        const raw = event.target.value;
                        setSecondsDrafts((previous) => ({ ...previous, [shot.id]: raw }));
                        const parsed = Number(raw);
                        if (String(raw).trim() !== "" && Number.isFinite(parsed) && parsed >= 0.2 && parsed <= 120) {
                          onUpdateShot?.(shot.id, { seconds: parsed });
                        }
                      }}
                      onBlur={() => {
                        setSecondsDrafts((previous) => {
                          if (!(shot.id in previous)) return previous;
                          const next = { ...previous };
                          delete next[shot.id];
                          return next;
                        });
                      }}
                      id={`${secondsIdPrefix}-${index}`}
                    />
                    <span>{t("秒")}</span>
                  </label>
                  {(shot.character_ids || []).map((characterId) => (
                    characterNames.get(characterId) ? (
                      <span key={characterId}>{characterNames.get(characterId)}</span>
                    ) : null
                  ))}
                  {sceneNames.get(shot.scene_id) ? <span>{sceneNames.get(shot.scene_id)}</span> : null}
                  {queued ? <span className="drama-timeline-queued">{t("已入队")}</span> : null}
                  {jobId ? <span className="drama-timeline-job">{jobId}</span> : null}
                  {jobId && onOpenJob ? (
                    <button type="button" className="mini-button" onClick={() => onOpenJob(jobId)}>{t("查看任务")}</button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
