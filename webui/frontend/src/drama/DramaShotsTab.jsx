import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { Pagination } from "../ui/Pagination.jsx";
import { Select } from "../ui/Select.jsx";
import { FilterChips, ShotCard } from "./dramaComponents.jsx";
import { dramaQcGate } from "./dramaShotUtils.js";

/**
 * 短剧「分镜台」页签：成片进度/审片进度、生成队列与成片面板、批量操作条、分镜列表。
 *
 * 从 DramaDetailPage 抽出的纯展示子组件，props 由父组件透传。
 */
export function DramaShotsTab({
  addShot,
  applyBatchShotChain,
  applyBatchShotCharacters,
  applyBatchShotKeyframeFirst,
  applyBatchShotReview,
  applyBatchShotScene,
  applyBatchShotSeconds,
  batchShotChain,
  batchShotCharacterIds,
  batchShotCharacterMode,
  batchShotKeyframeFirst,
  batchShotSceneId,
  batchShotSeconds,
  busy,
  clearRenderOutput,
  clearShotOutput,
  deleteShot,
  jumpToShot,
  moveShot,
  onOpenJob,
  optimizeShotPrompt,
  previewKeyframes,
  project,
  queueActive,
  queueLabel,
  queueRows,
  redrawAllShots,
  renderShot,
  renderStatus,
  requestBatchDeleteShots,
  rerunNeedsFixShots,
  retryFailedShots,
  skipFailedShots,
  unskipShot,
  selectedShotIds,
  setBatchShotChain,
  setBatchShotCharacterIds,
  setBatchShotCharacterMode,
  setBatchShotKeyframeFirst,
  setBatchShotSceneId,
  setBatchShotSeconds,
  setSelectedShotIds,
  setShotFilter,
  setShotJumpValue,
  setShotSelectMode,
  shotEntries,
  shotFilter,
  shotFilterCounts,
  shotJumpValue,
  shotPager,
  shotSelectMode,
  shotStats,
  storyboardBusy,
  storyboardLocked,
  submitStoryboard,
  toggleSelectCurrentPage,
  toggleSelectShot,
  totalFrames,
  updateShot,
  upscaleLabel,
}) {
  const { t } = useI18n();
  const failedShots = (project.shots || [])
    .map((shot, index) => ({ shot, index }))
    .filter(({ shot }) => ["failed", "canceled", "interrupted"].includes(shot.status || ""));
  const skippedShots = (project.shots || [])
    .map((shot, index) => ({ shot, index }))
    .filter(({ shot }) => shot.skipped);
  const shotListText = (rows) => rows.map(({ index }) => index + 1).join("、");
  const qcGate = dramaQcGate(project);
  return (
    <section>
      <header className="drama-section-head">
        <div>
          <span className="eyebrow">STORYBOARD</span>
          <h2>{t("分镜台")}</h2>
          <p>{t("{n} 镜 · 约 {seconds} 秒 · {frames} 帧。勾选角色和场景后，每镜会自动带上对应参考图。", {
            n: project.shots.length,
            seconds: (totalFrames / 24).toFixed(1),
            frames: totalFrames,
          })}</p>
        </div>
        <div className="drama-section-actions">
          {upscaleLabel ? (
            <span className="drama-upscale-chip" title={t("启用两阶段超分：生成短剧成片与单镜试拍完成后会自动超分")}>
              {t("生成后自动超分 · {label}", { label: upscaleLabel })}
            </span>
          ) : null}
          <button type="button" className="mini-button" onClick={addShot} disabled={storyboardLocked}>{t("＋ 添加镜头")}</button>
          {redrawAllShots && project.shots.length ? (
            <button
              type="button"
              className="mini-button"
              title={t("清空所有镜头成片并全部重新生成（原本可复用的镜头也全部重新生成）")}
              disabled={storyboardLocked || Boolean(busy["storyboard-redraw"] || busy["storyboard-render"])}
              onClick={redrawAllShots}
            >
              {busy["storyboard-redraw"] ? t("清理中…") : t("全部重绘")}
            </button>
          ) : null}
          {(rerunNeedsFixShots
            && (project.shots || []).some((shot) => shot.review === "needs_fix" && shot.output_url)) ? (
            <button
              type="button"
              className="mini-button"
              title={t("清空所有标记为「需修改」且已生成的镜头，重新生成这些镜头，其余镜头自动复用")}
              disabled={storyboardLocked || Boolean(busy["storyboard-render"])}
              onClick={rerunNeedsFixShots}
            >
              {busy["storyboard-render"] ? t("重跑中…") : t("重跑需修改镜头")}
            </button>
          ) : null}
          <button
            type="button"
            className="button model-path-button"
            disabled={storyboardLocked || !project.shots.length || Boolean(busy["storyboard-render"])}
            onClick={submitStoryboard}
          >
            {busy["storyboard-render"]
              ? t("提交中…")
              : storyboardBusy ? t("生成中…") : t("生成短剧成片")}
          </button>
        </div>
      </header>

      {project.shots.length ? (
        <div className="drama-shot-summary">
          <div
            className="drama-shot-progress"
            role="img"
            aria-label={t("成片进度 {done}/{total}", { done: shotStats.done, total: shotStats.total })}
          >
            <span
              style={{
                width: `${shotStats.total ? Math.round((shotStats.done / shotStats.total) * 100) : 0}%`,
              }}
            />
          </div>
          <div className="drama-shot-summary-stats">
            <span className="ok">{t("已成片 {done}/{total}", { done: shotStats.done, total: shotStats.total })}</span>
            {shotStats.busy ? <span className="busy">{t("生成中 {n}", { n: shotStats.busy })}</span> : null}
            {shotStats.failed ? <span className="error">{t("失败 {n}", { n: shotStats.failed })}</span> : null}
            <span>{t("草稿 {n}", { n: shotStats.draft })}</span>
          </div>
          {shotStats.total ? (
            <div className="drama-shot-summary-review" aria-label={t("审片进度概览")}>
              <strong>{t("审片进度")}</strong>
              <span>{t("已通过 {approved}/{total} · 需修改 {needsFix} · 未审 {unreviewed}", {
                approved: shotStats.approved,
                total: shotStats.total,
                needsFix: shotStats.needsFix,
                unreviewed: shotStats.unreviewed,
              })}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {qcGate.needsFix.length || qcGate.keyframePending.length ? (
        <div className="drama-qc-alert" role="status">
          <div>
            <strong>{t("生成前还差这几步")}</strong>
            {qcGate.needsFix.length ? (
              <span>{t("第 {list} 镜标记为「需修改」且已有成片：请先重跑并通过审片。", { list: qcGate.needsFix.join("、") })}</span>
            ) : null}
            {qcGate.keyframePending.length ? (
              <span>{t("第 {list} 镜还没试拍关键帧：先试拍关键帧，再在该镜头卡点「通过」。", { list: qcGate.keyframePending.join("、") })}</span>
            ) : null}
          </div>
          {qcGate.keyframePending.length && previewKeyframes ? (
            <div className="drama-qc-actions">
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={previewKeyframes}
                disabled={storyboardLocked}
              >
                {t("批量试拍关键帧")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {failedShots.length > 0 && !storyboardLocked ? (
        <div className="drama-failure-recovery" role="status">
          <div>
            <strong>{t("{n} 个镜头未完成", { n: failedShots.length })}</strong>
            <span>{t("第 {list} 镜生成失败或被中断；已完成的镜头会保留。可以只重试这些镜头，或直接跳过它们继续生成剩余镜头。", { list: shotListText(failedShots) })}</span>
          </div>
          <div className="drama-failure-actions">
            <button type="button" className="mini-button accent-outline" onClick={retryFailedShots} disabled={storyboardBusy}>
              {t("重试失败镜")}
            </button>
            <button type="button" className="mini-button" onClick={skipFailedShots} disabled={storyboardBusy}>
              {t("跳过并继续")}
            </button>
          </div>
        </div>
      ) : null}

      {skippedShots.length > 0 ? (
        <div className="drama-failure-recovery skipped" role="status">
          <div>
            <strong>{t("已跳过 {n} 个镜头", { n: skippedShots.length })}</strong>
            <span>{t("第 {list} 镜不进入成片拼接；其后衔接镜已改为独立生成。", { list: shotListText(skippedShots) })}</span>
          </div>
          <div className="drama-failure-actions">
            {skippedShots.map(({ shot, index }) => (
              <button
                key={shot.id}
                type="button"
                className="mini-button"
                onClick={() => unskipShot(shot.id)}
                disabled={storyboardLocked}
              >
                {t("恢复第 {n} 镜", { n: index + 1 })}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {queueActive && queueRows.length ? (
        <details className="drama-render-queue">
          <summary className="drama-render-queue-head">
            <strong>{t("生成队列 · {label}", { label: queueLabel })}</strong>
            <span>{t("共 {n} 镜，已按镜头顺序一次性排好，服务端逐个执行", { n: queueRows.length })}</span>
            <em className="drama-render-queue-toggle">{t("展开查看每镜进度")}</em>
          </summary>
          <ol className="drama-render-queue-list">
            {queueRows.map((row) => (
              <li key={row.key} className="drama-render-queue-row">
                <span className="drama-render-queue-index">{String(row.index).padStart(2, "0")}</span>
                <span className="drama-render-queue-name" title={row.jobId}>
                  {t("第 {index}/{total} 镜", { index: row.index, total: project.shots.length })}
                  {row.chained ? <small>{t(" · 衔接上一镜尾帧")}</small> : null}
                </span>
                <span className={`drama-status ${row.tone}`}>{row.text}</span>
                <small className="drama-render-queue-job">{row.jobId || t("等待提交")}</small>
                {row.jobId && onOpenJob ? (
                  <button type="button" className="mini-button" onClick={() => onOpenJob(row.jobId)}>{t("查看任务")}</button>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}

      {project.render_job_id || project.render_output_url ? (
        <details className="drama-render-panel">
          <summary className="drama-render-panel-summary">
            <span className={`drama-status ${renderStatus.tone}`}>{renderStatus.text}</span>
            <strong>{t("项目成片")}</strong>
            <small>{project.render_job_id ? t("任务 {id}", { id: project.render_job_id }) : t("已生成稳定成片")}</small>
            {upscaleLabel ? <span className="drama-upscale-chip">{t("两阶段超分 · {label}", { label: upscaleLabel })}</span> : null}
            <em>{project.render_output_url ? t("展开查看成片") : t("展开查看详情")}</em>
          </summary>
          <div className="drama-render-panel-body">
            {project.render_output_url ? (
              <video src={project.render_output_url} controls preload="metadata" />
            ) : ["submitting", "queued", "running", "assembling"].includes(project.render_status || "") ? (
              <div className="drama-render-wait">
                <span className="drama-spinner small" />
                <p>{t("正在逐镜渲染并拼接，完成后会自动收进项目。")}</p>
              </div>
            ) : (
              <div className="drama-render-wait failed">
                <p>
                  {project.render_status === "failed"
                    ? t("成片渲染失败；已完成的镜头会保留，重新点「生成短剧成片」只补缺失镜头。")
                    : t("成片任务已停止；已完成的镜头会保留，重新点「生成短剧成片」只补缺失镜头。")}
                </p>
              </div>
            )}
            <div className="drama-render-actions">
              {project.render_job_id && onOpenJob ? (
                <button type="button" className="mini-button" onClick={() => onOpenJob(project.render_job_id)}>{t("查看任务与日志")}</button>
              ) : null}
              {project.render_output_url ? <a className="mini-button" href={project.render_output_url} download>{t("下载成片")}</a> : null}
              {project.render_output_url ? (
                <button
                  type="button"
                  className="mini-button danger-text"
                  onClick={clearRenderOutput}
                  disabled={storyboardLocked}
                  title={t("只清除项目里的成片引用（磁盘文件保留），各镜头片段不受影响，可重新拼接或重新生成")}
                >
                  {t("移除成片")}
                </button>
              ) : null}
            </div>
          </div>
        </details>
      ) : null}

      {project.shots.length ? (
        <>
          <div className="drama-shot-toolbar">
            <FilterChips
              ariaLabel="按分镜状态筛选"
              value={shotFilter}
              onChange={setShotFilter}
              options={[
                ["all", "全部", shotFilterCounts.all],
                ["needs_fix", "需修改", shotFilterCounts.needs_fix],
                ["approved", "已通过", shotFilterCounts.approved],
                ["unreviewed", "未审", shotFilterCounts.unreviewed],
                ["draft", "草稿", shotFilterCounts.draft],
                ["busy", "生成中", shotFilterCounts.busy],
                ["failed", "失败", shotFilterCounts.failed],
                ["done", "已成片", shotFilterCounts.done],
              ]}
            />
            <div className="drama-shot-toolbar-right">
              <div className="drama-shot-jump">
                <input
                  type="number"
                  min="1"
                  max={project.shots.length}
                  value={shotJumpValue}
                  placeholder={t("镜号")}
                  aria-label={t("跳到第几镜")}
                  onChange={(event) => setShotJumpValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      jumpToShot();
                    }
                  }}
                />
                <button
                  type="button"
                  className="mini-button"
                  onClick={jumpToShot}
                  disabled={!String(shotJumpValue).trim()}
                >
                  {t("跳到")}
                </button>
              </div>
              <button
                type="button"
                className={`mini-button${shotSelectMode ? " accent-outline" : ""}`}
                onClick={() => {
                  setShotSelectMode((value) => !value);
                  setSelectedShotIds([]);
                }}
              >
                {shotSelectMode ? t("退出批量") : t("批量选择")}
              </button>
            </div>
          </div>

          {shotSelectMode ? (
            <div className="drama-shot-batch">
              <span className="drama-batch-count">{t("已选 {n} 镜", { n: selectedShotIds.length })}</span>
              <button type="button" className="mini-button" onClick={toggleSelectCurrentPage} disabled={storyboardLocked}>
                {t("本页全选/取消")}
              </button>
              <label className="drama-batch-seconds" htmlFor="drama-field-13">
                <span>{t("时长")}</span>
                <input
                  type="number"
                  min="0.2"
                  max="120"
                  step="0.5"
                  value={batchShotSeconds}
                  disabled={storyboardLocked}
                  onChange={(event) => setBatchShotSeconds(Number(event.target.value) || 0.2)}
                  onBlur={() => setBatchShotSeconds(Math.max(0.2, Math.min(120, Number(batchShotSeconds) || 5)))}
                 id="drama-field-13" />
                <em>{t("秒")}</em>
              </label>
              <button
                type="button"
                className="mini-button"
                disabled={storyboardLocked || !selectedShotIds.length}
                onClick={applyBatchShotSeconds}
              >
                {t("设为该时长")}
              </button>
              <details className="drama-batch-more">
                <summary>{t("更多批量")}</summary>
                <div className="drama-batch-more-body">
                  <div className="drama-batch-group">
                    <span className="drama-mini-label">{t("出场角色")}</span>
                    <div className="drama-batch-chips">
                      {(project.characters || []).map((character) => (
                        <label
                          key={character.id}
                          className={`drama-batch-chip${batchShotCharacterIds.includes(character.id) ? " active" : ""}`}
                        >
                          <input
                            type="checkbox"
                            checked={batchShotCharacterIds.includes(character.id)}
                            disabled={storyboardLocked}
                            onChange={() => setBatchShotCharacterIds((previous) => (
                              previous.includes(character.id)
                                ? previous.filter((id) => id !== character.id)
                                : [...previous, character.id]
                            ))}
                          />
                          {character.name}
                        </label>
                      ))}
                    </div>
                    <div className="drama-batch-row">
                      <Select
                        size="sm"
                        value={batchShotCharacterMode}
                        disabled={storyboardLocked}
                        onChange={(event) => setBatchShotCharacterMode(event.target.value)}
                      >
                        <option value="add">{t("添加角色")}</option>
                        <option value="replace">{t("替换角色")}</option>
                      </Select>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={storyboardLocked || !selectedShotIds.length}
                        onClick={applyBatchShotCharacters}
                      >
                        {t("应用角色")}
                      </button>
                    </div>
                  </div>
                  <div className="drama-batch-group">
                    <span className="drama-mini-label">{t("所在场景")}</span>
                    <div className="drama-batch-row">
                      <Select
                        size="sm"
                        value={batchShotSceneId}
                        disabled={storyboardLocked}
                        onChange={(event) => setBatchShotSceneId(event.target.value)}
                      >
                        <option value="">{t("不指定")}</option>
                        {(project.scenes || []).map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
                      </Select>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={storyboardLocked || !selectedShotIds.length}
                        onClick={applyBatchShotScene}
                      >
                        {t("应用场景")}
                      </button>
                    </div>
                  </div>
                  <div className="drama-batch-group">
                    <span className="drama-mini-label">{t("关键帧首帧")}</span>
                    <div className="drama-batch-row">
                      <label className="drama-check" htmlFor="drama-batch-kf">
                        <input
                          id="drama-batch-kf"
                          type="checkbox"
                          checked={batchShotKeyframeFirst}
                          disabled={storyboardLocked}
                          onChange={(event) => setBatchShotKeyframeFirst(event.target.checked)}
                        />
                        <span>{t("用本镜关键帧作首帧")}</span>
                      </label>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={storyboardLocked || !selectedShotIds.length}
                        onClick={applyBatchShotKeyframeFirst}
                      >
                        {t("应用关键帧")}
                      </button>
                    </div>
                  </div>
                  <div className="drama-batch-group">
                    <span className="drama-mini-label">{t("衔接关系")}</span>
                    <div className="drama-batch-row">
                      <label className="drama-check" htmlFor="drama-batch-chain">
                        <input
                          id="drama-batch-chain"
                          type="checkbox"
                          checked={batchShotChain}
                          disabled={storyboardLocked}
                          onChange={(event) => setBatchShotChain(event.target.checked)}
                        />
                        <span>{t("承接上一镜尾帧")}</span>
                      </label>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={storyboardLocked || !selectedShotIds.length}
                        onClick={applyBatchShotChain}
                      >
                        {t("应用衔接")}
                      </button>
                    </div>
                  </div>
                  <div className="drama-batch-group">
                    <span className="drama-mini-label">{t("审片状态")}</span>
                    <div className="drama-batch-row">
                      <button
                        type="button"
                        className="mini-button"
                        disabled={storyboardLocked || !selectedShotIds.length}
                        onClick={() => applyBatchShotReview?.("approved")}
                      >
                        {t("批量通过")}
                      </button>
                      <button
                        type="button"
                        className="mini-button danger-outline"
                        disabled={storyboardLocked || !selectedShotIds.length}
                        onClick={() => applyBatchShotReview?.("needs_fix")}
                      >
                        {t("批量标记需修改")}
                      </button>
                    </div>
                  </div>
                </div>
              </details>
              <button
                type="button"
                className="mini-button danger-outline"
                disabled={storyboardLocked || !selectedShotIds.length}
                onClick={requestBatchDeleteShots}
              >
                {t("删除所选")}
              </button>
              {selectedShotIds.length ? (
                <button type="button" className="mini-button" onClick={() => setSelectedShotIds([])}>
                  {t("清空选择")}
                </button>
              ) : null}
            </div>
          ) : null}

          {shotEntries.length ? (
            <>
              <div className="drama-shot-list">
                {shotPager.pageItems.map((entry) => {
                  const { shot, index } = entry;
                  return (
                    <ShotCard
                      key={shot.id}
                      index={index}
                      total={project.shots.length}
                      shot={shot}
                      characters={project.characters}
                      scenes={project.scenes}
                      onChange={(patch) => updateShot(shot.id, patch)}
                      onOptimize={optimizeShotPrompt}
                      onMove={(direction) => {
                        const destination = index + direction;
                        moveShot(shot.id, direction);
                        // 跨页移动时跟随镜头切换页码，避免它从当前页“消失”。
                        if (shotFilter === "all" && destination >= 0 && destination < project.shots.length) {
                          shotPager.setPage(Math.floor(destination / shotPager.pageSize) + 1);
                        }
                      }}
                      onDelete={() => deleteShot(shot.id)}
                      onRender={() => renderShot(shot.id)}
                      onClearOutput={() => clearShotOutput(shot.id)}
                      busy={Boolean(busy[`shot-render-${shot.id}`])}
                      locked={storyboardLocked}
                      selectable={shotSelectMode}
                      checked={selectedShotIds.includes(shot.id)}
                      onToggleSelect={() => toggleSelectShot(shot.id)}
                      requireKeyframeAll={Boolean(project.require_keyframe_all)}
                      qcGate={project.qc_gate !== false}
                    />
                  );
                })}
              </div>
              {shotPager.total > shotPager.pageSize ? (
                <Pagination
                  className="drama-pager"
                  page={shotPager.page}
                  pageSize={shotPager.pageSize}
                  total={shotPager.total}
                  unit={t("个分镜")}
                  onPageChange={shotPager.setPage}
                  onPageSizeChange={shotPager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="drama-empty-state">
              <strong>{t("没有符合筛选的镜头")}</strong>
              <span>{t("当前状态筛选下没有匹配的分镜。")}</span>
              <button type="button" className="mini-button" onClick={() => setShotFilter("all")}>
                {t("查看全部分镜")}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="drama-empty-state">
          <strong>{t("分镜台还是空的")}</strong>
          <span>{t("添加第一镜，写清主体动作、景别、镜头运动、光线与声音。")}</span>
          <button type="button" className="mini-button accent-outline" onClick={addShot} disabled={storyboardLocked}>
            {t("添加第一镜")}
          </button>
        </div>
      )}
    </section>
  );
}

