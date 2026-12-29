import { PREFLIGHT_STATUS_TEXT, PREFLIGHT_STATUS_TONE } from "./dramaUtils.js";
import { IssueList } from "./dramaCommon.jsx";

export function PreflightPanel({ preflight, renderCheck = null, rerunImpact = null, onRefresh }) {
  if (!preflight) return null;
  const { status, errors = [], warnings = [], counts = {} } = preflight;
  const renderIssues = Array.isArray(renderCheck?.issues) ? renderCheck.issues : [];
  const renderErrors = renderIssues.filter((item) => item.severity === "error");
  const issueCount = errors.length + warnings.length + renderIssues.length;
  return (
    <section className="drama-preflight">
      <details className="drama-preflight-fold">
        <summary>
          <span className="eyebrow">PREFLIGHT</span>
          <strong>提交前检查</strong>
          <span className={`drama-status ${PREFLIGHT_STATUS_TONE[status] || "idle"}`}>
            {PREFLIGHT_STATUS_TEXT[status] || status}
          </span>
          {issueCount ? <span className="drama-preflight-issue-count">{issueCount} 项待处理</span> : null}
          <span className="drama-preflight-hint">点击展开</span>
        </summary>
        <div className="drama-preflight-body">
          <div className="drama-preflight-meta">
            <span>{counts.characters || 0} 角色</span>
            <span>{counts.scenes || 0} 场景</span>
            <span>{counts.shots || 0} 分镜</span>
            <span>{counts.extensions || 0} 续写</span>
            <button type="button" className="mini-button" onClick={onRefresh}>重新检查</button>
          </div>
          <IssueList title="必须修复" items={errors} tone="error" />
          <IssueList title="建议确认" items={warnings} tone="warning" />
          {rerunImpact ? (
            <div className="drama-rerun-panel">
              <strong>
                重跑影响 · 预计重新生成 {rerunImpact.pendingCount}/{rerunImpact.total} 镜
              </strong>
              {rerunImpact.pendingCount ? (
                <ul>
                  <li>
                    将生成第 {rerunImpact.first}~{rerunImpact.last} 镜，可复用 {rerunImpact.reusableCount} 镜。
                  </li>
                  <li>衔接镜头的首帧来自上一镜尾帧，上游改动会连带使下游镜头失效。</li>
                </ul>
              ) : (
                <p className="drama-rerun-ok">全部镜头指纹一致，无需重跑。</p>
              )}
            </div>
          ) : null}
          {renderIssues.length ? (
            <div className={`drama-issue-panel ${renderErrors.length ? "error" : "warning"}`}>
              <strong>
                渲染参数检查 · {renderErrors.length ? `${renderErrors.length} 项阻塞` : `${renderIssues.length} 项提示`}
              </strong>
              <ul>
                {renderIssues.map((item, index) => (
                  <li key={`${item.label}-${index}`}>
                    <em>{item.label}</em>：{item.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {renderCheck?.loading ? <p className="drama-preflight-ok">正在检查渲染参数…</p> : null}
          {!issueCount && !renderCheck?.loading ? (
            <p className="drama-preflight-ok">项目已就绪，可以提交生成。</p>
          ) : null}
        </div>
      </details>
    </section>
  );
}
