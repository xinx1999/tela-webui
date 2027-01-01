"""Shared constants and low-level utilities for the Tela WebUI."""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from webui.base.model_recipes import load_model_recipes as _load_model_recipes

WEBUI_DIR = Path(__file__).resolve().parents[1]

APP_ROOT = WEBUI_DIR.parent

STATIC_DIR = WEBUI_DIR / "static"

DATA_DIR = WEBUI_DIR / "data"

UPLOADS_DIR = DATA_DIR / "uploads"

SETTINGS_FILE = DATA_DIR / "settings.json"

JOBS_FILE = DATA_DIR / "jobs.json"

DRAMA_PROJECTS_DIR = DATA_DIR / "drama_projects"

DRAMA_SERIES_DIR = DATA_DIR / "drama_series"

CANVAS_PROJECTS_DIR = DATA_DIR / "canvas_projects"

DEFAULT_HOST = "127.0.0.1"

DEFAULT_PORT = 8790

MAX_JSON_BYTES = 2 * 1024 * 1024

MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024

DEFAULT_AI_BASE_URL = "http://127.0.0.1:3425/v1"

DEFAULT_AI_MODEL = "opencode-zen-free/deepseek-v4.1-flash-free"

WATERMARK_FONT_CANDIDATES = (
    Path("C:/Windows/Fonts/msyh.ttc"),
    Path("C:/Windows/Fonts/simhei.ttf"),
    Path("C:/Windows/Fonts/arial.ttf"),
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    Path("/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc"),
)

WATERMARK_POSITIONS = ("bottom_right", "bottom_left", "top_right", "top_left")
WATERMARK_POSITION_LABELS = {
    "bottom_right": "右下角",
    "bottom_left": "左下角",
    "top_right": "右上角",
    "top_left": "左上角",
}

PROMPT_PLACEHOLDER_RE = re.compile(r"【[^】\n]{1,160}】")

ALLOWED_EXTENSIONS = {
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".webp": "image",
    ".bmp": "image",
    ".mp4": "video",
    ".mov": "video",
    ".webm": "video",
    ".mkv": "video",
    ".wav": "audio",
    ".mp3": "audio",
    ".flac": "audio",
    ".ogg": "audio",
    ".m4a": "audio",
}

SAMPLERS = [
    "lcm",
    "euler",
    "piflow",
    "res_multistep",
    "res_2s",
    "er_sde",
    "euler_ancestral",
    "dpmpp_2m",
    "dpmpp_2m_sde",
    "dpmpp_3m_sde",
]

MODEL_DIRECTORIES = {
    "checkpoints": ("diffusion_models", "checkpoints", "unet"),
    "loras": ("loras",),
    "text_encoders": ("text_encoders", "text_encoder", "clip"),
    "vaes": ("vae",),
    "upscalers": ("upscale_models", "video_upscale_models", "upscalers"),
    "latent_upscalers": ("latent_upscale_models",),
    "controlnet": ("model_patches",),
}

MODEL_FILE_EXTENSIONS = {".safetensors", ".pth", ".pt", ".gguf"}

UPSCALER_DIRECTORIES = (
    "upscale_models",
    "video_upscale_models",
    "upscalers",
    # Tela also accepts standalone RelayVSR/SeedVR2 files from this folder.
    "diffusion_models",
)

LATENT_UPSCALER_DIRECTORIES = ("latent_upscale_models",)

UPSCALER_ALIASES = {
    "relayvsr",
    "relayvsr-x2",
    "relayvsr-x4",
    "seedvr2",
    "seedvr2-3b",
    "seedvr2-7b",
}

UPSCALER_MODIFIER_KEYS = (
    "tile-overlap",
    "color-fix",
    "interval",
    "overlap",
    "detail",
    "quant",
    "noise",
    "batch",
    "tile",
    "seed",
    "vae",
)

def _upscaler_family(value: str) -> str:
    lowered = str(value or "").lower()
    if "seedvr2" in lowered:
        return "seedvr2"
    if "relayvsr" in lowered:
        return "relayvsr"
    return "custom"

REFMOD_RETENTION_PRESETS = {
    "fully_preserved": 1.0,
    "partially_preserved": 0.7,
    "attribute_transfer": 0.4,
    "weak_reference": 0.15,
}

UPSCALE_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}

UPSCALE_VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv"}

REFMOD_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

ANSI_RE = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))")

class ApiError(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status

def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")

def read_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return fallback

def write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporary, path)

def strip_ansi(value: str) -> str:
    return ANSI_RE.sub("", value).replace("\r", "")

def json_dumps(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False).encode("utf-8")

