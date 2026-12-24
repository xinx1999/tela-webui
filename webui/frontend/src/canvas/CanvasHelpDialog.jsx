// 画布内「快捷键 / 节点手册」浮层：内容与 CanvasPage.jsx 的真实实现保持一致。
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n.jsx";

export const CANVAS_SHORTCUT_GROUPS = [
  {
    title: "视图",
    items: [
      { keys: ["拖动空白"], desc: "平移视图" },
      { keys: ["滚轮"], desc: "以鼠标位置为中心缩放画布" },
      { keys: ["缩放滑杆 / 适应"], desc: "精确缩放，或一键适配全部卡片" },
      { keys: ["重置视图"], desc: "回到默认缩放与居中位置" },
    ],
  },
  {
    title: "选择",
    items: [
      { keys: ["Ctrl/⌘", "拖动"], desc: "框选多个卡片" },
      { keys: ["Shift", "点击"], desc: "追加或取消选择卡片" },
      { keys: ["Ctrl/⌘", "A"], desc: "全选卡片" },
      { keys: ["Esc"], desc: "取消选择，并关闭当前浮层" },
    ],
  },
  {
    title: "编辑",
    items: [
      { keys: ["Ctrl/⌘", "C"], desc: "复制选中卡片（含内部连线与参考顺序）" },
      { keys: ["Ctrl/⌘", "V"], desc: "粘贴已复制的卡片与连线" },
      { keys: ["Ctrl/⌘", "D"], desc: "原地复制选中卡片与内部连线" },
      { keys: ["Ctrl/⌘", "G"], desc: "将选中卡片打组" },
      { keys: ["Ctrl/⌘", "Shift", "G"], desc: "解散选中的组" },
      { keys: ["Delete / Backspace"], desc: "删除选中的卡片或连线" },
      { keys: ["Ctrl/⌘", "Z"], desc: "撤销" },
      { keys: ["Ctrl/⌘", "Shift", "Z"], desc: "重做" },
      { keys: ["Ctrl/⌘", "Y"], desc: "重做" },
    ],
  },
  {
    title: "连线与生成",
    items: [
      { keys: ["拖动右侧圆点"], desc: "连到图片/视频卡片：文本作提示词、图片作参考图、分组带入组内卡片" },
      { keys: ["输入 @"], desc: "引用已连接的上游图片或文本；@ 的图片按引用顺序参与生成" },
      { keys: ["生成面板 · 参考顺序"], desc: "未用 @ 指定图片时，调整首帧/尾帧/参考顺序" },
      { keys: ["按上次重试"], desc: "严格按上次提交快照重发；参考素材丢失会明确提示而不降级生成" },
    ],
  },
  {
    title: "素材与备份",
    items: [
      { keys: ["拖入图片 / 视频"], desc: "上传素材到画布" },
      { keys: ["导出 / 导入"], desc: "以 JSON 备份或恢复画布（导入会新建画布，不覆盖当前）" },
      { keys: ["?"], desc: "打开本帮助" },
    ],
  },
];

export const CANVAS_NODE_GUIDE = [
  {
    type: "text",
    title: "文本卡片",
    points: [
      "保存提示词、草稿和说明文案，可直接双击编辑。",
      "连到图片/视频卡片后作为上游提示词；多个上游文本按连线顺序拼接。",
    ],
  },
  {
    type: "image",
    title: "图片卡片",
    points: [
      "上传图片，或填写提示词生成新图；可读取上游文本与参考图。",
      "作为下游时按参考顺序充当首帧、尾帧或参考图（多图参考模式）。",
    ],
  },
  {
    type: "video",
    title: "视频卡片",
    points: [
      "生成视频，也可上传本地视频并在卡片内播放。",
      "生成模式支持「自动按连线 / 文生视频 / 首尾帧 / 多图参考(ref2va)」。",
      "视频卡片暂不支持作为其他卡片的上游输入。",
    ],
  },
  {
    type: "group",
    title: "分组框",
    points: [
      "整理卡片位置；拖动成员进出分组会自动更新归属。",
      "可从分组右侧圆点连出，一次性按 group_members 顺序带入组内所有卡片。",
      "分组只能作为输入，不能作为生成目标，也不能连到另一个分组。",
    ],
  },
];

export const CANVAS_EDGE_RULE = "有效连线：文本 / 图片 / 分组 → 图片 / 视频；上游图片默认按连线顺序参与生成，可在生成面板用「参考顺序」手动调整。";

export function CanvasHelpDialog({ open = false, initialTab = "shortcuts", onClose }) {
  const { t } = useI18n();
  const [tab, setTab] = useState(initialTab || "shortcuts");

  useEffect(() => {
    if (open) setTab(initialTab || "shortcuts");
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="modal-backdrop canvas-help-backdrop" role="presentation" onClick={onClose}>
      <div
        className="canvas-help-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("画布快捷键与节点手册")}
        data-canvas-no-zoom
        onClick={(event) => event.stopPropagation()}
      >
        <div className="canvas-help-head">
          <div>
            <span className="eyebrow">CANVAS GUIDE</span>
            <h3>{t("画布快捷键与节点手册")}</h3>
          </div>
          <button type="button" className="mini-button" onClick={onClose}>{t("关闭")}</button>
        </div>
        <div className="canvas-help-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "shortcuts"}
            className={`canvas-help-tab${tab === "shortcuts" ? " active" : ""}`}
            onClick={() => setTab("shortcuts")}
          >
            {t("快捷键")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "manual"}
            className={`canvas-help-tab${tab === "manual" ? " active" : ""}`}
            onClick={() => setTab("manual")}
          >
            {t("节点手册")}
          </button>
        </div>
        <div className="canvas-help-body">
          {tab === "shortcuts" ? (
            <div className="canvas-help-groups">
              {CANVAS_SHORTCUT_GROUPS.map((group) => (
                <section key={group.title} className="canvas-help-group">
                  <h4>{t(group.title)}</h4>
                  <ul>
                    {group.items.map((item, itemIndex) => (
                      <li key={`${group.title}-${itemIndex}`}>
                        <span className="canvas-help-keys">
                          {item.keys.map((key, index) => (
                            <kbd key={`${key}-${index}`}>{key}</kbd>
                          ))}
                        </span>
                        <span className="canvas-help-desc">{t(item.desc)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          ) : (
            <div className="canvas-help-manual">
              <div className="canvas-help-rule">{t(CANVAS_EDGE_RULE)}</div>
              <div className="canvas-help-nodes">
                {CANVAS_NODE_GUIDE.map((node) => (
                  <section key={node.type} className="canvas-help-node">
                    <h4>
                      <span className={`canvas-node-badge badge-${node.type}`}>{node.type}</span>
                      {t(node.title)}
                    </h4>
                    <ul>
                      {node.points.map((point) => <li key={point}>{t(point)}</li>)}
                    </ul>
                  </section>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
