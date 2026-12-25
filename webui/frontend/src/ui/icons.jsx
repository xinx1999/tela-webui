import React from "react";

/**
 * Zero-dependency 24x24 stroke icon set (C5).
 * - stroke 1.6 / currentColor / viewBox 0 0 24 24 / integer 1px-aligned geometry
 * - WorkflowIcon maps the 10 legacy Unicode glyph keys from shared/workflows.js
 */
const BASE = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
};

const WORKFLOW_PATHS = {
  "✦": <><path d="M12 2 L14 10 L22 12 L14 14 L12 22 L10 14 L2 12 L10 10 Z" /><path d="M18 4 L18 6 M17 5 L19 5" /></>,
  "⇥": <><path d="M4 6 H12 V18 H4 Z" /><path d="M14 12 H21 M18 9 L21 12 L18 15" /></>,
  "◉": <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" /></>,
  "▣": <><rect x="3" y="3" width="18" height="18" rx="2" /><rect x="8" y="8" width="8" height="8" rx="1" /></>,
  "▤": <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10 H21 M9 10 V20 M15 10 V20" /></>,
  "↠": <><path d="M3 9 H14 M11 6 L14 9 L11 12" /><path d="M3 15 H14 M11 12 L14 15 L11 18" /><path d="M18 6 V18" /></>,
  "♫": <><path d="M9 18 V6 L19 4 V16" /><ellipse cx="6" cy="18" rx="3" ry="2" /><ellipse cx="16" cy="16" rx="3" ry="2" /></>,
  "◌": <><circle cx="12" cy="12" r="8" strokeDasharray="3 3" /><path d="M15 15 L21 21" /></>,
  "▧": <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9 H21 M3 15 H21 M9 3 V21 M15 3 V21" /></>,
  "⤢": <><path d="M9 4 H4 V9 M15 4 H20 V9 M20 15 V20 H15 M4 15 V20 H9" /><path d="M4 4 L10 10 M20 20 L14 14" /></>,
};

const ICON_PATHS = {
  close: <path d="M5 5 L19 19 M19 5 L5 19" />,
  plus: <path d="M12 4 V20 M4 12 H20" />,
  minus: <path d="M4 12 H20" />,
  check: <path d="M4 12 L9 17 L20 6" />,
  arrow: <path d="M4 12 H20 M14 6 L20 12 L14 18" />,
  "arrow-right": <path d="M4 12 H20 M14 6 L20 12 L14 18" />,
  "arrow-left": <path d="M20 12 H4 M10 6 L4 12 L10 18" />,
  "arrow-up": <path d="M12 20 V4 M6 10 L12 4 L18 10" />,
  "arrow-down": <path d="M12 4 V20 M6 14 L12 20 L18 14" />,
  "chevron-down": <path d="M5 9 L12 16 L19 9" />,
  "chevron-right": <path d="M9 5 L16 12 L9 19" />,
  play: <path d="M7 4 L20 12 L7 20 Z" />,
  pause: <><path d="M8 4 V20 M16 4 V20" /></>,
  stop: <rect x="5" y="5" width="14" height="14" rx="2" />,
  edit: <><path d="M4 20 H8 L20 8 L16 4 L4 16 Z" /><path d="M14 6 L18 10" /></>,
  more: <><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" /></>,
  trash: <><path d="M4 7 H20 M9 7 V4 H15 V7 M6 7 L7 20 H17 L18 7" /><path d="M10 11 V16 M14 11 V16" /></>,
  search: <><circle cx="10" cy="10" r="6" /><path d="M15 15 L21 21" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 2 V5 M12 19 V22 M2 12 H5 M19 12 H22 M5 5 L7 7 M17 17 L19 19 M19 5 L17 7 M7 17 L5 19" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11 V17 M12 7 V8" /></>,
  warning: <><path d="M12 3 L22 20 H2 Z" /><path d="M12 9 V14 M12 17 V18" /></>,
  error: <><circle cx="12" cy="12" r="9" /><path d="M8 8 L16 16 M16 8 L8 16" /></>,
  success: <><circle cx="12" cy="12" r="9" /><path d="M7 12 L10 15 L17 8" /></>,
  download: <><path d="M12 3 V15 M7 10 L12 15 L17 10" /><path d="M4 19 H20" /></>,
  refresh: <><path d="M20 11 A8 8 0 1 0 18 17" /><path d="M20 4 V11 H13" /></>,
  eye: <><path d="M2 12 C5 7 9 5 12 5 C15 5 19 7 22 12 C19 17 15 19 12 19 C9 19 5 17 2 12 Z" /><circle cx="12" cy="12" r="3" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8 V5 A1 1 0 0 0 15 4 H5 A1 1 0 0 0 4 5 V15 A1 1 0 0 0 5 16 H8" /></>,
  menu: <path d="M4 6 H20 M4 12 H20 M4 18 H20" />,
  sparkle: <path d="M12 2 L14 10 L22 12 L14 14 L12 22 L10 14 L2 12 L10 10 Z" />,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="2" /><path d="M3 17 L9 11 L14 16 L17 13 L21 17" /></>,
  video: <><rect x="3" y="5" width="14" height="14" rx="2" /><path d="M17 10 L22 7 V17 L17 14" /></>,
};

function Svg({ size, children, className = "", style, ...rest }) {
  const s = Number(size) || 16;
  return (
    <svg
      {...BASE}
      width={s}
      height={s}
      className={className}
      style={{ flex: "none", verticalAlign: "middle", ...style }}
      {...rest}
    >
      {children}
    </svg>
  );
}

/** 10 workflow keys from shared/workflows.js */
export function WorkflowIcon({ name, size = 20, className = "", ...rest }) {
  return <Svg size={size} className={className} {...rest}>{WORKFLOW_PATHS[name] ?? WORKFLOW_PATHS["✦"]}</Svg>;
}

/** General-purpose UI icon (14+ names) */
export function Icon({ name = "info", size = 16, className = "", ...rest }) {
  return <Svg size={size} className={className} {...rest}>{ICON_PATHS[name] ?? ICON_PATHS.info}</Svg>;
}

export default Icon;
