import React from "react";
import { RecipeManager } from "./RecipeManager.jsx";
import { basename, shortName, toast } from "../shared/api.js";
import { AUDIO_LABELS, PreflightPanel, storyboardSeconds } from "./creatorParts.jsx";
import { useI18n } from "../i18n/i18n.jsx";

export function CreatorStepReview({ activeWorkflow, alignedFrames, creative, effectiveStepCount, firstFrame, invalidModels, lastFrame, loading, loras, modelReadiness, models, onApplyFix, onApplyRecipe, onDeleteRecipe, onImportRecipes, onOpenSettings, onRamAutoCleanChange, onSaveRecipe, precheck, preview, previewMeta, recipes, refmods, refs, resolution, selectedLoraList, settings, showCharacter, showDub, showUpscale, system }) {
  const { t } = useI18n();
  const precheckCodes = new Set((precheck?.conflicts || []).map((item) => item.code));
  const previewActionable = (previewMeta?.conflicts || []).filter((item) => (
    item.fix_label && item.fix_patch && !precheckCodes.has(item.code)
  ));
  return (
    <>
          <div className="wizard-pane">
            <RecipeManager
              recipes={recipes}
              creative={creative}
              loras={loras}
              onSave={onSaveRecipe}
              onApply={onApplyRecipe}
              onDelete={onDeleteRecipe}
              onImport={onImportRecipes}
            />
            <div className="summary-section-head">
              <div><span className="eyebrow">FINAL CHECK</span><h2>{t("最终参数摘要")}</h2></div>
              <span>{t("提交前请再确认一次")}</span>
            </div>
            {showUpscale ? (
              <div className="wizard-summary">
                <div><span>{t("工作流")}</span><strong>{t("独立超分")}</strong></div>
                <div><span>{t("超分模型")}</span><strong title={creative.upscaler}>{creative.upscaler ? shortName(creative.upscaler) : t("未选择")}</strong></div>
                <div><span>{t("源文件")}</span><strong title={creative.upscaleSource}>{creative.upscaleSourceName || basename(creative.upscaleSource || "") || t("未选择")}</strong></div>
                <div><span>{t("输出")}</span><strong>{creative.upscaleSourceKind === "video" ? t("MP4 · 原 FPS / 音轨") : t("图片 · 原格式")}</strong></div>
                <div><span>{t("倍数 / 量化")}</span><strong>x{creative.upscaleScale || "2"} · {creative.upscaleQuant || "auto"}</strong></div>
                {creative.upscaleSourceKind === "video" && /relayvsr/i.test(creative.upscaler || "") ? (
                  <div><span>{t("长视频分块")}</span><strong>{creative.upscaleChunkEnabled === false ? t("已关闭") : t(">{a} 秒按 {b} 秒分块", { a: creative.upscaleChunkThreshold || 45, b: creative.upscaleChunkSeconds || 30 })}</strong></div>
                ) : null}
                <div className="summary-wide">
                  <span>{t("说明")}</span>
                  <strong>{t("独立超分不加载 DiT 主模型，不需要提示词、采样步数或 CFG。")}</strong>
                </div>
              </div>
            ) : (
            <div className="wizard-summary">
              <div><span>{t("工作流")}</span><strong>{t(activeWorkflow.title)}</strong></div>
              <div><span>{t("主模型")}</span><strong title={creative.checkpoint}>{creative.checkpoint ? shortName(creative.checkpoint, 28) : t("未选择")}</strong></div>
              <div><span>{t("精度 / 量化")}</span><strong>{String(creative.precision || "int4").toUpperCase()} · {creative.quant || t("自动")}</strong></div>
              <div><span>{t("步数 / 采样器")}</span><strong>{creative.mode === "image" ? `${effectiveStepCount} ${t("步")} · ${effectiveStepCount === 6 ? t("PDD 默认") : t("自定义调度")}` : `${effectiveStepCount} ${t("步")} · ${creative.sampler}`}</strong></div>
              <div><span>CFG / SEED</span><strong>{creative.cfg} · {Number(creative.seed) === -1 ? t("随机") : creative.seed}</strong></div>
              <div><span>{t("音频 / Spark")}</span><strong>{t(AUDIO_LABELS[creative.audio] || creative.audio)} · {creative.spark ? t("开") : t("关")}</strong></div>
              <div><span>{t("文本编码器")}</span><strong title={creative.textEncoder}>{creative.textEncoder ? shortName(creative.textEncoder, 28) : t("自动匹配")}</strong></div>
              <div><span>{t("分辨率")}</span><strong>{resolution.width} × {resolution.height}</strong></div>
              <div><span>{t("时长 / 帧数")}</span><strong>{creative.mode === "image" ? t("单张 PNG") : `${(alignedFrames / 24).toFixed(2)} ${t("秒")} · ${alignedFrames} ${t("帧")}`}</strong></div>
              {creative.chainedUpscale?.enabled ? (
                <div><span>{t("两阶段超分")}</span><strong title={creative.chainedUpscale.upscaler}>{t("生成后")} {creative.chainedUpscale.upscaler ? shortName(creative.chainedUpscale.upscaler, 24) : t("未选择")} · x{creative.chainedUpscale.scale || "2"}</strong></div>
              ) : null}
              {creative.storyboardEnabled ? (
                <div><span>{t("故事板")}</span><strong>{creative.storyboard.length} {t("镜")} · {storyboardSeconds(creative.storyboard).toFixed(2)} {t("秒")}</strong></div>
              ) : null}
              {creative.extendClip ? (
                <div><span>{t("视频续写")}</span><strong title={creative.extendClip}>{creative.extendClipName || basename(creative.extendClip)}</strong></div>
              ) : null}
              {showDub && creative.dub ? (
                <div><span>{t("配音源")}</span><strong title={creative.dub}>{creative.dubName || basename(creative.dub)}</strong></div>
              ) : null}
              {showCharacter && creative.refmods.trim() ? (
                <div><span>RefMod</span><strong title={creative.refmods}>{creative.refmods}</strong></div>
              ) : null}
              <div className="summary-wide">
                <span>LoRA{selectedLoraList.length ? ` · ${selectedLoraList.length} ${t("个")}` : ""}</span>
                <strong title={selectedLoraList.map((item) => item.name).join("、")}>
                  {selectedLoraList.length
                    ? selectedLoraList.map((item) => `${shortName(item.name, 24)}${item.modifier ? `（${item.modifier}）` : ""}`).join("、")
                    : t("未启用")}
                </strong>
              </div>
            </div>
            )}

            {!showUpscale && (
            <PreflightPanel
              creative={creative}
              refs={refs}
              firstFrame={firstFrame}
              lastFrame={lastFrame}
              settings={settings}
              system={system}
              models={models}
              refmods={refmods}
              modelReadiness={modelReadiness}
              invalidModels={invalidModels}
              resolution={resolution}
              alignedFrames={alignedFrames}
              onOpenSettings={onOpenSettings}
              onRamAutoCleanChange={onRamAutoCleanChange}
              previewMeta={previewMeta}
              precheck={precheck}
              onApplyFix={onApplyFix}
              loading={loading}
            />
            )}
            {showUpscale && (
              <div className="preflight-card" data-state={
                !creative.upscaleSource || !creative.upscaler ? "error" : "ok"
              }>
                <div className="preflight-head">
                  <div><span className="eyebrow">PRE-FLIGHT</span><h2>{t("超分前检查")}</h2></div>
                  <span className="preflight-badge">
                    {!creative.upscaleSource || !creative.upscaler ? t("需要补充") : t("可以超分")}
                  </span>
                </div>
                <div className="preflight-list">
                  <div className={`preflight-item ${creative.upscaleSource ? "ok" : "error"}`} data-preflight-error={creative.upscaleSource ? undefined : "true"}>
                    <span className="preflight-icon" aria-hidden="true">{creative.upscaleSource ? "✓" : "×"}</span>
                    <span className="preflight-text">
                      {creative.upscaleSource ? `${t("源文件")}：${creative.upscaleSourceName || basename(creative.upscaleSource)}` : t("尚未上传源图片或视频。")}
                    </span>
                  </div>
                  <div className={`preflight-item ${creative.upscaler ? "ok" : "error"}`} data-preflight-error={creative.upscaler ? undefined : "true"}>
                    <span className="preflight-icon" aria-hidden="true">{creative.upscaler ? "✓" : "×"}</span>
                    <span className="preflight-text">
                      {creative.upscaler ? `${t("超分模型")}：${creative.upscaler}` : t("尚未选择超分模型或别名。")}
                    </span>
                  </div>
                  <div className="preflight-item warning">
                    <span className="preflight-icon" aria-hidden="true">!</span>
                    <span className="preflight-text">
                      {t("独立超分不会使用提示词、checkpoint、LoRA、步数或 CFG；视频会保留原 FPS 与音轨。")}
                    </span>
                  </div>
                  {(precheck?.conflicts || []).map((conflict, index) => (
                    <div key={`${index}-${conflict.code}`} className={`preflight-item ${conflict.severity === "error" ? "error" : "warning"}`} data-preflight-error={conflict.severity === "error" ? "true" : undefined}>
                      <span className="preflight-icon" aria-hidden="true">{conflict.severity === "error" ? "×" : "!"}</span>
                      <span className="preflight-text">{t(conflict.message)}</span>
                      {conflict.fix_label && conflict.fix_patch ? (
                        <button type="button" className="mini-button" onClick={() => onApplyFix?.(conflict)}>{t(conflict.fix_label)}</button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {previewMeta?.effective && Object.keys(previewMeta.effective).length ? (
              <div className="preview-effective">
                <div className="summary-section-head">
                  <div><span className="eyebrow">EFFECTIVE</span><h2>{t("服务端生效值")}</h2></div>
                  <span>{previewMeta.readiness?.ready === false ? t("尚未就绪") : t("与执行同源")}</span>
                </div>
                <div className="preflight-estimate">
                  {previewMeta.effective.mode === "upscale" ? (
                    <>
                      <div><span>{t("源文件")}</span><strong title={previewMeta.effective.source_name}>{previewMeta.effective.source_name || "—"}</strong></div>
                      <div><span>{t("超分模型")}</span><strong title={previewMeta.effective.upscaler}>{previewMeta.effective.upscaler || "—"}</strong></div>
                      <div><span>{t("输出格式")}</span><strong>{previewMeta.effective.source_kind || "—"} · {previewMeta.effective.output_extension || "—"}</strong></div>
                      <div><span>{t("长视频分块")}</span><strong>{previewMeta.effective.chunk_enabled === false ? t("已关闭") : t(">{a} 秒按 {b} 秒分块", { a: previewMeta.effective.chunk_threshold ?? 45, b: previewMeta.effective.chunk_seconds ?? 30 })}</strong></div>
                    </>
                  ) : (
                    <>
                      <div><span>{t("主模型")}</span><strong title={previewMeta.effective.checkpoint}>{previewMeta.effective.checkpoint || t("未指定")}</strong></div>
                      <div><span>{t("尺寸 / 帧数")}</span><strong>{previewMeta.effective.width} × {previewMeta.effective.height} · {previewMeta.effective.frames} {t("帧")}</strong></div>
                      <div><span>{t("步数 / 采样器")}</span><strong>{previewMeta.effective.steps} · {previewMeta.effective.sampler || "—"}{previewMeta.effective.auto_schedule ? ` · ${t("自动调度")}` : ""}</strong></div>
                      <div><span>CFG / SEED</span><strong>{previewMeta.effective.cfg} · {Number(previewMeta.effective.seed) === -1 ? t("随机") : previewMeta.effective.seed}</strong></div>
                      <div><span>{t("量化")}</span><strong>{previewMeta.effective.quant?.length ? previewMeta.effective.quant.join(" ") : t("默认")}</strong></div>
                      <div><span>{t("音频 / Spark")}</span><strong>{previewMeta.effective.audio || "—"} · {previewMeta.effective.spark ? t("开") : t("关")}</strong></div>
                      <div><span>LoRA</span><strong title={previewMeta.effective.loras?.length ? previewMeta.effective.loras.map((item) => `${item.name}${item.modifier ? `（${item.modifier}）` : ""} ×${item.strength}`).join("、") : t("未启用")}>{previewMeta.effective.loras?.length ? previewMeta.effective.loras.map((item) => `${item.name}${item.modifier ? `（${item.modifier}）` : ""} ×${item.strength}`).join("、") : t("未启用")}</strong></div>
                      <div><span>{t("超分")}</span><strong title={previewMeta.effective.upscaler || previewMeta.effective.latent_upscaler || t("关闭")}>{previewMeta.effective.upscaler || previewMeta.effective.latent_upscaler || t("关闭")}</strong></div>
                      {previewMeta.effective.color_match ? (
                        <div><span>{t("色彩匹配")}</span><strong>{previewMeta.effective.color_match}</strong></div>
                      ) : null}
                      {previewMeta.effective.audio_file ? (
                        <div><span>{t("自定义音频")}</span><strong title={previewMeta.effective.audio_file}>{String(previewMeta.effective.audio_file).split(/[\\/]/).pop()}</strong></div>
                      ) : null}
                      {previewMeta.effective.latent_upscaler_meta?.enabled ? (
                        <div>
                          <span>{t("潜空间超分配置")}</span>
                          <strong>
                            {previewMeta.effective.latent_upscaler_meta.mode}
                            {previewMeta.effective.latent_upscaler_meta.mode === "split"
                              ? ` · ${previewMeta.effective.latent_upscaler_meta.s1}+${previewMeta.effective.latent_upscaler_meta.s2} ${t("步")}`
                              : previewMeta.effective.latent_upscaler_meta.mode === "refine"
                                ? ` · denoise ${previewMeta.effective.latent_upscaler_meta.denoise}`
                                : ` · x${previewMeta.effective.latent_upscaler_meta.scale}`}
                            {previewMeta.effective.latent_upscaler_meta.size
                              ? ` · ${previewMeta.effective.latent_upscaler_meta.size}`
                              : ""}
                          </strong>
                        </div>
                      ) : null}
                      {previewMeta.effective.dual_pass?.active ? (
                        <div>
                          <span>
                            {previewMeta.effective.dual_pass.preview
                              ? t("一采二采（预览后精修）")
                              : t("双采接力")}
                          </span>
                          <strong>
                            {t("切分")} {previewMeta.effective.dual_pass.split_step}/{previewMeta.effective.dual_pass.total_steps} {t("步")}
                            {" · "}{previewMeta.effective.dual_pass.sampler || t("继承一采采样器")}
                            {" · Spark "}{previewMeta.effective.dual_pass.spark_mode || t("继承")}
                            {previewMeta.effective.dual_pass.lora
                              ? ` · LoRA ${previewMeta.effective.dual_pass.lora}`
                              : ""}
                          </strong>
                        </div>
                      ) : null}
                      {previewMeta.effective.window_count > 1 ? (
                        <div><span>{t("分窗")}</span><strong>{previewMeta.effective.window_count} {t("窗")} · {previewMeta.effective.window_frames} {t("帧")} / {t("重叠")} {previewMeta.effective.window_overlap}</strong></div>
                      ) : null}
                      {previewMeta.effective.chained_upscale ? (
                        <div><span>{t("两阶段超分")}</span><strong>{previewMeta.effective.chained_upscale.upscaler} · x{previewMeta.effective.chained_upscale.scale}</strong></div>
                      ) : null}
                    </>
                  )}
                </div>
                {(previewMeta.readiness?.reasons || []).map((reason, index) => (
                  <div className="command-state error" key={`ready-${index}`}>{reason}</div>
                ))}
                {(previewMeta.ignoredFields || []).length ? (
                  <div className="command-state warning">{t("已忽略未知字段：{fields}", { fields: previewMeta.ignoredFields.join("、") })}</div>
                ) : null}
                {previewActionable.length ? (
                  <div className="preflight-list">
                    {previewActionable
                      .map((conflict, index) => (
                        <div
                          key={`preview-fix-${index}-${conflict.code}`}
                          className={`preflight-item ${conflict.severity === "error" ? "error" : "warning"}`}
                        >
                          <span className="preflight-icon">{conflict.severity === "error" ? "×" : "!"}</span>
                          <span className="preflight-text">{t(conflict.message)}</span>
                          <button
                            type="button"
                            className="mini-button"
                            onClick={() => onApplyFix?.(conflict)}
                          >
                            {t(conflict.fix_label)}
                          </button>
                        </div>
                      ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <details className="command-block final-command-block">
              <summary>
                <span>{t("完整 CLI 命令 · 展开查看（与服务端同源）")}</span>
                <button
                  type="button"
                  className="mini-button copy-button"
                  disabled={!preview || previewMeta?.loading}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!navigator.clipboard) {
                      toast(t("当前浏览器不支持自动复制，请手动选择命令。"), "warning");
                      return;
                    }
                    navigator.clipboard.writeText(preview)
                      .then(() => toast(t("已复制到剪贴板")))
                      .catch((error) => toast(t("复制失败：{error}", { error: error.message }), "error"));
                  }}
                >
                  {t("复制")}
                </button>
              </summary>
              {previewMeta?.loading && <div className="command-state">{t("正在编译服务端命令…")}</div>}
              {previewMeta?.error && <div className="command-state error">{previewMeta.error}</div>}
              {(previewMeta?.warnings || []).map((warning, index) => (
                <div className="command-state warning" key={`${index}-${warning}`}>{warning}</div>
              ))}
              {previewMeta?.chainedStage?.command ? (
                <div className="command-state">{t("第二阶段超分")}：<code>{previewMeta.chainedStage.command}</code></div>
              ) : null}
              {previewMeta?.chainedStage?.error ? (
                <div className="command-state error">{t("第二阶段超分")}：{previewMeta.chainedStage.error}</div>
              ) : null}
              <pre>{preview || t("参数通过校验后将在这里显示与后端完全一致的命令。")}</pre>
            </details>
          </div>
    </>
  );
}
