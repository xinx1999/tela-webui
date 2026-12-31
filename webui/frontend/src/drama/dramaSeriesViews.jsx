import React, { useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import Thumb from "../ui/Thumb.jsx";
import { alignFramesUp } from "../shared/api.js";
import { Pagination, usePagination } from "../ui/Pagination.jsx";
import { SHOT_BUSY_STATUSES, SHOT_FAILED_STATUSES, episodeNumber, episodeStage, formatUpdatedAt, seriesStage, shotStage, statusTone } from "./dramaUtils.js";
import { episodeCoverSource, episodeProgressStage } from "./dramaFlow.js";
import { DeleteIcon, FilterChips } from "./dramaCommon.jsx";

export function SeriesCard({ series, onOpen, onDelete }) {
  const { t } = useI18n();
  const episodes = series.episodes || [];
  const first = episodes[0] || {};
  const previewUrl = episodes.find((item) => item.render_output_url)?.render_output_url
    || episodes.find((item) => (item.shots || []).some((shot) => shot.output_url))?.shots.find((shot) => shot.output_url)?.output_url
    || "";
  const totalSeconds = episodes.reduce((sum, item) => sum + (item.shots || []).reduce(
    (inner, shot) => inner + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)), 0
  ), 0) / 24;
  const rendered = episodes.filter((item) => ["rendered", "completed"].includes(item.status)).length;
  const latestUpdated = episodes.reduce((latest, item) => (
    String(item.updated_at || "") > String(latest || "") ? item.updated_at : latest
  ), "");
  const handleKeyDown = (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(series.name);
    }
  };
  return (
    <article
      className="drama-series-card"
      role="button"
      tabIndex={0}
      aria-label={t("打开短剧 {name}", { name: series.name })}
      onClick={() => onOpen(series.name)}
      onKeyDown={handleKeyDown}
    >
      <div className="drama-series-cover">
        {previewUrl ? (
          <video src={previewUrl} preload="metadata" muted playsInline />
        ) : (
          <div className="drama-series-cover-placeholder">
            <span className="drama-series-cover-mark">▶</span>
            <strong>{series.name}</strong>
          </div>
        )}
        <span className="drama-series-count">{t("{n} 集", { n: episodes.length })}</span>
        {onDelete ? (
          <button
            type="button"
            className="drama-card-delete drama-series-delete"
            onClick={(event) => { event.stopPropagation(); onDelete(series); }}
            title={t("删除整部短剧")}
            aria-label={t("删除短剧 {name}", { name: series.name })}
          ><DeleteIcon /></button>
        ) : null}
      </div>
      <div className="drama-series-body">
        <div className="drama-series-title">
          <h3>{series.name}</h3>
          <span>{t("查看分集 ›")}</span>
        </div>
        <div className="drama-series-meta">
          <span>{first.aspect || "—"} · {first.megapixels || "—"} MP</span>
          <span>{t("{seconds} 秒总时长", { seconds: totalSeconds.toFixed(0) })}</span>
          <span className={rendered ? "ok" : ""}>{t("已成片 {n} 集 · 制作中 {m} 集", { n: rendered, m: Math.max(0, episodes.length - rendered) })}</span>
          {latestUpdated ? <span className="drama-updated-at">{t("更新 {time}", { time: formatUpdatedAt(latestUpdated, t) })}</span> : null}
        </div>
      </div>
    </article>
  );
}

