import React from "react";

/** Shared skeleton placeholder (C7): 8px radius + 1.4s shimmer. */
export default function Skeleton({ w, h, className = "", style }) {
  const dims = {
    ...(w !== undefined ? { width: typeof w === "number" ? `${w}px` : w } : {}),
    ...(h !== undefined ? { height: typeof h === "number" ? `${h}px` : h } : {}),
    ...style,
  };
  return <span className={`ui-skeleton${className ? " " + className : ""}`} style={dims} aria-hidden="true" />;
}
