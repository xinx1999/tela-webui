"""Memory hints and job error diagnosis."""

from __future__ import annotations

import re
from typing import Any


def _gib_field(pattern: str, text: str) -> float | None:
    match = re.search(pattern, text)
    if not match:
        return None
    try:
        return float(match.group(1))
    except ValueError:
        return None


def _host_ram_hint(text: str) -> str:
    """Explain a Tela ``require_host_ram`` failure using the numbers it prints.

    The engine message looks like:
      ``h3 decoded video frames: needs 0.56 GiB host RAM, but only 0.31 GiB
      headroom is available (available=3.00 GiB, commit_available=1.20 GiB,
      effective=1.20 GiB, reserve=1.00 GiB, total=8.00 GiB,
      --ram-budget=8.00 GiB); shorten the clip, ...``
    """
    need = _gib_field(r"needs\s+([\d.]+)\s*gib\s+host ram", text)
    headroom = _gib_field(r"only\s+([\d.]+)\s*gib\s+headroom", text)
    available = _gib_field(r"(?<![a-z_])available=([\d.]+)\s*gib", text)
    commit = _gib_field(r"commit_available=([\d.]+)\s*gib", text)
    total = _gib_field(r"(?<![a-z_])total=([\d.]+)\s*gib", text)
    budget = _gib_field(r"--ram-budget=([\d.]+)\s*gib", text)
    parts: list[str] = []
    if need is not None and headroom is not None:
        parts.append(
            f"解码阶段要一次性预留 {need:.2f} GiB 主机内存（整段 RGB 帧），"
            f"当时只有 {headroom:.2f} GiB 余量。"
        )
    else:
        parts.append("解码阶段系统内存余量不足（日志含 host RAM / headroom）。")
    if commit is not None and available is not None and commit + 0.25 < available:
        parts.append(
            f"提交内存是瓶颈：可用物理内存还有 {available:.2f} GiB，"
            f"但可提交余量只剩 {commit:.2f} GiB。"
            "请把 Windows 虚拟内存（页面文件）调到 45–65 GB 并放到 SSD 上，"
            "或关闭占用提交内存的程序。"
        )
    elif available is not None:
        parts.append(
            f"可用物理内存仅剩 {available:.2f} GiB（新版 Tela 解码前只看物理内存余量，不把页面文件算作余量）；"
            "Tela 自己在采样阶段会把大量模型权重与流式缓冲驻留到主机内存，"
            "请关闭浏览器、本地 LLM 等占内存程序，把显存预算设为显卡推荐值"
            "（如 8 GB 卡 7–8 GB，减少权重卸载到主机内存），或缩短步数/降低分辨率后重试。"
        )
    else:
        parts.append(
            "新版 Tela 在 VAE 解码前会硬性检查物理内存余量（可用物理内存减去约 1/8 系统预留），"
            "而它自己在采样阶段就会占用大量主机内存，开跑时余量充足也可能在解码前跌破安全线。"
            "请关闭浏览器、本地 LLM 等占内存程序；保持「内存预算」为自动（不要调低），"
            "把显存预算设为显卡推荐值（如 8 GB 卡 7–8 GB）以减少权重卸载到主机内存；"
            "也可缩短步数或降低分辨率/帧数后重试。"
        )
    if budget is not None and total is not None and budget >= total - 0.05:
        parts.append(
            f"当前 --ram-budget={budget:.2f} GiB 也会把 Tela 的可用提交量限制在预算内，"
            "内存充足时可在设置里适当调高内存预算再试。"
        )
    parts.append("点「一键重试」会自动缩小分辨率与帧数降载，适合先拿到成片。")
    return "".join(parts)


def diagnose_job_error(job: dict[str, Any]) -> dict[str, str]:
    status = str(job.get("status") or "")
    if status == "canceled":
        return {
            "code": "canceled",
            "label": "已取消",
            "hint": "任务被手动停止，可直接重试或复用参数重新生成。",
        }
    if status == "interrupted":
        return {
            "code": "interrupted",
            "label": "任务中断",
            "hint": "WebUI 或渲染进程异常退出，建议检查日志后重试。",
        }
    if status != "failed":
        return {"code": "", "label": "", "hint": ""}
    text = f"{job.get('error') or ''}\n{job.get('error_detail') or ''}".lower()
    if any(
        needle in text
        for needle in ("host ram", "headroom", "decoded video frames", "ram-budget")
    ):
        return {
            "code": "host_ram",
            "label": "主机内存不足",
            "hint": _host_ram_hint(text),
        }
    if any(
        needle in text
        for needle in (
            "winerror 206",
            "filename or extension is too long",
            "command line too long",
            "命令行过长",
            "文件名或扩展名太长",
            "参数列表太长",
        )
    ):
        return {
            "code": "command_too_long",
            "label": "命令行超长",
            "hint": (
                "提示词、分镜或路径过长。WebUI 已自动把长提示词改为 @ 文件、"
                "Windows 下自动切换 --metadata sidecar；仍失败时请缩短提示词/分镜，"
                "或把模型与输出目录移到更短的路径。"
            ),
        }
    patterns = [
        (
            "oom",
            "显存不足",
            "降低输出像素、缩短时长，或提高显存预算/开启换出后重试。",
            (
                "out of memory",
                "cuda_error_out_of_memory",
                "cublas_status_alloc_failed",
                "allocation failed",
                "显存不足",
                "oom",
            ),
        ),
        (
            "model_missing",
            "模型或权重缺失",
            "检查主模型、文本编码器和 VAE 是否完整，损坏文件会被模型预检排除。",
            ("not found", "找不到", "no such file", "missing", "无法打开"),
        ),
        (
            "unsupported",
            "参数或版本不兼容",
            "当前 Tela 可能不支持该参数，请升级 Tela 或关闭对应高级选项。",
            ("not supported", "unsupported", "unknown argument", "unrecognized", "不支持"),
        ),
        (
            "window",
            "长视频分窗错误",
            "检查提示词 || 段数、窗口帧数和重叠是否匹配，建议恢复自动分窗。",
            ("window", "phase", "分窗", "multi-diffusion", "multidiffusion"),
        ),
        (
            "reference",
            "参考素材错误",
            "检查参考图/视频/音频是否存在、格式是否受支持，并减少多视频参考数量。",
            ("reference", "ref:", "参考素材", "参考视频", "参考图"),
        ),
    ]
    for code, label, hint, needles in patterns:
        if any(
            (
                re.search(r"(?<![a-z0-9])oom(?![a-z0-9])", text)
                if needle == "oom"
                else needle in text
            )
            for needle in needles
        ):
            return {"code": code, "label": label, "hint": hint}
    return {
        "code": "unknown",
        "label": "渲染失败",
        "hint": "查看实时日志中的最后一条 Tela 错误；可一键重试或复用参数调整后重试。",
    }