export function DramaSeriesHome({ series, onCreate, onAiCreate, onOpen, onDelete, onRefresh, refreshing }) {
  const { t } = useI18n();
  const [statusFilter, setStatusFilter] = useState("all");
  const totalEpisodes = series.reduce((sum, item) => sum + item.episodes.length, 0);
  const stageCounts = series.reduce((acc, item) => {
    const stage = seriesStage(item);
    acc[stage] = (acc[stage] || 0) + 1;
    return acc;
  }, {});
  const filtered = statusFilter === "all"
    ? series
    : series.filter((item) => seriesStage(item) === statusFilter);
  const pager = usePagination(filtered, { resetKey: statusFilter });
  return (
    <>
      <header className="drama-list-head">
        <div>
          <span className="eyebrow">DRAMA STUDIO</span>
          <h1>{t("我的短剧")}</h1>
          <p>{t("{series} 部短剧 · {episodes} 集 · 点击剧集查看分集", { series: series.length, episodes: totalEpisodes })}</p>
        </div>
        <div className="drama-list-actions">
          {onAiCreate ? (
            <button type="button" className="button secondary-button drama-ai-entry" onClick={onAiCreate}>
              {t("✦ AI 帮我起稿")}
            </button>
          ) : null}
          <button type="button" className="button model-path-button" onClick={onCreate}>{t("＋ 新建短剧")}</button>
          <button type="button" className="button secondary-button" onClick={onRefresh} disabled={refreshing}>{t("刷新")}</button>
        </div>
      </header>
      {series.length ? (
        <>
          <FilterChips
            ariaLabel={t("按短剧状态筛选")}
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              ["all", "全部", series.length],
              ["done", "已成片", stageCounts.done || 0],
              ["busy", "制作中", stageCounts.busy || 0],
              ["failed", "有失败", stageCounts.failed || 0],
              ["draft", "草稿", stageCounts.draft || 0],
            ]}
          />
          {filtered.length ? (
            <>
              <div className="drama-series-grid">
                {pager.pageItems.map((item) => (
                  <SeriesCard key={item.name} series={item} onOpen={onOpen} onDelete={onDelete} />
                ))}
              </div>
              {pager.total > pager.pageSize ? (
                <Pagination
                  className="drama-pager"
                  page={pager.page}
                  pageSize={pager.pageSize}
                  total={pager.total}
                  unit={t("部短剧")}
                  onPageChange={pager.setPage}
                  onPageSizeChange={pager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="drama-empty-state drama-list-empty">
              <strong>{t("没有符合筛选的短剧")}</strong>
              <span>{t("当前状态筛选下没有匹配的短剧，试试切换到其他状态。")}</span>
              <button type="button" className="mini-button" onClick={() => setStatusFilter("all")}>{t("查看全部短剧")}</button>
            </div>
          )}
        </>
      ) : (
        <div className="drama-empty-state drama-list-empty">
          <strong>{t("还没有短剧")}</strong>
          <span>{t("让 AI 从一句创意搭出人物、场景和分镜草稿，也可以从空白项目开始。")}</span>
          <div className="drama-empty-actions">
            {onAiCreate ? (
              <button type="button" className="button model-path-button" onClick={onAiCreate}>
                {t("✦ AI 帮我起稿")}
              </button>
            ) : null}
            <button type="button" className="button secondary-button" onClick={onCreate}>{t("＋ 新建空白短剧")}</button>
          </div>
        </div>
      )}
    </>
  );
}

export function EpisodeCard({ project, onOpen, onDelete }) {
  const { t } = useI18n();
  const shots = project.shots || [];
  const shotCount = shots.length;
  const totalFrames = shots.reduce(
    (sum, shot) => sum + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)), 0
  );
  const duration = totalFrames / 24;
  // T4.1：封面优先级 成片 > 首镜成片 > 关键帧 > 占位（不再回退角色参考图）。
  const cover = episodeCoverSource(project);
  const stage = episodeProgressStage(project);
  const thumbJobId = cover.kind === "shot" ? (cover.shot.job_id || "") : "";
  const thumbSrc = cover.kind === "shot" && !thumbJobId
    ? cover.shot.output_url
    : cover.kind === "keyframe" ? cover.url
      : cover.kind === "film" ? project.render_output_url
        : "";
  const doneCount = shots.filter((shot) => shotStage(shot) === "done").length;
  const busyCount = shots.filter((shot) => shotStage(shot) === "busy").length;
  const failedCount = shots.filter((shot) => shotStage(shot) === "failed").length;
  const renderState = busyCount || SHOT_BUSY_STATUSES.includes(project.status)
    ? { key: "running", text: t("生成中") }
    : failedCount || SHOT_FAILED_STATUSES.includes(project.status)
      ? { key: "failed", text: t("有失败") }
      : shotCount > 0 && doneCount === shotCount
        ? { key: "done", text: t("已成片") }
        : doneCount > 0
          ? { key: "ready", text: t("制作中") }
          : { key: "draft", text: t("草稿") };
  const progressPercent = shotCount > 0 ? Math.round((doneCount / shotCount) * 100) : 0;
  const updatedLabel = formatUpdatedAt(project.updated_at, t);
  const handleKeyDown = (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(project.id);
    }
  };
  return (
    <article
      className="drama-episode-card"
      role="button"
      tabIndex={0}
      aria-label={`${t("进入")} ${project.episodeLabel}`}
      onClick={() => onOpen(project.id)}
      onKeyDown={handleKeyDown}
    >
      <div className="drama-episode-cover">
        {cover.kind === "placeholder" ? (
          <div className={`drama-episode-cover-placeholder stage-${stage.id}`} aria-hidden="true">
            <strong>{project.episodeLabel}</strong>
            <span>{t(stage.label)}</span>
          </div>
        ) : (
          <Thumb
            jobId={thumbJobId}
            src={thumbSrc}
            alt={`${project.episodeLabel} ${t("成片缩略图")}`}
            width={220}
            className="drama-episode-thumb"
            placeholderText={t("尚无成片")}
          />
        )}
        <span className={`drama-status ${statusTone(project.status)}`}>
          <span className="drama-status-dot" data-state={renderState.key} aria-hidden="true" />
          {renderState.text}
        </span>
      </div>
      <div className="drama-episode-info">
        <strong>{project.episodeLabel}</strong>
        <small>
          <span className={`drama-stage-tag stage-${stage.id}`}>{t(stage.label)}</span>
          {shotCount} {t("镜")} · {duration.toFixed(1)} {t("秒")}
        </small>
        <div
          className="drama-episode-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={shotCount}
          aria-valuenow={doneCount}
          aria-label={t("已生成 {done} / {total} 镜", { done: doneCount, total: shotCount })}
        >
          <span
            className="drama-episode-progress-track"
            aria-hidden="true"
            style={{ flex: 1, height: 4, borderRadius: 999, background: "var(--border)", overflow: "hidden" }}
          >
            <span
              className="drama-episode-progress-fill"
              style={{ display: "block", height: "100%", width: `${progressPercent}%`, background: "var(--accent)" }}
            />
          </span>
          <span>{t("已生成 {done} / {total} 镜", { done: doneCount, total: shotCount })}</span>
        </div>
        {updatedLabel ? <small className="drama-episode-updated">{t("更新")} {updatedLabel}</small> : null}
      </div>
      {onDelete ? (
        <button
          type="button"
          className="drama-card-delete drama-episode-delete"
          onClick={(event) => { event.stopPropagation(); onDelete(project); }}
          title={t("删除本集")}
          aria-label={`${t("删除本集")} ${project.episodeLabel}`}
        ><DeleteIcon /></button>
      ) : null}
    </article>
  );
}

