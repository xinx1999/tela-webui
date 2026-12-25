import React from "react";

/** Shared loading indicator (C7): variant="ring|inline", label="" */
export default function Loader({ variant = "ring", label = "", className = "" }) {
  const inline = variant === "inline";
  return (
    <span className={`ui-loader${inline ? " inline" : ""}${className ? " " + className : ""}`} role="status" aria-live="polite">
      <span className="ui-loader-ring" aria-hidden="true" />
      {label ? <span className="ui-loader-label">{label}</span> : null}
    </span>
  );
}
