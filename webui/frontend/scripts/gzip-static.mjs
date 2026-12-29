import { readdirSync, readFileSync, writeFileSync, statSync, utimesSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join, resolve, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/**
 * E7: 为构建产物生成确定性预压缩 .gz（server_parts/http.py 会按 Accept-Encoding 直出）。
 * mtime: 0 + level: 9 保证重复构建字节完全一致，避免 CI static diff 抖动。
 */
const STATIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../static");
const ELIGIBLE_EXT = new Set([".js", ".css", ".html"]);

function isEligible(name) {
  return ELIGIBLE_EXT.has(extname(name)) || name === "favicon.svg";
}

if (!existsSync(STATIC_DIR)) {
  console.error(`gzip-static: ${STATIC_DIR} does not exist`);
  process.exit(1);
}

const entries = readdirSync(STATIC_DIR, { withFileTypes: true }).filter((entry) => entry.isFile());
let created = 0;
let reused = 0;
let removed = 0;

for (const entry of entries) {
  const name = entry.name;
  if (name.endsWith(".gz")) {
    const baseName = name.slice(0, -3);
    const basePath = join(STATIC_DIR, baseName);
    if (!isEligible(baseName) || !existsSync(basePath)) {
      unlinkSync(join(STATIC_DIR, name));
      removed += 1;
    }
    continue;
  }
  if (!isEligible(name)) continue;

  const sourcePath = join(STATIC_DIR, name);
  const gzPath = `${sourcePath}.gz`;
  const source = readFileSync(sourcePath);
  const sourceStat = statSync(sourcePath);
  const compressed = gzipSync(source, { mtime: 0, level: 9 });
  // gzip 头第 9 字节是 OS 字段：Windows 生成 0x0a、Linux 生成 0x03，
  // 会让 CI（Linux）重建的 .gz 与 Windows 提交的字节不一致；统一写成 0xff（unknown）。
  compressed[9] = 0xff;
  // gzip 头第 9 字节是 OS 字段：Windows 生成 0x0a、Linux 生成 0x03，
  // 会让 CI（Linux）重建的 .gz 与 Windows 提交的字节不一致；统一写成 0xff（unknown）。
  compressed[9] = 0xff;

  if (existsSync(gzPath)) {
    try {
      if (readFileSync(gzPath).equals(compressed)) {
        // 内容一致则跳过重写，但对齐 mtime，确保 http.py 的新鲜度判断通过。
        utimesSync(gzPath, sourceStat.atime, sourceStat.mtime);
        reused += 1;
        continue;
      }
    } catch {
      // 损坏或不可读的 .gz 直接覆盖
    }
  }
  writeFileSync(gzPath, compressed);
  created += 1;
}

console.log(`gzip-static: ${created} created, ${reused} reused, ${removed} orphan removed (${basename(STATIC_DIR)})`);
