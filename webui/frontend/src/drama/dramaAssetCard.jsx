// Character/scene asset card

import { useId } from "react";

import { useI18n } from "../i18n/i18n.jsx";

import { Select } from "../ui/Select.jsx";

import { DRAMA_REF_VIEWS } from "./dramaPayloads.js";

import { assetName, statusText, statusTone } from "./dramaUtils.js";

export function AssetCard({
  kind, asset, refmods, busy, progress, onChange, onDelete, onUpload, onGenerate, onPreview,
  onSelectLibrary,
}) {
  const { t } = useI18n();
  const uploadInputId = useId();
  const isCharacter = kind === "character";
  const label = t(assetName(kind));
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
    ? t("生成完成")
    : progressStatus === "failed"
      ? t("生成失败")
      : progressStatus === "canceled"
        ? t("已取消")
        : progressStatus === "interrupted"
          ? t("已中断")
          : progressStatus === "queued"
            ? t("排队中")
            : progressStatus === "submitting"
              ? t("提交中")
              : progressPercent >= 96
                ? t("正在收尾")
                : t("生成中");
  const validRefmods = (Array.isArray(refmods) ? refmods : []).filter((item) => item.valid);
  const currentRefmod = String(asset.refmod || "").trim();
  const refmodKnown = !currentRefmod || validRefmods.some((item) => item.name === currentRefmod);
  return (
    <article className={`drama-asset-card${isCharacter ? " is-character" : ""}`}>
      <div className="drama-asset-preview">
        {asset.ref_url ? (
          <button
            type="button"
            className="drama-asset-image-button"
            onClick={() => onPreview?.({ asset, kind })}
            aria-label={t("预览{name}{label}参考图", { name: asset.name, label })}
          >
            <img src={asset.ref_url} alt={asset.name} loading="lazy" />
            <span className="drama-asset-preview-hint" aria-hidden="true">{t("点击放大预览")}</span>
          </button>
        ) : (
          <div className="drama-asset-placeholder">
            <span>{isCharacter ? "◉" : "▧"}</span>
            <strong>{asset.status === "generating" ? t("形象生成中") : t("尚未设置{label}参考图", { label })}</strong>
            <small>{isCharacter ? t("可上传定妆照，也可直接生成形象图") : t("可上传场景图，也可直接生成概念图")}</small>
          </div>
        )}
        <div className="drama-asset-badges">
          <span className={`drama-status ${statusTone(asset.status)}`}>{t(statusText(asset.status))}</span>
          {isCharacter && asset.refmod ? <span className="drama-status refmod">RefMod</span> : null}
          {asset.ref_path ? <span className="drama-status ok">{t("已就绪")}</span> : <span className="drama-status">{t("缺参考")}</span>}
        </div>
      </div>

      {isCharacter ? (
        <div className="drama-asset-views" aria-label={t("角色三视图参考")}>
          {DRAMA_REF_VIEWS.map((view) => {
            const item = asset.ref_views?.[view.id];
            return (
              <div className={`drama-asset-view${item?.url ? " ready" : ""}`} key={view.id} title={view.label}>
                {item?.url ? <img src={item.url} alt={view.label} loading="lazy" /> : <span>{view.label}</span>}
              </div>
            );
          })}
        </div>
      ) : null}

      {progress ? (
        <div className={`drama-asset-progress ${progressTone}`}>
          <div className="drama-asset-progress-copy">
            <span>{progressLabel}</span>
            <strong>{progressPercent}%</strong>
          </div>
          <div
            className="drama-asset-progress-track"
            role="progressbar"
            aria-label={t("{name}{label}参考图生成进度", { name: asset.name, label })}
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
            aria-label={t("{label}名称", { label })}
            onChange={(event) => onChange({ name: event.target.value })}
          />
          <button type="button" className="icon-button danger-text" onClick={onDelete} title={t("删除{label}", { label })}>✕</button>
        </div>
        <textarea
          rows="3"
          value={asset.description || ""}
          placeholder={isCharacter ? t("身份、性格、年龄、服装与关键道具…") : t("空间结构、时间、陈设、天气与氛围…")}
          onChange={(event) => onChange({ description: event.target.value })}
        />
        {isCharacter ? (
          <>
            <textarea
              rows="2"
              value={asset.appearance || ""}
              placeholder={t("固定外观：脸型、发型、身形、服装颜色与材质…")}
              onChange={(event) => onChange({ appearance: event.target.value })}
            />
            <input
              value={asset.wardrobe || ""}
              aria-label={t("当前造型")}
              placeholder={t("当前造型（如：浅灰风衣；改动即视作换装重起锚）")}
              onChange={(event) => onChange({ wardrobe: event.target.value })}
            />
            <textarea
              rows="2"
              value={asset.lock_fields || ""}
              aria-label={t("禁改项")}
              placeholder={t("禁改项（每镜必须完全一致）：如左耳银耳钉、右膝绷带、黑色长直发…")}
              onChange={(event) => onChange({ lock_fields: event.target.value })}
            />
            <textarea
              rows="2"
              value={asset.flex_fields || ""}
              aria-label={t("可变项")}
              placeholder={t("可变项（允许随剧情变化）：如表情、手势、发丝散落程度…")}
              onChange={(event) => onChange({ flex_fields: event.target.value })}
            />
          </>
        ) : null}
        <input
          value={asset.style || ""}
          placeholder={isCharacter ? t("造型风格（可选）") : t("影像风格（可选）")}
          onChange={(event) => onChange({ style: event.target.value })}
        />
        {isCharacter ? (
          <Select
            className="drama-refmod-select"
            value={currentRefmod}
            onChange={(event) => onChange({ refmod: event.target.value })}
            aria-label={t("已烘焙 RefMod（可选）")}
          >
            <option value="">{t("不使用 RefMod（可选）")}</option>
            {!refmodKnown && <option value={currentRefmod}>{t("{name}（自定义）", { name: currentRefmod })}</option>}
            {validRefmods.map((item) => (
              <option key={item.name} value={item.name} title={item.name}>{item.label || item.name}</option>
            ))}
          </Select>
        ) : null}
        <div className="drama-asset-actions">
          <label className={`mini-button${busy ? " disabled" : ""}`} htmlFor={uploadInputId}>
            {t("上传图片")}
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
            title={t("从作品库选择{label}参考图", { label })}
          >
            {t("作品库")}
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            disabled={busy || asset.status === "generating"}
            onClick={onGenerate}
          >
            {asset.status === "generating"
              ? t("生成中{progress}", { progress: progress ? ` ${progressPercent}%` : "…" })
              : (isCharacter ? t("生成三视图定妆") : t("生成场景图"))}
          </button>
        </div>
      </div>
    </article>
  );
}