export function DramaEpisodes({ seriesName, episodes, onOpen, onBack, onCreateEpisode, onDelete, onRefresh, refreshing }) {
  const { t } = useI18n();
  const [statusFilter, setStatusFilter] = useState("all");
  const ordered = [...episodes].sort(
    (a, b) => episodeNumber(a.episodeLabel) - episodeNumber(b.episodeLabel)
  );
  const stageCounts = ordered.reduce((acc, item) => {
    const stage = episodeStage(item);
    acc[stage] = (acc[stage] || 0) + 1;
    return acc;
  }, {});
  const filtered = statusFilter === "all"
    ? ordered
    : ordered.filter((item) => episodeStage(item) === statusFilter);
  const pager = usePagination(filtered, {
    resetKey: `${seriesName}|${statusFilter}`,
    sizeResetKey: seriesName,
  });
  const renderedCount = ordered.filter((item) => episodeStage(item) === "done").length;
  return (
    <>
      <header className="drama-list-head drama-episodes-head">
        <div>
          <button type="button" className="mini-button drama-back-link" onClick={onBack}>{t("← 全部短剧")}</button>
          <span className="eyebrow">EPISODES</span>
          <h1>{seriesName}</h1>
          <p>{t("{episodes} 集{rendered} · 点击分集进入角色、场景与分镜编辑", {
            episodes: episodes.length,
            rendered: renderedCount ? t(" · 已成片 {n} 集", { n: renderedCount }) : "",
          })}</p>
        </div>
        <div className="drama-list-actions">
          <button type="button" className="button model-path-button" onClick={onCreateEpisode}>{t("＋ 新建一集")}</button>
          <button type="button" className="button secondary-button" onClick={onRefresh} disabled={refreshing}>{t("刷新")}</button>
        </div>
      </header>
      {ordered.length ? (
        <>
          <FilterChips
            ariaLabel={t("按分集状态筛选")}
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              ["all", "全部", ordered.length],
              ["done", "已成片", stageCounts.done || 0],
              ["busy", "制作中", stageCounts.busy || 0],
              ["failed", "失败", stageCounts.failed || 0],
              ["draft", "草稿", stageCounts.draft || 0],
            ]}
          />
          {filtered.length ? (
            <>
              <div className="drama-episode-grid">
                {pager.pageItems.map((item) => (
                  <EpisodeCard key={item.id} project={item} onOpen={onOpen} onDelete={onDelete} />
                ))}
                {pager.page === pager.totalPages && statusFilter === "all" ? (
                  <button type="button" className="drama-episode-add" onClick={onCreateEpisode}>
                    <span className="drama-episode-add-mark" aria-hidden="true">＋</span>
                    <strong>{t("新建下一集")}</strong>
                    <small>{t("继续写后续剧情")}</small>
                  </button>
                ) : null}
              </div>
              {pager.total > pager.pageSize ? (
                <Pagination
                  className="drama-pager"
                  page={pager.page}
                  pageSize={pager.pageSize}
                  total={pager.total}
                  unit={t("集")}
                  onPageChange={pager.setPage}
                  onPageSizeChange={pager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="drama-empty-state drama-list-empty">
              <strong>{t("没有符合筛选的分集")}</strong>
              <span>{t("当前状态筛选下没有匹配的分集。")}</span>
              <button type="button" className="mini-button" onClick={() => setStatusFilter("all")}>{t("查看全部分集")}</button>
            </div>
          )}
        </>
      ) : (
        <div className="drama-empty-state drama-list-empty drama-episodes-empty">
          <span className="drama-empty-mark" aria-hidden="true">＋</span>
          <strong>{t("还没有分集")}</strong>
          <span>{t("创建第一集后就可以添加角色、场景与分镜，并开始生成。")}</span>
          <button type="button" className="button model-path-button" onClick={onCreateEpisode}>{t("＋ 新建第一集")}</button>
        </div>
      )}
    </>
  );
}
