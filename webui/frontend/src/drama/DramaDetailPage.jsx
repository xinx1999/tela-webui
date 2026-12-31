import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { DramaShotsTab } from "./DramaShotsTab.jsx";
import { DramaOverviewSettings } from "./DramaOverviewSettings.jsx";
import { Pagination } from "../ui/Pagination.jsx";
import { Select } from "../ui/Select.jsx";
import { DRAMA_TABS, createExtension, dramaChainedUpscale, dramaJobLabel, dramaRerunImpact, dramaStoryboardBusy, dramaUpscaleLabel, isDramaImageModel, isDramaVideoModel } from "./dramaHelpers.js";
import { DramaHeadMoreMenu, DramaStartChecklist, DramaTimeline, ExtensionCard, ScriptPanel, effectiveRenderStatus, effectiveShotStatus, episodeNumber, parseDramaTitle } from "./dramaParts.jsx";
import { dramaSettingChips, dramaStartSteps, dramaTabSummaries, nextDramaStep } from "./dramaFlow.js";

export function DramaDetailPage({ activeSeries, activeTab, assetsSlot, addShot, aiEpisodeExpanding, aiEpisodePreview, aiExpandEpisode, aiSplitPreview, aiSplitScript, aiSplitting, applyAiSplit, applyBatchShotCharacters, applyBatchShotChain, applyBatchShotKeyframeFirst, applyBatchShotReview, applyBatchShotScene, applyBatchShotSeconds, applyVideoPreset, applyRecommendedProfile, backToEpisodes, batchShotCharacterIds, setBatchShotCharacterIds, batchShotCharacterMode, setBatchShotCharacterMode, batchShotChain, setBatchShotChain, batchShotKeyframeFirst, setBatchShotKeyframeFirst, batchShotSceneId, setBatchShotSceneId, batchShotSeconds, busy, canExpandEpisode, cancelAiEpisode, cancelAiSplit, changePrecision, clearRenderOutput, clearShotOutput, continueExtension, createMissingAiAssets, deleteProject, deleteShot, dirty, extensionPager, jumpToShot, jumpToShotIndex, keyframing, modelLabel, models, moveShot, onOpenJob, optimizeShotPrompt, reorderShotTo, openNewEpisodeDialog, preflight, previewMissingKeyframes, requestPreviewAllKeyframes, project, projectRef, projects, readiness, requestRedrawAllShots, requestStopDramaQueue, rerunNeedsFixShots, renderCheck, renderShot, retryFailedShots, skipFailedShots, unskipShot, replaceWithAiSplit, requestApplyAiEpisode, requestBatchDeleteShots, runBusy, runPreflight, saveError, saveProjectNow, saving, selectedShotIds, seriesSyncError, setActiveTab, setBatchShotSeconds, setCurrentProject, setSelectedShotIds, setSettingsOpen, setShotFilter, setShotJumpValue, setShotSelectMode, settingsOpen, shotEntries, shotFilter, shotJumpValue, shotFilterCounts, shotPager, shotSelectMode, shotStats, splitCount, splitScript, submitExtension, onUpdateAiPreviewShot, submitStoryboard, switchProject, toggleSelectCurrentPage, toggleSelectShot, totalFrames, updateExtension, updateScript, updateShot, updateSplitCount, onEditStateCarry, uploadExtensionSource, undoDelete, onUndoDelete, onDismissUndoDelete }) {
  const { t } = useI18n();
  // T0.3：关键帧试拍只依赖分镜提示词，不依赖剧本正文。
  const hasPromptShots = (project.shots || []).some((shot) => String(shot.prompt || "").trim());
  const chainedUpscale = dramaChainedUpscale(project);
  const upscaleLabel = dramaUpscaleLabel(project);
  const renderStatus = effectiveRenderStatus(project);
  const jobMap = project.render_job_ids || {};
  const renderQueue = Array.isArray(project.render_queue) ? project.render_queue : [];
  const queueActive = Boolean(
    renderQueue.length
    || ["queued", "running", "assembling", "submitting"].includes(project.render_status || "")
  );
  const storyboardBusy = dramaStoryboardBusy(project);
  const rerunImpact = project ? dramaRerunImpact(project) : null;
  const shotRenderSubmitting = Object.keys(busy).some((key) => key.startsWith("shot-render-"));
  const storyboardLocked = storyboardBusy
    || Boolean(busy["storyboard-render"] || busy["storyboard-redraw"] || keyframing || shotRenderSubmitting);
  const queueRows = (project.shots || [])
    .map((shot, index) => ({ shot, index }))
    .filter(({ shot }) => jobMap[shot.id] || renderQueue.includes(shot.id))
    .map(({ shot, index }) => ({
      key: shot.id,
      index: index + 1,
      jobId: jobMap[shot.id] || String(shot.job_id || ""),
      ...effectiveShotStatus(shot),
      chained: shot.chain !== false && index > 0,
    }));
  const queueLabel = dramaJobLabel(project).label;
  const videoCheckpoints = (models?.checkpoints || []).filter(isDramaVideoModel);
  const imageCheckpoints = (models?.checkpoints || []).filter((item) => (
    isDramaImageModel(item) && !/ideogram/i.test(item.name || item.path || "")
  ));
  const upscaleModels = models?.upscalers || [];
  const upscalerText = String(chainedUpscale.upscaler || "").toLowerCase();
  const upscalerFamily = upscalerText.includes("seedvr2")
    ? "seedvr2"
    : upscalerText.includes("relayvsr")
      ? "relayvsr"
      : "";
  const setChainedUpscale = (patch) => setCurrentProject({
    ...project,
    chained_upscale: { ...chainedUpscale, ...patch },
  });
  // T1.1：阶段条副标题与「下一步」阶梯；只导航，不自动提交任务。
  const tabSummaries = dramaTabSummaries(project, readiness, shotStats, t);
  const nextStep = nextDramaStep(project);
  const settingChips = dramaSettingChips(project, chainedUpscale, t);
  const goNextStep = (step) => {
    if (step.tab !== activeTab) setActiveTab(step.tab);
    window.requestAnimationFrame(() => {
      const page = document.querySelector(".drama-page");
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      if (page?.scrollTo) page.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    });
  };
  // T1.3：空白项目（还没有分镜）显示三步上手清单；有分镜后交给分镜台流程。
  const startChecklist = !(project.shots || []).length ? (
    <DramaStartChecklist
      steps={dramaStartSteps(project)}
      onGoAssets={() => setActiveTab("assets")}
      onGoShots={() => setActiveTab("shots")}
    />
  ) : null;
  return (
    <>
      <section className="drama-head">
        <div className="drama-head-title">
          <span className="eyebrow">{activeSeries ? activeSeries : "DRAMA STUDIO"}</span>
          <div className="drama-title-row">
            <input
              className="drama-title-input"
              value={parseDramaTitle(project.title).episode || project.title}
              aria-label={t("分集名称")}
              onChange={(event) => {
                const series = parseDramaTitle(project.title).series;
                setCurrentProject({
                  ...project,
                  title: series ? `${series}·${event.target.value}` : event.target.value,
                });
              }}
            />
            <button
              type="button"
              className={`drama-save-chip${dirty ? " dirty" : ""}${saveError || seriesSyncError ? " error" : ""}`}
              onClick={saveProjectNow}
              disabled={saving}
              title={
                saveError
                  ? t("自动保存失败：{error}\n点击手动保存重试", { error: saveError })
                  : seriesSyncError
                    ? t("本集已保存，但系列资产同步失败：{error}\n点击重试同步", { error: seriesSyncError })
                    : dirty
                      ? t("点击保存项目")
                      : t("所有修改已保存")
              }
            >
              <span className="dot" aria-hidden="true" />
              {saving
                ? t("保存中…")
                : saveError
                  ? t("自动保存失败 · 点击重试")
                  : seriesSyncError
                    ? t("已保存 · 系列未同步 · 点击重试")
                    : dirty
                      ? t("未保存 · 点击保存")
                      : t("已保存")}
            </button>
          </div>
          <div className="drama-head-meta">
            <span>{t("{n} 个角色", { n: project.characters.length })}</span>
            <span>{t("{n} 个场景", { n: project.scenes.length })}</span>
            <span>{t("{n} 个分镜", { n: project.shots.length })}</span>
            <span>
              {t("参考就绪 {readyCharacters}/{totalCharacters} 角色 · {readyScenes}/{totalScenes} 场景", {
                readyCharacters: readiness.charactersReady,
                totalCharacters: readiness.characters,
                readyScenes: readiness.scenesReady,
                totalScenes: readiness.scenes,
              })}
            </span>
          </div>
        </div>
        <div className="drama-head-actions">
          <button
            type="button"
            className="mini-button drama-settings-button"
            onClick={() => setSettingsOpen(true)}
            title={t("统一影像风格、画幅、模型、超分与生成前检查")}
          >
            <strong>{t("项目设定")}</strong>
            <span className="drama-settings-summary">
              {project.aspect} · {project.megapixels} MP · {modelLabel}{settingChips.length ? ` · ${settingChips.join(" · ")}` : ""}
            </span>
          </button>
          <button type="button" className="mini-button" onClick={backToEpisodes}>{t("← 返回分集")}</button>
          <Select className="drama-head-select" value={project.id} onChange={(event) => switchProject(event.target.value)} aria-label={t("切换分集")}>
            {projects
              .filter((item) => parseDramaTitle(item.title).series === parseDramaTitle(project.title).series)
              .sort((a, b) => (
                episodeNumber(parseDramaTitle(a.title).episode)
                - episodeNumber(parseDramaTitle(b.title).episode)
              ))
              .map((item) => <option key={item.id} value={item.id}>{parseDramaTitle(item.title).episode || item.title}</option>)}
          </Select>
          <button type="button" className="mini-button" onClick={() => openNewEpisodeDialog(parseDramaTitle(project.title).series)}>{t("＋ 新建一集")}</button>
          <DramaHeadMoreMenu
            saving={saving}
            dirty={dirty}
            onSave={saveProjectNow}
            onDelete={() => runBusy("delete-project", deleteProject)}
          />
        </div>
      </section>


      <DramaOverviewSettings
        {...{
          project,
          settingsOpen,
          setSettingsOpen,
          storyboardLocked,
          modelLabel,
          setCurrentProject,
          changePrecision,
          applyVideoPreset,
          applyRecommendedProfile,
          models,
          videoCheckpoints,
          imageCheckpoints,
          chainedUpscale,
          setChainedUpscale,
          upscaleModels,
          upscalerFamily,
        }}
      />

      <div className="drama-stage-bar">
        <nav className="drama-tabs" role="tablist" aria-label={t("短剧创作步骤")}>
          <button
            type="button"
            role="tab"
            id="drama-tab-assets"
            aria-controls="drama-tabpanel-assets"
            aria-selected={activeTab === "assets"}
            className={`drama-tab-assets${activeTab === "assets" ? " active" : ""}`}
            onClick={() => setActiveTab("assets")}
          >
            <span className="drama-tab-line">
              {t("系列资产")}
              <span className="drama-tab-count">{project.characters.length + project.scenes.length}</span>
            </span>
            <span className="drama-tab-summary">{tabSummaries[0].summary}</span>
          </button>
          {DRAMA_TABS.map(([id, label], index) => (
            <button
              type="button"
              key={id}
              role="tab"
              id={`drama-tab-${id}`}
              aria-controls={`drama-tabpanel-${id}`}
              aria-selected={activeTab === id}
              className={activeTab === id ? "active" : ""}
              onClick={() => setActiveTab(id)}
            >
              <span className="drama-tab-line">
                {t(label)}
                {id !== "timeline" ? (
                  <span className="drama-tab-count">{id === "script" ? (project.script ? project.script.length : 0) : id === "shots" ? project.shots.length : project.extensions.length}</span>
                ) : null}
              </span>
              <span className="drama-tab-summary">{tabSummaries[index + 1].summary}</span>
            </button>
          ))}
        </nav>
        {nextStep ? (
          <button
            type="button"
            className="mini-button accent-outline drama-next-step"
            title={t("只跳转到对应页签，不会自动开始生成")}
            onClick={() => goNextStep(nextStep)}
          >
            {t("下一步：{label}", { label: t(nextStep.label) })}
          </button>
        ) : null}
      </div>

      <main className="drama-workspace">
        {activeTab === "assets" ? (
          <div id="drama-tabpanel-assets" role="tabpanel" aria-labelledby="drama-tab-assets">{assetsSlot}</div>
        ) : null}

        {activeTab === "script" ? (
          <div id="drama-tabpanel-script" role="tabpanel" aria-labelledby="drama-tab-script">
          <ScriptPanel
            script={project.script || ""}
            onChangeScript={updateScript}
            onSplit={(count) => splitScript(count)}
            onAiSplit={aiSplitScript}
            aiSplitting={aiSplitting}
            onAiExpandEpisode={aiExpandEpisode}
            aiEpisodeExpanding={aiEpisodeExpanding}
            canExpandEpisode={canExpandEpisode}
            splitCount={splitCount}
            onChangeSplitCount={updateSplitCount}
            onOpenStoryboard={() => setActiveTab("shots")}
            checklist={startChecklist}
            busy={Boolean(busy["storyboard-render"])}
            locked={storyboardLocked}
            hasPromptShots={hasPromptShots}
            onPreviewKeyframes={previewMissingKeyframes}
            keyframing={keyframing}
            stateCarry={project.state_carry || ""}
            onEditStateCarry={onEditStateCarry}
            aiPreview={aiSplitPreview}
            onApplyAiSplit={() => applyAiSplit?.("append")}
            onReplaceAiSplit={(project.shots || []).length ? replaceWithAiSplit : undefined}
            onCancelAiSplit={cancelAiSplit}
            aiEpisodePreview={aiEpisodePreview}
            onApplyAiEpisode={requestApplyAiEpisode}
            onCancelAiEpisode={cancelAiEpisode}
            characters={project.characters || []}
            scenes={project.scenes || []}
            onCreateMissingAssets={createMissingAiAssets}
            onUpdateAiPreviewShot={onUpdateAiPreviewShot}
          />
        </div>
        ) : null}

        {activeTab === "shots" ? (
          <div id="drama-tabpanel-shots" role="tabpanel" aria-labelledby="drama-tab-shots">
          <DramaShotsTab
            {...{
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
              previewMissingKeyframes,
              requestPreviewAllKeyframes,
              keyframing,
              preflight,
              renderCheck,
              rerunImpact,
              onRefreshPreflight: () => runPreflight(projectRef.current),
              checklist: startChecklist,
              undoDelete,
              onUndoDelete,
              onDismissUndoDelete,
              project,
              queueActive,
              queueLabel,
              queueRows,
              requestRedrawAllShots,
              requestStopDramaQueue,
              openNewEpisodeDialog,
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
            }}
          />
        </div>
        ) : null}

        {activeTab === "timeline" ? (
          <div id="drama-tabpanel-timeline" role="tabpanel" aria-labelledby="drama-tab-timeline">
          <DramaTimeline
            project={project}
            characters={project.characters || []}
            scenes={project.scenes || []}
            jobMap={project.render_job_ids || {}}
            renderQueue={Array.isArray(project.render_queue) ? project.render_queue : []}
            rerunImpact={rerunImpact}
            onOpenJob={onOpenJob}
            onUpdateShot={updateShot}
            onReorderShot={reorderShotTo}
            locked={storyboardLocked}
            onJumpToShot={jumpToShotIndex}
          />
        </div>
        ) : null}

        {activeTab === "extensions" ? (
          <div id="drama-tabpanel-extensions" role="tabpanel" aria-labelledby="drama-tab-extensions">
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">CONTINUATION</span>
                <h2>{t("视频续写")}</h2>
                <p>{t("从已有片段结尾继续动作；完成后可直接“以本段继续”，逐段延长同一场戏。")}</p>
              </div>
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  setCurrentProject({
                    ...project,
                    extensions: [...project.extensions, createExtension()],
                  });
                  extensionPager.setPage(Math.max(1, Math.ceil((project.extensions.length + 1) / extensionPager.pageSize)));
                }}
              >
                {t("＋ 新建续写段")}
              </button>
            </header>
            {project.extensions.length ? (
              <>
                <div className="drama-extension-list">
                  {extensionPager.pageItems.map((extension) => (
                    <ExtensionCard
                      key={extension.id}
                      extension={extension}
                      characters={project.characters}
                      scenes={project.scenes}
                      busy={Boolean(busy[`extension-upload-${extension.id}`] || busy[`extension-render-${extension.id}`])}
                      onUpdate={(patch) => updateExtension(extension.id, patch)}
                      onUpload={(file) => uploadExtensionSource(extension.id, file)}
                      onRender={() => submitExtension(extension.id)}
                      onDelete={() => setCurrentProject({
                        ...project,
                        extensions: project.extensions.filter((item) => item.id !== extension.id),
                      })}
                      onContinue={() => continueExtension(extension)}
                    />
                  ))}
                </div>
                {extensionPager.total > extensionPager.pageSize ? (
                  <Pagination
                    className="drama-pager"
                    page={extensionPager.page}
                    pageSize={extensionPager.pageSize}
                    total={extensionPager.total}
                    unit={t("段续写")}
                    onPageChange={extensionPager.setPage}
                    onPageSizeChange={extensionPager.setPageSize}
                  />
                ) : null}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>{t("还没有续写片段")}</strong>
                <span>{t("上传已有视频，写清结尾之后发生什么，再生成下一段。")}</span>
              </div>
            )}
          </section>
        </div>
        ) : null}
      </main>
    </>
  );
}
