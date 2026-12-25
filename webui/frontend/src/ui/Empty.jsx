import React from "react";
import { Icon } from "./icons.jsx";

/**
 * Shared empty state (C7).
 * { icon, title, hint, action, compact=false } — icon 24 accent, title 13/600,
 * hint 12 secondary, at most one primary action, min-height 160 (96 compact).
 */
export default function Empty({ icon = "info", title = "", hint = "", action = null, compact = false, className = "" }) {
  const iconNode = icon === null || icon === false
    ? null
    : React.isValidElement(icon)
      ? <span className="ui-empty-icon">{icon}</span>
      : <Icon name={typeof icon === "string" ? icon : "info"} size={compact ? 20 : 24} className="ui-empty-icon" />;

  return (
    <div className={`ui-empty${compact ? " compact" : ""}${className ? " " + className : ""}`} role="status">
      {iconNode}
      {title ? <p className="ui-empty-title">{title}</p> : null}
      {hint ? <p className="ui-empty-hint">{hint}</p> : null}
      {action ? <div className="ui-empty-action">{action}</div> : null}
    </div>
  );
}