BUDGET_RE = re.compile(r"^\d+(?:\.\d+)?(gb|mb)$", re.IGNORECASE)

AI_WORKFLOW_LABELS = {
    "text": "文生视频",
    "frames": "首尾帧",
    "character": "视频换人",
    "reference": "参考生视频",
    "storyboard": "短剧分镜 / 故事板",
    "extend": "视频续写",
    "dub": "配音重制",
    "edit": "局部重绘",
    "image": "图片创作",
    "canvas": "画布提示词",
    "drama-shot": "短剧分镜单镜",
}

CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS = 0.57

H3_REF2VA_SWAP_GUIDE_SIZE = "0.23mp"

H3_REF2VA_SWAP_IMAGE_SIZE = "0.92mp"

H3_REF2VA_SWAP_LORA = str(_load_model_recipes()["swap_lora_file"])

H3_PROMPT_MAX_CHARS = 7000

H3_BASIC_SECTIONS = (
    "integrated_multimodal_description",
    "overall_soundscape",
    "non_diegetic_music",
)

H3_REFERENCE_SECTIONS = (
    "subject_definitions",
    "summary",
    "retention_analysis",
    "detailed_description",
    "overall_soundscape",
    "non_diegetic_music",
)

H3_RETENTION_KEYWORDS = frozenset(
    {
        "fully_preserved",
        "partially_preserved",
        "attribute_transfer",
        "weak_reference",
    }
)

H3_FPS = 24

H3_MAX_SINGLE_PASS_FRAMES = 532

H3_RECOMMENDED_WINDOW_FRAMES = 209

H3_DEFAULT_WINDOW_OVERLAP = 39

H3_VIDEO_SECONDS_PER_FRAME_MP_STEP = 0.55

H3_IMAGE_SECONDS_PER_MP_STEP = 5.0

H3_IMAGE_DEFAULT_STEPS = int(_load_model_recipes()["defaults"]["image_steps"])

IDEOGRAM_DEFAULT_STEPS = int(_load_model_recipes()["defaults"]["ideogram_steps"])

IDEOGRAM_DEFAULT_SAMPLER = str(_load_model_recipes()["defaults"]["ideogram_sampler"])

IDEOGRAM_CHECKPOINT_TOKEN = "ideogram"

H3_INT4_SPEED_FACTOR = 1.15

H3_NVFP4_SPEED_FACTOR = 0.55

VIDEO_PRESET_NVENC = ("p1", "p2", "p3", "p4", "p5", "p6", "p7")

VIDEO_PRESET_X264 = (
    "ultrafast",
    "superfast",
    "veryfast",
    "faster",
    "fast",
    "medium",
    "slow",
    "slower",
    "veryslow",
    "placebo",
)

PREVIEW_MODES = ("on", "off", "auto", "linear", "vae")

@dataclass(frozen=True)
class RenderFlagSpec:
    """Declarative binding from a normalized payload field to a render CLI flag."""

    flag: str
    key: str
    critical: bool = False
    repeat: bool = False
    emit_when_true: bool = False
    allow_zero: bool = False
    formatter: Callable[[Any], str] | None = None
    condition: Callable[[dict[str, Any]], bool] | None = None

