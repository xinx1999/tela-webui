import { DRAMA_QC_REASONS } from "./dramaShotUtils.js";
import { PREFLIGHT_STATUS_TEXT, PREFLIGHT_STATUS_TONE } from "./dramaUtils.js";
import { IssueList } from "./dramaCommon.jsx";
import { useI18n } from "../i18n/i18n.jsx";

export function PreflightPanel({ preflight, renderCheck = null, rerunImpact = null, onRefresh }) {
  const { t } = useI18n();
  if (!preflight) return null;
  const { status, errors = [], warnings = [], counts = {}, qc = null } = preflight;
  const qcReasonLabel = (code) => (
    DRAMA_QC_REASONS.find((item) => item.id === code)?.label || code
  );
  const renderIssues = Array.isArray(renderCheck?.issues) ? renderCheck.issues : [];
  const renderErrors = renderIssues.filter((item) => item.severity === "error");
  const issueCount = errors.length + warnings.length + renderIssues.length;
  return (
    <section className="drama-preflight">
      <details className="drama-preflight-fold">
        <summary>
          <span className="eyebrow">PREFLIGHT</span>
          <strong>{t("提交前检查")}</strong>
          <span className={`drama-status ${PREFLIGHT_STATUS_TONE[status] || "idle"}`}>
            {t(PREFLIGHT_STATUS_TEXT[status] || status)}
          </span>
          {issueCount ? <span className="drama-preflight-issue-count">{t("{n} 项待处理", { n: issueCount })}</span> : null}
          <span className="drama-preflight-hint">{t("点击展开")}</span>
        </summary>
        <div className="drama-preflight-body">
          <div className="drama-preflight-meta">
            <span>{t("{n} 角色", { n: counts.characters || 0 })}</span>
            <span>{t("{n} 场景", { n: counts.scenes || 0 })}</span>
            <span>{t("{n} 分镜", { n: counts.shots || 0 })}</span>
            <span>{t("{n} 续写", { n: counts.extensions || 0 })}</span>
            <button type="button" className="mini-button" onClick={onRefresh}>{t("重新检查")}</button>
          </div>
          {qc ? (
            <div className="drama-qc-summary">
              <strong>{t("生成前检查 · {mode}", {
                mode: qc.gate ? (qc.strict ? t("所有镜头先试拍关键帧") : t("高风险镜头先试拍关键帧")) : t("已关闭"),
              })}</strong>
              <span>{t("已通过 {n}", { n: qc.approved })}</span>
              <span>{t("待试拍关键帧 {n}", { n: qc.keyframe_pending })}</span>
              <span>{t("需修改 {n}", { n: qc.needs_fix })}</span>
              <span>{t("累计重跑 {n}", { n: qc.reruns })}</span>
              {qc.reason_counts && Object.keys(qc.reason_counts).length ? (
                <span>{t("原因分布：{detail}", {
                  detail: Object.entries(qc.reason_counts)
                    .map(([code, count]) => t("{reason} {count}", { reason: qcReasonLabel(code), count }))
                    .join("、"),
                })}</span>
              ) : null}
            </div>
          ) : null}
          <IssueList title={t("必须修复")} items={errors} tone="error" />
          <IssueList title={t("建议确认")} items={warnings} tone="warning" />
          {rerunImpact ? (
            <div className="drama-rerun-panel">
              <strong>
                {t("重跑影响 · 预计重新生成 {pending}/{total} 镜", {
                  pending: rerunImpact.pendingCount,
                  total: rerunImpact.total,
                })}
              </strong>
              {rerunImpact.pendingCount ? (
                <ul>
                  <li>
                    {t("将生成第 {first}~{last} 镜，可复用 {reusable} 镜。", {
                      first: rerunImpact.first,
                      last: rerunImpact.last,
                      reusable: rerunImpact.reusableCount,
                    })}
                  </li>
                  <li>{t("衔接镜头的首帧来自上一镜尾帧，上游改动会连带使下游镜头失效。")}</li>
                </ul>
              ) : (
                <p className="drama-rerun-ok">{t("所有镜头参数未变，无需重跑。")}</p>
              )}
            </div>
          ) : null}
          {renderIssues.length ? (
            <div className={`drama-issue-panel ${renderErrors.length ? "error" : "warning"}`}>
              <strong>
                {renderErrors.length
                  ? t("渲染参数检查 · {n} 项阻塞", { n: renderErrors.length })
                  : t("渲染参数检查 · {n} 项提示", { n: renderIssues.length })}
              </strong>
              <ul>
                {renderIssues.map((item, index) => (
                  <li key={`${item.label}-${index}`}>
                    {t("{label}：{message}", { label: t(item.label), message: t(item.message) })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {renderCheck?.loading ? <p className="drama-preflight-ok">{t("正在检查渲染参数…")}</p> : null}
          {!issueCount && !renderCheck?.loading ? (
            <p className="drama-preflight-ok">{t("项目已就绪，可以提交生成。")}</p>
          ) : null}
        </div>
      </details>
    </section>
  );
}
