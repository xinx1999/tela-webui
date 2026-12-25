// 画布生成提示词输入框：支持 @ 引用上游图片/文本、候选菜单与已引用缩略图条。
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import {
  assignMentionToken,
  filterAtCandidates,
  findAtTrigger,
  insertMentionAt,
  pruneMentions,
} from "./canvasMentions.js";
import { basename } from "../shared/api.js";

export function CanvasPromptField({
  value = "",
  mentions = [],
  nodes = [],
  imageNodes = [],
  textNodes = [],
  targetType = "image",
  placeholder = "",
  onChange,
  onFocus,
  onBlur,
}) {
  const { t } = useI18n();
  const [menu, setMenu] = useState(null); // { start, end, query, activeIndex }
  const textareaRef = useRef(null);
  const wrapperRef = useRef(null);
  const pendingCaretRef = useRef(null);

  useEffect(() => {
    if (pendingCaretRef.current === null) return;
    const pos = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(pos, pos);
    }
  }, [value]);

  const byId = useMemo(() => new Map((nodes || []).map((node) => [node.id, node])), [nodes]);
  const upstreamIds = useMemo(
    () => new Set([...(imageNodes || []).map((node) => node.id), ...(textNodes || []).map((node) => node.id)]),
    [imageNodes, textNodes]
  );

  const allCandidates = useMemo(() => {
    const images = (imageNodes || []).map((node, index) => ({
      kind: "image",
      node: { id: node.id },
      label: node.title || node.asset?.name || basename(node.asset?.path || "") || t("图片 {n}", { n: index + 1 }),
      hint: t("图片 {n}", { n: index + 1 }),
      url: node.asset?.url || "",
    }));
    const texts = (textNodes || []).map((node, index) => ({
      kind: "text",
      node: { id: node.id },
      label: String(node.text || "").trim().slice(0, 24) || t("文本 {n}", { n: index + 1 }),
      hint: t("文本 {n}", { n: index + 1 }),
      url: "",
    }));
    return [...images, ...texts];
  }, [imageNodes, textNodes, t]);

  const filtered = menu ? filterAtCandidates(allCandidates, menu.query) : [];
  const activeMentions = pruneMentions(value, mentions);

  const commitTextAndMentions = (nextText, nextMentions, caret) => {
    if (caret !== undefined && caret !== null) pendingCaretRef.current = caret;
    onChange?.(nextText, nextMentions);
  };

  const chooseCandidate = (item) => {
    if (!item || !menu) return;
    const caret = menu.end;
    const token = assignMentionToken(item.kind, item.node.id, value, mentions);
    const inserted = insertMentionAt(value, caret, token);
    const nextMentions = pruneMentions(inserted.text, [
      ...(mentions || []).filter((entry) => entry.token !== token),
      { token, nodeId: item.node.id, kind: item.kind },
    ]);
    setMenu(null);
    commitTextAndMentions(inserted.text, nextMentions, inserted.caret);
  };

  const removeMention = (entry) => {
    const pattern = new RegExp(`(^|\\s)${entry.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9])\\s?`, "g");
    const nextText = value.replace(pattern, "$1").trim();
    const nextMentions = pruneMentions(nextText, (mentions || []).filter((item) => item.token !== entry.token));
    commitTextAndMentions(nextText, nextMentions);
  };

  const handleChange = (event) => {
    const nextText = event.target.value;
    const caret = event.target.selectionStart ?? nextText.length;
    const nextMentions = pruneMentions(nextText, mentions);
    const trigger = findAtTrigger(nextText, caret);
    setMenu(trigger ? { ...trigger, activeIndex: 0 } : null);
    onChange?.(nextText, nextMentions);
  };

  const handleKeyDown = (event) => {
    if (!menu) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
      return;
    }
    if (!filtered.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setMenu((prev) => prev ? { ...prev, activeIndex: (prev.activeIndex + 1) % filtered.length } : prev);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setMenu((prev) => prev ? { ...prev, activeIndex: (prev.activeIndex - 1 + filtered.length) % filtered.length } : prev);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      if (event.key === "Enter" && event.shiftKey) return;
      event.preventDefault();
      chooseCandidate(filtered[Math.min(menu.activeIndex, filtered.length - 1)]);
    }
  };

  return (
    <div
      className="canvas-prompt-field"
      ref={wrapperRef}
      onBlur={(event) => {
        if (event.relatedTarget && wrapperRef.current?.contains(event.relatedTarget)) return;
        setMenu(null);
      }}
    >
      <textarea
        ref={textareaRef}
        className="canvas-gen-prompt"
        value={value}
        placeholder={placeholder}
        spellCheck="false"
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onFocus={(event) => onFocus?.(event)}
        onBlur={(event) => onBlur?.(event)}
        onClick={(event) => {
          const trigger = findAtTrigger(value, event.currentTarget.selectionStart);
          setMenu(trigger ? { ...trigger, activeIndex: 0 } : null);
        }}
      />

      {menu ? (
        <div className="canvas-at-menu" role="listbox" aria-label={t("@ 引用上游资源")} data-canvas-no-zoom>
          {filtered.length ? filtered.map((item, index) => (
            <button
              key={`${item.kind}-${item.node.id}`}
              type="button"
              role="option"
              aria-selected={index === Math.min(menu.activeIndex, filtered.length - 1)}
              className={`canvas-at-option${index === Math.min(menu.activeIndex, filtered.length - 1) ? " active" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chooseCandidate(item)}
            >
              {item.kind === "image" && item.url ? (
                <img className="canvas-at-thumb" src={item.url} alt="" />
              ) : (
                <span className="canvas-at-kind">{item.kind === "image" ? t("图片") : t("文本")}</span>
              )}
              <span className="canvas-at-label" title={item.label}>{item.label}</span>
              <span className="canvas-at-hint">{item.hint}</span>
            </button>
          )) : (
            <div className="canvas-at-empty">
              {allCandidates.length ? t("没有匹配的上游卡片") : t("还没有可引用的上游卡片，请先连线")}
            </div>
          )}
        </div>
      ) : null}

      {activeMentions.length || menu ? (
        <div className="canvas-at-mentions" data-canvas-no-zoom>
          {activeMentions.map((entry) => {
            const node = byId.get(entry.nodeId);
            const isImage = entry.kind !== "text";
            const label = node
              ? (node.title || node.asset?.name || basename(node.asset?.path || "")) || entry.nodeId
              : t("已删除的卡片");
            const detached = !upstreamIds.has(entry.nodeId);
            return (
              <span
                key={entry.token}
                className={`canvas-at-chip${detached ? " detached" : ""}`}
                title={detached ? t("{token} 已断开连线或卡片不存在，生成时会自动忽略", { token: entry.token }) : label}
              >
                {isImage && node?.asset?.url ? (
                  <img className="canvas-at-thumb" src={node.asset.url} alt="" />
                ) : null}
                <strong className="canvas-at-chip-token">{entry.token}</strong>
                <span className="canvas-at-chip-label">{label}</span>
                <button
                  type="button"
                  className="canvas-at-chip-remove"
                  aria-label={t("移除引用 {token}", { token: entry.token })}
                  onClick={() => removeMention(entry)}
                >
                  ×
                </button>
              </span>
            );
          })}
          {activeMentions.length ? (
            <span className="canvas-at-mentions-note">{t("@ 的图片将按引用顺序参与生成")}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