RENDER_FLAG_SPECS: tuple[RenderFlagSpec, ...] = (
    RenderFlagSpec("--checkpoint", "checkpoint", critical=True),
    RenderFlagSpec(
        "--remake",
        "remake",
        condition=lambda normalized: str(normalized.get("remake") or "").lower() == "on",
        formatter=lambda value: "on",
    ),
    RenderFlagSpec("--prompt-neg", "negative_prompt", critical=True),
    RenderFlagSpec("--text-encoder", "text_encoder", critical=True),
    RenderFlagSpec(
        "--image-vae",
        "image_vae",
        critical=True,
        formatter=lambda value: value or "auto",
        condition=lambda normalized: (
            normalized.get("mode") == "image" and not normalized.get("ideogram")
        ),
    ),
    # Ideogram 4.6 uses `--vae` (Flux.2 VAE) rather than H3's `--image-vae`.
    RenderFlagSpec(
        "--vae",
        "vae",
        critical=True,
        condition=lambda normalized: (
            normalized.get("mode") == "image" and bool(normalized.get("ideogram"))
        ),
    ),
    # Explicit VAE paths must precede `--quant vae-video-dec=...` (tela resets
    # the decode VAE to its default filename when the quant flag is parsed).
    RenderFlagSpec("--video-vae", "video_vae"),
    RenderFlagSpec("--video-vae-decode", "video_vae_decode"),
    RenderFlagSpec("--audio-vae", "audio_vae"),
    RenderFlagSpec("--pins", "pins"),
    RenderFlagSpec("--keyframe-until", "keyframe_until"),
    RenderFlagSpec(
        "--knots", "knots", condition=lambda normalized: not normalized.get("auto_schedule")
    ),
    RenderFlagSpec(
        "--shift", "shift", condition=lambda normalized: not normalized.get("auto_schedule")
    ),
    RenderFlagSpec("--upscaler", "upscaler", critical=True),
    RenderFlagSpec("--latent-upscaler", "latent_upscaler", critical=True),
    RenderFlagSpec("--canvas", "canvas", critical=True),
    RenderFlagSpec("--mask", "mask", critical=True),
    RenderFlagSpec(
        "--denoise",
        "denoise",
        critical=True,
        allow_zero=True,
        formatter=lambda value: f"{float(value):g}",
    ),
    RenderFlagSpec("--diff-diffusion", "diff_diffusion"),
    RenderFlagSpec("--facefix", "facefix", critical=True, emit_when_true=True),
    RenderFlagSpec("--controlnet", "controlnet", critical=True),
    RenderFlagSpec("--control", "control", critical=True),
    # Reproducibility / latent handoff flags (declared early so they precede
    # --quant and VAE flags that tela parses order-dependently).
    RenderFlagSpec("--from", "from_path", critical=True),
    RenderFlagSpec("--request", "request_path", critical=True),
    RenderFlagSpec("--save-request", "save_request", critical=True),
    RenderFlagSpec("--decode", "decode"),
    RenderFlagSpec("--stop-after-step", "stop_after_step", critical=True),
    RenderFlagSpec("--stop-preview", "stop_preview", critical=True),
    RenderFlagSpec("--resume-step", "resume_step", critical=True),
)

RENDER_REPEATED_FLAG_SPECS: tuple[RenderFlagSpec, ...] = (
    RenderFlagSpec("--dial", "dials", repeat=True),
    RenderFlagSpec("--refmod", "refmods", repeat=True),
    RenderFlagSpec("--quant", "quant", repeat=True),
)

RENDER_TAIL_FLAG_SPECS: tuple[RenderFlagSpec, ...] = (
    RenderFlagSpec("--guidance", "guidance"),
    RenderFlagSpec("--slg", "slg"),
    RenderFlagSpec("--spectral", "spectral"),
    RenderFlagSpec("--ref-tokens", "ref_tokens"),
    RenderFlagSpec("--ref-mask", "ref_mask"),
    RenderFlagSpec("--ref-vlm-drop", "ref_vlm_drop"),
    RenderFlagSpec("--ref-cache", "ref_cache"),
    RenderFlagSpec("--crf", "crf"),
    RenderFlagSpec("--pix-fmt", "pix_fmt"),
    RenderFlagSpec("--video-codec", "video_codec"),
    RenderFlagSpec("--video-preset", "video_preset"),
    RenderFlagSpec("--step-cache", "step_cache"),
    RenderFlagSpec("--metadata", "metadata"),
    RenderFlagSpec("--name", "name"),
    RenderFlagSpec("--window-frames", "window_frames"),
    RenderFlagSpec("--window-overlap", "window_overlap"),
    RenderFlagSpec("--window-rope", "window_rope"),
    RenderFlagSpec("--window-blend", "window_blend"),
    RenderFlagSpec("--cuda-graph", "cuda_graph"),
    RenderFlagSpec("--swiglu-quant", "swiglu_quant"),
    RenderFlagSpec("--spark-reblock-reuse", "spark_reblock_reuse"),
    RenderFlagSpec("--spark-tau", "spark_tau"),
    RenderFlagSpec("--spark-warmup", "spark_warmup"),
    RenderFlagSpec("--spark-min-rows", "spark_min_rows"),
    RenderFlagSpec("--spark-topk", "spark_topk"),
    RenderFlagSpec("--gpu-limit", "gpu_limit"),
    RenderFlagSpec("--qkv-chunk", "qkv_chunk"),
    RenderFlagSpec("--preload-codecs", "preload_codecs"),
    RenderFlagSpec("--refiner-residency", "refiner_residency"),
    RenderFlagSpec("--dub", "dub"),
    RenderFlagSpec("--plato-key", "plato_key"),
    RenderFlagSpec("--dwd-adapter", "dwd_adapter"),
    # Fine-grained sampling / cache flags.
    RenderFlagSpec("--step-cache-thresh", "step_cache_thresh"),
    RenderFlagSpec("--step-cache-alpha", "step_cache_alpha"),
    RenderFlagSpec("--reuse", "reuse"),
    RenderFlagSpec("--reuse-blocks", "reuse_blocks"),
    RenderFlagSpec("--reuse-anchor", "reuse_anchor"),
    RenderFlagSpec("--reuse-schedule", "reuse_schedule"),
    RenderFlagSpec("--prefix-noise-aug", "prefix_noise_aug"),
    RenderFlagSpec("--strict-fastpath", "strict_fastpath", emit_when_true=True),
    RenderFlagSpec("--guides", "guides", critical=True),
)

