// Tela 实时预览使用 ANSI 24-bit 颜色 + 半块字符 "▀"：
// 前景色对应上半像素、背景色对应下半像素。直接解析为像素矩阵交给 <canvas> 绘制，
// 避免 <pre> 行高/字体度量产生横向黑缝，以及横纵独立 scale 造成的拉伸与裁切。

const ANSI_16 = [
  [18, 20, 24], [224, 104, 104], [111, 191, 115], [227, 197, 107],
  [122, 162, 247], [199, 146, 234], [86, 200, 216], [215, 217, 223],
  [107, 114, 128], [240, 138, 138], [146, 211, 154], [240, 217, 138],
  [157, 186, 255], [217, 176, 245], [133, 220, 233], [255, 255, 255],
];

const DEFAULT_FG = ANSI_16[7];
const DEFAULT_BG = [5, 8, 11];

const PLACEHOLDER_COLORS = new Set(["31,27,24", "21,18,16"]);
const PLACEHOLDER_PIXEL_RE = /\x1b\[38;2;(\d+);(\d+);(\d+)m\x1b\[48;2;(\d+);(\d+);(\d+)m▀/g;
const TOKEN_RE = /\x1b\[([0-9;]*)m|(▀)/g;

function color256(index) {
  const n = Math.max(0, Math.min(255, Math.trunc(index) || 0));
  if (n < 16) return ANSI_16[n];
  if (n < 232) {
    const cube = [0, 95, 135, 175, 215, 255];
    const value = n - 16;
    return [cube[Math.floor(value / 36)], cube[Math.floor((value % 36) / 6)], cube[value % 6]];
  }
  const gray = 8 + (n - 232) * 10;
  return [gray, gray, gray];
}

function applySgr(state, params) {
  const codes = (params || "0").split(";").map((value) => Number(value) || 0);
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i];
    if (code === 0) {
      state.fg = DEFAULT_FG;
      state.bg = DEFAULT_BG;
    } else if (code === 39) state.fg = DEFAULT_FG;
    else if (code === 49) state.bg = DEFAULT_BG;
    else if (code >= 30 && code <= 37) state.fg = ANSI_16[code - 30];
    else if (code >= 90 && code <= 97) state.fg = ANSI_16[code - 90 + 8];
    else if (code >= 40 && code <= 47) state.bg = ANSI_16[code - 40];
    else if (code >= 100 && code <= 107) state.bg = ANSI_16[code - 100 + 8];
    else if ((code === 38 || code === 48) && codes[i + 1] === 2 && i + 4 < codes.length) {
      const rgb = [
        Math.min(255, Math.max(0, codes[i + 2])),
        Math.min(255, Math.max(0, codes[i + 3])),
        Math.min(255, Math.max(0, codes[i + 4])),
      ];
      if (code === 38) state.fg = rgb;
      else state.bg = rgb;
      i += 4;
    } else if ((code === 38 || code === 48) && codes[i + 1] === 5 && i + 2 < codes.length) {
      if (code === 38) state.fg = color256(codes[i + 2]);
      else state.bg = color256(codes[i + 2]);
      i += 2;
    }
  }
}

export function isPlaceholderHudLine(line) {
  const text = String(line || "");
  const pixels = [...text.matchAll(PLACEHOLDER_PIXEL_RE)];
  if (!pixels.length) return false;
  return pixels.every((pixel) => (
    PLACEHOLDER_COLORS.has(`${pixel[1]},${pixel[2]},${pixel[3]}`)
    && PLACEHOLDER_COLORS.has(`${pixel[4]},${pixel[5]},${pixel[6]}`)
  ));
}

/**
 * Parse ANSI HUD rows into an RGBA bitmap.
 * Returns { width, height, data } or null when there are no half-block pixels.
 */
export function parseHudPictureFrame(lines) {
  const grid = [];
  let maxCols = 0;
  for (const rawLine of Array.isArray(lines) ? lines : []) {
    const line = String(rawLine || "");
    if (!line.includes("▀") || isPlaceholderHudLine(line)) continue;
    const state = { fg: DEFAULT_FG, bg: DEFAULT_BG };
    const cells = [];
    TOKEN_RE.lastIndex = 0;
    let match;
    while ((match = TOKEN_RE.exec(line)) !== null) {
      if (match[2]) {
        cells.push([state.fg, state.bg]);
      } else {
        applySgr(state, match[1]);
      }
    }
    if (!cells.length) continue;
    grid.push(cells);
    maxCols = Math.max(maxCols, cells.length);
  }
  if (!grid.length || !maxCols) return null;

  const width = maxCols;
  const height = grid.length * 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < grid.length; row += 1) {
    const cells = grid[row];
    for (let col = 0; col < width; col += 1) {
      const pair = cells[col];
      for (let half = 0; half < 2; half += 1) {
        const rgb = pair ? (half === 0 ? pair[0] : pair[1]) : DEFAULT_BG;
        const offset = ((row * 2 + half) * width + col) * 4;
        data[offset] = rgb[0];
        data[offset + 1] = rgb[1];
        data[offset + 2] = rgb[2];
        data[offset + 3] = 255;
      }
    }
  }
  return { width, height, data };
}
