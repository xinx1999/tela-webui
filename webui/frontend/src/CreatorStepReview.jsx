import React from "react";
import { RecipeManager } from "./RecipeManager.jsx";
import { basename, shortName, toast } from "./api.js";
import { AUDIO_LABELS, PreflightPanel } from "./creatorParts.jsx";
import { storyboardSeconds } from "./storyboard.js";

export function CreatorStepReview({ activeWorkflow, alignedFrames, creative, effectiveStepCount, firstFrame, invalidModels, lastFrame, loading, loras, modelReadiness, models, onApplyFix, onApplyRecipe, onDeleteRecipe, onImportRecipes, onOpenSettings, onRamAutoCleanChange, onSaveRecipe, precheck, preview, previewMeta, recipes, refmods, refs, resolution, selectedLoraList, settings, showCharacter, showDub, showUpscale, system }) {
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
              <div><span className="eyebrow">FINAL CHECK</span><h2>最终参数摘要</h2></div>
              <span>提交前请再确认一次</span>
            </div>
            {showUpscale ? (
              <div className="wizard-summary">
                <div><span>工作流</span><strong>独立超分</strong></div>
                <div><span>超分模型</span><strong title={creative.upscaler}>{creative.upscaler ? shortName(creative.upscaler) : "未选择"}</strong></div>
                <div><span>源文件</span><strong title={creative.upscaleSource}>{creative.upscaleSourceName || basename(creative.upscaleSource || "") || "未选择"}</strong></div>
                <div><span>输出</span><strong>{creative.upscaleSourceKind === "video" ? "MP4 · 原 FPS / 音轨" : "图片 · 原格式"}</strong></div>
                <div><span>倍数 / 量化</span><strong>x{creative.upscaleScale || "2"} · {creative.upscaleQuant || "auto"}</strong></div>
                {creative.upscaleSourceKind === "video" && /relayvsr/i.test(creative.upscaler || "") ? (
                  <div><span>长视频分块</span><strong>{creative.upscaleChunkEnabled === false ? "已关闭" : `>${creative.upscaleChunkThreshold || 45} 秒按 ${creative.upscaleChunkSeconds || 30} 秒分块`}</strong></div>
                ) : null}
                <div className="summary-wide">
                  <span>说明</span>
                  <strong>独立超分不加载 DiT 主模型，不需要提示词、采样步数或 CFG。</strong>
                </div>
              </div>
            ) : (
            <div className="wizard-summary">
              <div><span>工作流</span><strong>{activeWorkflow.title}</strong></div>
              <div><span>主模型</span><strong title={creative.checkpoint}>{creative.checkpoint ? shortName(creative.checkpoint, 28) : "未选择"}</strong></div>
              <div><span>精度 / 量化</span><strong>{String(creative.precision || "int4").toUpperCase()} · {creative.quant || "自动"}</strong></div>
              <div><span>步数 / 采样器</span><strong>{creative.mode === "image" ? `${effectiveStepCount} 步 · ${effectiveStepCount === 6 ? "PDD 默认" : "自定义调度"}` : `${effectiveStepCount} 步 · ${creative.sampler}`}</strong></div>
              <div><span>CFG / SEED</span><strong>{creative.cfg} · {Number(creative.seed) === -1 ? "随机" : creative.seed}</strong></div>
              <div><span>音频 / Spark</span><strong>{AUDIO_LABELS[creative.audio] || creative.audio} · {creative.spark ? "开" : "关"}</strong></div>
              <div><span>文本编码器</span><strong title={creative.textEncoder}>{creative.textEncoder ? shortName(creative.textEncoder, 28) : "自动匹配"}</strong></div>
              <div><span>分辨率</span><strong>{resolution.width} × {resolution.height}</strong></div>
              <div><span>时长 / 帧数</span><strong>{creative.mode === "image" ? "单张 PNG" : `${(alignedFrames / 24).toFixed(2)} 秒 · ${alignedFrames} 帧`}</strong></div>
              {creative.chainedUpscale?.enabled ? (
                <div><span>两阶段超分</span><strong title={creative.chainedUpscale.upscaler}>生成后 {creative.chainedUpscale.upscaler ? shortName(creative.chainedUpscale.upscaler, 24) : "未选择"} · x{creative.chainedUpscale.scale || "2"}</strong></div>
              ) : null}
              {creative.storyboardEnabled ? (
                <div><span>故事板</span><strong>{creative.storyboard.length} 镜 · {storyboardSeconds(creative.storyboard).toFixed(2)} 秒</strong></div>
              ) : null}
              {creative.extendClip ? (
                <div><span>视频续写</span><strong title={creative.extendClip}>{creative.extendClipName || basename(creative.extendClip)}</strong></div>
              ) : null}
              {showDub && creative.dub ? (
                <div><span>配音源</span><strong title={creative.dub}>{creative.dubName || basename(creative.dub)}</strong></div>
              ) : null}
              {showCharacter && creative.refmods.trim() ? (
                <div><span>RefMod</span><strong title={creative.refmods}>{creative.refmods}</strong></div>
              ) : null}
              <div className="summary-wide">
                <span>LoRA{selectedLoraList.length ? ` · ${selectedLoraList.length} 个` : ""}</span>
                <strong title={selectedLoraList.map((item) => item.name).join("、")}>
                  {selectedLoraList.length
                    ? selectedLoraList.map((item) => `${shortName(item.name, 24)}${item.modifier ? `（${item.modifier}）` : ""}`).join("、")
                    : "未启用"}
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
                  <div><span className="eyebrow">PRE-FLIGHT</span><h2>超分前检查</h2></div>
                  <span className="preflight-badge">
                    {!creative.upscaleSource || !creative.upscaler ? "需要补充" : "可以超分"}
                  </span>
                </div>
                <div className="preflight-list">
                  <div className={`preflight-item ${creative.upscaleSource ? "ok" : "error"}`}>
                    <span className="preflight-icon">{creative.upscaleSource ? "✓" : "×"}</span>
                    <span className="preflight-text">
                      {creative.upscaleSource ? `源文件：${creative.upscaleSourceName || basename(creative.upscaleSource)}` : "尚未上传源图片或视频。"}
                    </span>
                  </div>
                  <div className={`preflight-item ${creative.upscaler ? "ok" : "error"}`}>
                    <span className="preflight-icon">{creative.upscaler ? "✓" : "×"}</span>
                    <span className="preflight-text">
                      {creative.upscaler ? `超分模型：${creative.upscaler}` : "尚未选择超分模型或别名。"}
                    </span>
                  </div>
                  <div className="preflight-item warning">
                    <span className="preflight-icon">!</span>
                    <span className="preflight-text">
                      独立超分不会使用提示词、checkpoint、LoRA、步数或 CFG；视频会保留原 FPS 与音轨。
                    </span>
                  </div>
                  {(precheck?.conflicts || []).map((conflict, index) => (
                    <div key={`${index}-${conflict.code}`} className={`preflight-item ${conflict.severity === "error" ? "error" : "warning"}`}>
                      <span className="preflight-icon">{conflict.severity === "error" ? "×" : "!"}</span>
                      <span className="preflight-text">{conflict.message}</span>
                      {conflict.fix_label && conflict.fix_patch ? (
                        <button type="button" className="mini-button" onClick={() => onApplyFix?.(conflict)}>{conflict.fix_label}</button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {previewMeta?.effective && Object.keys(previewMeta.effective).length ? (
              <div className="preview-effective">
                <div className="summary-section-head">
                  <div><span className="eyebrow">EFFECTIVE</span><h2>服务端生效值</h2></div>
                  <span>{previewMeta.readiness?.ready === false ? "尚未就绪" : "与执行同源"}</span>
                </div>
                <div className="preflight-estimate">
                  {previewMeta.effective.mode === "upscale" ? (
                    <>
                      <div><span>源文件</span><strong title={previewMeta.effective.source_name}>{previewMeta.effective.source_name || "—"}</strong></div>
                      <div><span>超分模型</span><strong title={previewMeta.effective.upscaler}>{previewMeta.effective.upscaler || "—"}</strong></div>
                      <div><span>输出格式</span><strong>{previewMeta.effective.source_kind || "—"} · {previewMeta.effective.output_extension || "—"}</strong></div>
                      <div><span>长视频分块</span><strong>{previewMeta.effective.chunk_enabled === false ? "已关闭" : `>${previewMeta.effective.chunk_threshold ?? 45} 秒按 ${previewMeta.effective.chunk_seconds ?? 30} 秒分块`}</strong></div>
                    </>
                  ) : (
                    <>
                      <div><span>主模型</span><strong title={previewMeta.effective.checkpoint}>{previewMeta.effective.checkpoint || "未指定"}</strong></div>
                      <div><span>尺寸 / 帧数</span><strong>{previewMeta.effective.width} × {previewMeta.effective.height} · {previewMeta.effective.frames} 帧</strong></div>
                      <div><span>步数 / 采样器</span><strong>{previewMeta.effective.steps} · {previewMeta.effective.sampler || "—"}{previewMeta.effective.auto_schedule ? " · 自动调度" : ""}</strong></div>
                      <div><span>CFG / SEED</span><strong>{previewMeta.effective.cfg} · {Number(previewMeta.effective.seed) === -1 ? "随机" : previewMeta.effective.seed}</strong></div>
                      <div><span>量化</span><strong>{previewMeta.effective.quant?.length ? previewMeta.effective.quant.join(" ") : "默认"}</strong></div>
                      <div><span>音频 / Spark</span><strong>{previewMeta.effective.audio || "—"} · {previewMeta.effective.spark ? "开" : "关"}</strong></div>
                      <div><span>LoRA</span><strong title={previewMeta.effective.loras?.length ? previewMeta.effective.loras.map((item) => `${item.name}${item.modifier ? `（${item.modifier}）` : ""} ×${item.strength}`).join("、") : "未启用"}>{previewMeta.effective.loras?.length ? previewMeta.effective.loras.map((item) => `${item.name}${item.modifier ? `（${item.modifier}）` : ""} ×${item.strength}`).join("、") : "未启用"}</strong></div>
                      <div><span>超分</span><strong title={previewMeta.effective.upscaler || previewMeta.effective.latent_upscaler || "关闭"}>{previewMeta.effective.upscaler || previewMeta.effective.latent_upscaler || "关闭"}</strong></div>
                      {previewMeta.effective.color_match ? (
                        <div><span>色彩匹配</span><strong>{previewMeta.effective.color_match}</strong></div>
                      ) : null}
                      {previewMeta.effective.audio_file ? (
                        <div><span>自定义音频</span><strong title={previewMeta.effective.audio_file}>{String(previewMeta.effective.audio_file).split(/[\\/]/).pop()}</strong></div>
                      ) : null}
                      {previewMeta.effective.latent_upscaler_meta?.enabled ? (
                        <div>
                          <span>潜空间超分配置</span>
                          <strong>
                            {previewMeta.effective.latent_upscaler_meta.mode}
                            {previewMeta.effective.latent_upscaler_meta.mode === "split"
                              ? ` · ${previewMeta.effective.latent_upscaler_meta.s1}+${previewMeta.effective.latent_upscaler_meta.s2} 步`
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
                          <span>双采接力</span>
                          <strong>
                            切分 {previewMeta.effective.dual_pass.split_step}/{previewMeta.effective.dual_pass.total_steps} 步
                            {" · "}{previewMeta.effective.dual_pass.sampler || "继承一采采样器"}
                            {" · Spark "}{previewMeta.effective.dual_pass.spark_mode || "继承"}
                            {previewMeta.effective.dual_pass.lora
                              ? ` · LoRA ${previewMeta.effective.dual_pass.lora}`
                              : ""}
                          </strong>
                        </div>
                      ) : null}
                      {previewMeta.effective.window_count > 1 ? (
                        <div><span>分窗</span><strong>{previewMeta.effective.window_count} 窗 · {previewMeta.effective.window_frames} 帧 / 重叠 {previewMeta.effective.window_overlap}</strong></div>
                      ) : null}
                      {previewMeta.effective.chained_upscale ? (
                        <div><span>两阶段超分</span><strong>{previewMeta.effective.chained_upscale.upscaler} · x{previewMeta.effective.chained_upscale.scale}</strong></div>
                      ) : null}
                    </>
                  )}
                </div>
                {(previewMeta.readiness?.reasons || []).map((reason, index) => (
                  <div className="command-state error" key={`ready-${index}`}>{reason}</div>
                ))}
                {(previewMeta.ignoredFields || []).length ? (
                  <div className="command-state warning">已忽略未知字段：{previewMeta.ignoredFields.join("、")}</div>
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
                          <span className="preflight-text">{conflict.message}</span>
                          <button
                            type="button"
                            className="mini-button"
                            onClick={() => onApplyFix?.(conflict)}
                          >
                            {conflict.fix_label}
                          </button>
                        </div>
                      ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <details className="command-block final-command-block">
              <summary>
                <span>完整 CLI 命令 · 展开查看（与服务端同源）</span>
                <button
                  type="button"
                  className="mini-button copy-button"
                  disabled={!preview || previewMeta?.loading}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!navigator.clipboard) {
                      toast("当前浏览器不支持自动复制，请手动选择命令。", "warning");
                      return;
                    }
                    navigator.clipboard.writeText(preview)
                      .then(() => toast("已复制到剪贴板"))
                      .catch((error) => toast(`复制失败：${error.message}`, "error"));
                  }}
                >
                  复制
                </button>
              </summary>
              {previewMeta?.loading && <div className="command-state">正在编译服务端命令…</div>}
              {previewMeta?.error && <div className="command-state error">{previewMeta.error}</div>}
              {(previewMeta?.warnings || []).map((warning, index) => (
                <div className="command-state warning" key={`${index}-${warning}`}>{warning}</div>
              ))}
              {previewMeta?.chainedStage?.command ? (
                <div className="command-state">第二阶段超分：<code>{previewMeta.chainedStage.command}</code></div>
              ) : null}
              {previewMeta?.chainedStage?.error ? (
                <div className="command-state error">第二阶段超分：{previewMeta.chainedStage.error}</div>
              ) : null}
              <pre>{preview || "参数通过校验后将在这里显示与后端完全一致的命令。"}</pre>
            </details>
          </div>
    </>
  );
}