EXTRA_ARGS_FORBIDDEN_FLAGS: frozenset[str] = frozenset(
    {
        "--models",
        "--checkpoint",
        "--text-encoder",
        "--image-vae",
        "--prompt",
        "--prompt-neg",
        "-o",
        "--output",
        "--device",
        "--shots",
        "--offline",
        "-h",
        "--help",
        "--version",
    }
)

_EXTRA_ARG_FLAG_RE = re.compile(r"^--[a-z0-9][a-z0-9-]*$|^-[a-zA-Z]$", re.IGNORECASE)

PRECHECK_CRITICAL_CAPABILITY_FIELDS: tuple[tuple[str, str, Any, str], ...] = (
    ("checkpoint", "--checkpoint", "", "清空主模型"),
    ("negative_prompt", "--prompt-neg", "", "清空负向提示词"),
    ("text_encoder", "--text-encoder", "", "清除文本编码器"),
    ("image_vae", "--image-vae", "", "清除图像 VAE"),
    ("upscaler", "--upscaler", "", "关闭像素超分"),
    ("latent_upscaler", "--latent-upscaler", "", "关闭潜空间超分"),
    ("canvas", "--canvas", "", "清除画布素材"),
    ("mask", "--mask", "", "清除遮罩"),
    ("denoise", "--denoise", "", "清除重绘强度"),
    ("facefix", "--facefix", False, "关闭人脸修复"),
    ("controlnet", "--controlnet", "", "清除 ControlNet"),
    ("control", "--control", "", "清除控制素材"),
)

JOB_WORKFLOW_LABELS = {
    "text": "文生视频",
    "frames": "首尾帧",
    "character": "视频换人",
    "reference": "参考生视频",
    "storyboard": "短剧分镜",
    "extend": "续写",
    "dub": "配音重制",
    "edit": "局部重绘",
    "image": "图片创作",
    "upscale": "超分",
}

JOB_ORIGIN_STUDIO = "studio"

JOB_ORIGIN_DRAMA = "drama"

JOB_ORIGIN_CANVAS = "canvas"

# 三个工作区各自的输出子目录（位于 settings.output_dir 之下）。
JOB_ORIGIN_DIRS = {
    JOB_ORIGIN_STUDIO: "studio",
    JOB_ORIGIN_DRAMA: "drama",
    JOB_ORIGIN_CANVAS: "canvas",
}

JOB_ORIGINS = tuple(JOB_ORIGIN_DIRS)


def origin_output_dir(output_root: Any, origin: Any) -> Path:
    """Return the per-workspace output directory under ``settings.output_dir``."""
    name = JOB_ORIGIN_DIRS.get(str(origin or "").strip().lower(), JOB_ORIGIN_DIRS[JOB_ORIGIN_STUDIO])
    return Path(output_root) / name


def all_origin_output_dirs(output_root: Any) -> list[Path]:
    return [Path(output_root) / name for name in JOB_ORIGIN_DIRS.values()]


def settings_output_root(settings: Any) -> Path:
    """Resolve the configured output root; minimal settings stubs get a safe default."""
    value = settings.get("output_dir") if isinstance(settings, dict) else ""
    return Path(str(value).strip()) if str(value or "").strip() else DATA_DIR / "output"


def is_ideogram_checkpoint(path: str) -> bool:
    """Whether a checkpoint filename belongs to the Ideogram 4.6 model family."""
    return IDEOGRAM_CHECKPOINT_TOKEN in Path(str(path or "")).name.lower()


def shutil_which(program: str) -> str | None:
    paths = os.environ.get("PATH", "").split(os.pathsep)
    extensions = [""]
    if os.name == "nt":
        extensions = os.environ.get("PATHEXT", ".EXE;.CMD;.BAT").split(";")
    for directory in paths:
        for extension in extensions:
            candidate = Path(directory) / (program + extension.lower())
            if candidate.is_file():
                return str(candidate)
            candidate = Path(directory) / (program + extension.upper())
            if candidate.is_file():
                return str(candidate)
    return None
