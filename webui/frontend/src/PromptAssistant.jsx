import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "./api.js";

const WORKFLOW_LABELS = {
  text: "文生视频",
  frames: "首尾帧",
  character: "视频换人",
  reference: "参考生视频",
  storyboard: "短剧分镜",
  extend: "视频续写",
  dub: "配音重制",
  edit: "局部重绘",
  image: "图片创作",
};

const EXAMPLE_BRIEFS = [
  "雨夜霓虹街头，女孩撑着透明伞回头看向镜头，慢动作",
  "清晨厨房，手冲咖啡的蒸汽和窗外逆光，安静生活感",
  "产品广告：黑色香水瓶在湿润石台上旋转，冷色轮廓光",
];

const EXAMPLE_BRIEFS_EN = [
  "A woman turns toward camera under a transparent umbrella on a neon-lit rainy street, slow motion",
  "Quiet morning kitchen, pour-over coffee steam against backlit windows",
  "Product ad: black perfume bottle rotating on wet stone with cool rim light",
];

export function PromptAssistant({
  open,
  onClose,
  currentPrompt = "",
  language = "zh",
  onLanguageChange,
  workflow = "text",
  context = {},
  onApply,
}) {
  const [mode, setMode] = useState("optimize");
  const [brief, setBrief] = useState("");
  const [instruction, setInstruction] = useState("");
  const [result, setResult] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestRef = useRef(0);
  const abortRef = useRef(null);

  // 关闭时中止在途请求并让晚到的结果失效；请求最长可能等 180 秒，不该把人锁在弹窗里。
  const close = useCallback(() => {
    requestRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    setMode(String(currentPrompt || "").trim() ? "optimize" : "generate");
    setBrief("");
    setInstruction("");
    setResult("");
    setError("");
    setLoading(false);
    requestRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
  }, [open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  if (!open) return null;

  const run = async () => {
    const source = mode === "optimize" ? String(currentPrompt || "").trim() : brief.trim();
    if (!source) {
      setError(mode === "optimize" ? "当前提示词为空，请改用「一句话生成」。" : "请先写一句你想生成的画面或剧情。");
      return;
    }
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    setResult("");
    try {
      const response = await fetch("/api/prompt/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          mode,
          prompt: mode === "optimize" ? source : "",
          instruction: mode === "optimize" ? instruction.trim() : source,
          language,
          workflow,
          context,
        }),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        throw new Error(payload?.error || `AI 请求失败（HTTP ${response.status}）`);
      }
      if (requestRef.current !== requestId) return;
      const prompt = String(payload?.prompt || "").trim();
      if (!prompt) throw new Error("AI 返回了空提示词，请重试或更换模型。");
      setResult(prompt);
      toast(mode === "optimize" ? "提示词优化完成。" : "提示词生成完成。", "success", 3200);
    } catch (requestError) {
      if (requestRef.current !== requestId) return;
      setError(requestError.message);
      toast(requestError.message, "error", 7200);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  };

  const apply = () => {
    if (!result || loading) return;
    onApply?.(result);
    onClose?.();
  };

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setResult("");
    setError("");
  };

  const promptLength = String(currentPrompt || "").length;
  const resultLength = result.length;
  const examples = language === "en" ? EXAMPLE_BRIEFS_EN : EXAMPLE_BRIEFS;

  return (
    <div
      className="modal-backdrop prompt-ai-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section className="prompt-ai-card" role="dialog" aria-modal="true" aria-label="AI 提示词助手">
        <header className="prompt-ai-head">
          <div>
            <span className="eyebrow">AI PROMPT</span>
            <h2>AI 提示词助手</h2>
            <p>{WORKFLOW_LABELS[workflow] || workflow} · 使用顶栏「AI 模型」中配置的接口</p>
          </div>
          <button type="button" className="icon-button" onClick={close} aria-label="关闭">×</button>
        </header>

        <div className="prompt-ai-controls">
          <div className="prompt-ai-tabs" role="tablist" aria-label="AI 模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "optimize"}
              className={mode === "optimize" ? "active" : ""}
              onClick={() => switchMode("optimize")}
              disabled={!String(currentPrompt || "").trim() || loading}
            >
              优化当前提示词
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "generate"}
              className={mode === "generate" ? "active" : ""}
              onClick={() => switchMode("generate")}
              disabled={loading}
            >
              一句话生成
            </button>
          </div>
          <div className="prompt-ai-language" role="group" aria-label="输出语言">
            <span>输出语言</span>
            <button type="button" className={language === "zh" ? "active" : ""} onClick={() => onLanguageChange?.("zh")} disabled={loading}>中文</button>
            <button type="button" className={language === "en" ? "active" : ""} onClick={() => onLanguageChange?.("en")} disabled={loading}>English</button>
          </div>
        </div>

        <div className="prompt-ai-body">
          {mode === "optimize" ? (
            <>
              <div className="prompt-ai-current">
                <div className="prompt-ai-block-head">
                  <span>当前提示词</span>
                  <small>{promptLength} 字符</small>
                </div>
                <pre>{String(currentPrompt || "").trim() || "当前为空"}</pre>
              </div>
              <label className="prompt-ai-field">
                <span>补充优化要求（可选）</span>
                <input
                  value={instruction}
                  onChange={(event) => setInstruction(event.target.value)}
                  placeholder="例如：更电影感、减少形容词、补全镜头运动和环境声…"
                  maxLength="4000"
                  disabled={loading}
                />
              </label>
              <p className="prompt-ai-note">
                会保留原有意图、参考语法与 <code>||</code> 分段，补全主体动作、镜头、光线与声音。
              </p>
            </>
          ) : (
            <>
              <label className="prompt-ai-field">
                <span>一句话描述你想要的画面或剧情</span>
                <textarea
                  rows="3"
                  value={brief}
                  onChange={(event) => setBrief(event.target.value)}
                  placeholder="例如：雨夜霓虹街头，女孩撑着透明伞回头看向镜头，慢动作，电影感…"
                  maxLength="4000"
                  disabled={loading}
                />
              </label>
              <div className="prompt-ai-examples">
                <span>试试：</span>
                {examples.map((example) => (
                  <button key={example} type="button" onClick={() => setBrief(example)} disabled={loading}>
                    {example}
                  </button>
                ))}
              </div>
            </>
          )}

          <div className="prompt-ai-run-row">
            <button type="button" className="mini-button accent-button prompt-ai-run" onClick={run} disabled={loading || (mode === "generate" && !brief.trim())}>
              {loading ? "AI 正在写提示词…" : mode === "optimize" ? "开始优化" : "生成提示词"}
            </button>
            <span>结果会先放在下方预览，不会立即覆盖当前提示词。</span>
          </div>

          {error ? <div className="prompt-ai-error">{error}</div> : null}

          {result ? (
            <div className="prompt-ai-result">
              <div className="prompt-ai-block-head">
                <span>AI 结果</span>
                <small>{resultLength} 字符</small>
              </div>
              <textarea
                rows="9"
                value={result}
                onChange={(event) => setResult(event.target.value)}
                spellCheck="false"
                disabled={loading}
              />
              <div className="prompt-ai-result-actions">
                <button type="button" className="mini-button" onClick={run} disabled={loading}>重新生成</button>
                <button type="button" className="mini-button accent-button" onClick={apply} disabled={loading || !result.trim()}>
                  使用并替换当前提示词
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <footer className="prompt-ai-foot">
          <span>AI 生成的内容建议检查后再提交渲染。</span>
          <button type="button" className="mini-button" onClick={onClose} disabled={loading}>关闭</button>
        </footer>
      </section>
    </div>
  );
}
