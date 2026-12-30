// Episode shot timeline

import { useId } from "react";
import { useI18n } from "../i18n/i18n.jsx";

import { dramaShotSeconds, planDramaRender } from "./dramaHelpers.js";

import { effectiveShotStatus } from "./dramaUtils.js";

export function DramaTimeline({ project, characters = [], scenes = [], jobMap = {}, renderQueue = [], rerunImpact = null, onOpenJob = null, onUpdateShot = null, onJumpToShot = null }) {
  const { t } = useI18n();
  const characterNames = new Map((Array.isArray(characters) ? characters : []).map((item) => [item.id, item.name]));
  const sceneNames = new Map((Array.isArray(scenes) ? scenes : []).map((item) => [item.id, item.name]));
  const plan = planDramaRender({ ...project, characters, scenes });
  const shots = Array.isArray(project?.shots) ? project.shots : [];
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
  const totalSeconds = shots.reduce((sum, shot) => sum + dramaShotSeconds(shot), 0);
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
              {t("预计重跑 {n} 镜", { n: rerunImpact.pendingCount })}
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
      <ol className="drama-timeline-list">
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
            <li key={shot.id || index} className="drama-timeline-row">
              <div className="drama-timeline-index">
                <span className="drama-timeline-index-num">{String(index + 1).padStart(2, "0")}</span>
                <span className="drama-timeline-time">
                  {t("{start}–{end} 秒", { start: start.toFixed(1), end: elapsed.toFixed(1) })}
                </span>
              </div>
              <div className="drama-timeline-bar-cell">
                <div
                  className={`drama-timeline-bar-fill drama-status-${status.tone}`}
                  style={{ width: `${totalSeconds ? (duration / totalSeconds) * 100 : 0}%` }}
                  title={t("{seconds} 秒", { seconds: duration.toFixed(1) })}
                />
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
                      value={Number(shot.seconds) || 0}
                      disabled={!onUpdateShot}
                      onChange={(event) => onUpdateShot?.(shot.id, { seconds: Number(event.target.value) || 0.2 })}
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
