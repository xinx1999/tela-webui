import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 首屏静态产物体积预算（gb 化后的 .gz 字节数上限）。
 * 目的：把「按路由拆样式 / 懒加载英文字典」的收益固定住，防止新功能把首屏体积悄悄拉回去。
 * 更新预算时请在 PR 说明里给出前后体积与理由，而不是直接改数字。
 */
const STATIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../static");
const KiB = 1024;

const BUDGETS = [
  { file: "app.js.gz", limit: 122 * KiB, note: "首屏入口 JS（创作台）" },
  { file: "index.css.gz", limit: 32 * KiB, note: "首屏样式（路由样式已随懒加载组件拆分）" },
  { file: "vendor-react.js.gz", limit: 72 * KiB, note: "React 运行时" },
];

function formatKiB(bytes) {
  return `${(bytes / KiB).toFixed(1)} KiB`;
}

const failures = [];
const rows = [];

for (const entry of BUDGETS) {
  const path = join(STATIC_DIR, entry.file);
  if (!existsSync(path)) {
    failures.push(`${entry.file}: 产物不存在，请先在 webui/frontend 执行 npm run build`);
    continue;
  }
  const size = statSync(path).size;
  const over = size > entry.limit;
  rows.push({
    file: entry.file,
    note: entry.note,
    actual: formatKiB(size),
    budget: formatKiB(entry.limit),
    status: over ? "OVER" : "ok",
  });
  if (over) {
    failures.push(
      `${entry.file}: ${formatKiB(size)} 超过预算 ${formatKiB(entry.limit)}（超出 ${formatKiB(size - entry.limit)}）`,
    );
  }
}

console.log("bundle-budget (gzip):");
for (const row of rows) {
  console.log(`  ${row.status === "ok" ? "ok  " : "OVER"} ${row.file.padEnd(22)} ${row.actual.padStart(10)} / ${row.budget.padStart(10)}  ${row.note}`);
}

if (failures.length) {
  console.error("\nbundle-budget failed:");
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("bundle-budget OK.");
