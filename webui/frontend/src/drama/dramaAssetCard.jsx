// Character/scene asset card

import { useId } from "react";

import { useI18n } from "../i18n/i18n.jsx";

import { Select } from "../ui/Select.jsx";

import { assetName, statusText, statusTone } from "./dramaUtils.js";

export function AssetCard({
  kind, asset, refmods, busy, progress, onChange, onDelete, onUpload, onGenerate, onPreview,
  onSelectLibrary,
}) {
  const { t } = useI18n();
  const uploadInputId = useId();
  const isCharacter = kind === "character";
  const label = assetName(kind);
  const progressStatus = progress?.status || "";
  const progressPercent = !progress
    ? 0
    : progressStatus === "completed"
      ? 100
      : Math.max(0, Math.min(100, Math.round(Number(progress.progress) || 0)));
  const progressTone = ["failed", "canceled", "interrupted"].includes(progressStatus)
    ? "is-error"
    : progressStatus === "completed"
      ? "is-complete"
      : "is-active";
  const progressLabel = progressStatus === "completed"
    ? "生成完成"
    : progressStatus === "failed"
      ? "生成失败"
      : progressStatus === "canceled"
        ? "已取消"
        : progressStatus === "interrupted"
          ? "已中断"
          : progressStatus === "queued"
            ? "排队中"
            : progressStatus === "submitting"
              ? "提交中"
              : progressPercent >= 96
                ? "正在收尾"
                : "生成中";
  const validRefmods = (Array.isArray(refmods) ? refmods : []).filter((item) => item.valid);
  const currentRefmod = String(asset.refmod || "").trim();
  const refmodKnown = !currentRefmod || validRefmods.some((item) => item.name === currentRefmod);
  return (
    <article className="drama-asset-card">
      <div className="drama-asset-preview">
        {asset.ref_url ? (
          <button
            type="button"
            className="drama-asset-image-button"
            onClick={() => onPreview?.({ asset, kind })}
            aria-label={`预览${asset.name}${label}参考图`}
          >
            <img src={asset.ref_url} alt={asset.name} loading="lazy" />
            <span className="drama-asset-preview-hint" aria-hidden="true">点击放大预览</span>
          </button>
        ) : (
          <div className="drama-asset-placeholder">
            <span>{isCharacter ? "◉" : "▧"}</span>
            <strong>{asset.status === "generating" ? "形象生成中" : `尚未设置${label}参考图`}</strong>
            <small>{isCharacter ? "可上传定妆照，也可直接生成形象图" : "可上传场景图，也可直接生成概念图"}</small>
          </div>
        )}
        <div className="drama-asset-badges">
          <span className={`drama-status ${statusTone(asset.status)}`}>{statusText(asset.status)}</span>
          {isCharacter && asset.refmod ? <span className="drama-status refmod">RefMod</span> : null}
          {asset.ref_path ? <span className="drama-status ok">已就绪</span> : <span className="drama-status">缺参考</span>}
        </div>
      </div>

      {progress ? (
        <div className={`drama-asset-progress ${progressTone}`}>
          <div className="drama-asset-progress-copy">
            <span>{progressLabel}</span>
            <strong>{progressPercent}%</strong>
          </div>
          <div
            className="drama-asset-progress-track"
            role="progressbar"
            aria-label={`${asset.name}${label}参考图生成进度`}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={progressPercent}
          >
            <span style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      ) : null}

      <div className="drama-asset-body">
        <div className="drama-asset-title">
          <input
            value={asset.name}
            aria-label={`${label}名称`}
            onChange={(event) => onChange({ name: event.target.value })}
          />
          <button type="button" className="icon-button danger-text" onClick={onDelete} title={`删除${label}`}>✕</button>
        </div>
        <textarea
          rows="3"
          value={asset.description || ""}
          placeholder={isCharacter ? "身份、性格、年龄、服装与关键道具…" : "空间结构、时间、陈设、天气与氛围…"}
          onChange={(event) => onChange({ description: event.target.value })}
        />
        {isCharacter ? (
          <textarea
            rows="2"
            value={asset.appearance || ""}
            placeholder="固定外观：脸型、发型、身形、服装颜色与材质…"
            onChange={(event) => onChange({ appearance: event.target.value })}
          />
        ) : null}
        <input
          value={asset.style || ""}
          placeholder={isCharacter ? "造型风格（可选）" : "影像风格（可选）"}
          onChange={(event) => onChange({ style: event.target.value })}
        />
        {isCharacter ? (
          <Select
            className="drama-refmod-select"
            value={currentRefmod}
            onChange={(event) => onChange({ refmod: event.target.value })}
            aria-label={t("已烘焙 RefMod（可选）")}
          >
            <option value="">不使用 RefMod（可选）</option>
            {!refmodKnown && <option value={currentRefmod}>{currentRefmod}（自定义）</option>}
            {validRefmods.map((item) => (
              <option key={item.name} value={item.name} title={item.name}>{item.label || item.name}</option>
            ))}
          </Select>
        ) : null}
        <div className="drama-asset-actions">
          <label className={`mini-button${busy ? " disabled" : ""}`} htmlFor={uploadInputId}>
            上传图片
            <input
              type="file"
              accept="image/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={uploadInputId} />
          </label>
          <button
            type="button"
            className="mini-button"
            onClick={onSelectLibrary}
            title={`从作品库选择${label}参考图`}
          >
            作品库
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            disabled={busy || asset.status === "generating"}
            onClick={onGenerate}
          >
            {asset.status === "generating"
              ? `生成中${progress ? ` ${progressPercent}%` : "…"}`
              : `生成${label}图`}
          </button>
        </div>
      </div>
    </article>
  );
}
