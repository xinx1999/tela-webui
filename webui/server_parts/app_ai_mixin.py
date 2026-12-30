"""AI configuration, prompts and skills passthrough."""
from __future__ import annotations

import sys
import time
from typing import Any

from webui.base.core import ApiError
from webui.base.settings import _ai_settings_from_payload
from webui.engine.llm_vram import status_local_llms
from webui.workspaces.ai_prompts import fetch_ai_models, scan_ai_models
from webui.workspaces.brief_composer import brief_options, compose_brief
from webui.workspaces.prompt_skills import REGISTRY, USER_SKILLS_DIR
from webui.workspaces.skill_import import import_skill


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class AppAiMixin:
    """AI configuration, prompts and skills passthrough."""

    def update_ai_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        return {"settings": self.settings.update_ai(payload)}

    def llm_vram_status(self) -> dict[str, Any]:
        return status_local_llms(self.settings.snapshot())

    def unload_llm_vram(self) -> dict[str, Any]:
        return _server_module().unload_local_llms(self.settings.snapshot())

    def test_ai_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError as error:
            return {
                "ok": False,
                "error": error.message,
                "model": str(fallback.get("ai_model") or ""),
                "latency_ms": 0,
            }
        started = time.monotonic()
        try:
            content, _usage, _finish_reason = _server_module().call_ai_chat(
                candidate,
                [{"role": "user", "content": "只回复 OK"}],
                temperature=0,
                max_tokens=32,
                timeout=60,
            )
            latency = int(round((time.monotonic() - started) * 1000))
            return {
                "ok": True,
                "message": content or "接口已响应（模型返回了空内容）",
                "model": candidate["ai_model"],
                "latency_ms": latency,
            }
        except ApiError as error:
            latency = int(round((time.monotonic() - started) * 1000))
            return {
                "ok": False,
                "error": error.message,
                "model": candidate["ai_model"],
                "latency_ms": latency,
            }

    def scan_ai_models(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError:
            candidate = fallback
        return scan_ai_models(candidate)

    def list_ai_models(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError as error:
            return {"ok": False, "error": error.message, "models": []}
        started = time.monotonic()
        try:
            models = fetch_ai_models(candidate)
            return {
                "ok": True,
                "models": models,
                "count": len(models),
                "latency_ms": int(round((time.monotonic() - started) * 1000)),
            }
        except ApiError as error:
            return {
                "ok": False,
                "error": error.message,
                "models": [],
                "latency_ms": int(round((time.monotonic() - started) * 1000)),
            }

    def prompt_skills(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "ok": True,
            "skills": [skill.public_dict() for skill in REGISTRY.list_skills()],
            "skill_version": REGISTRY.version(),
            "user_dir": str(USER_SKILLS_DIR),
        }

    def save_prompt_skill(self, payload: dict[str, Any]) -> dict[str, Any]:
        skill = REGISTRY.save_user_skill(payload)
        return {
            "ok": True,
            "skill": skill.public_dict(),
            **self.prompt_skills(),
        }

    def delete_prompt_skill(self, payload: dict[str, Any]) -> dict[str, Any]:
        removed = REGISTRY.delete_user_skill(str(payload.get("id") or ""))
        return {
            "ok": True,
            "removed": removed,
            **self.prompt_skills(),
        }

    def reload_prompt_skills(self) -> dict[str, Any]:
        REGISTRY.refresh(force=True)
        return self.prompt_skills()

    def import_prompt_skill(self, payload: dict[str, Any]) -> dict[str, Any]:
        result = import_skill(
            str(payload.get("source") or ""),
            registry=REGISTRY,
            id_override=str(payload.get("id") or ""),
            layer=str(payload.get("layer") or ""),
            priority=payload.get("priority"),
            when_all=payload.get("when_all"),
            auto_apply=payload.get("auto_apply"),
        )
        return {"ok": True, **result, **self.prompt_skills()}

    def brief_options(self) -> dict[str, Any]:
        return brief_options()

    def compose_brief(self, payload: dict[str, Any]) -> dict[str, Any]:
        return compose_brief(payload)

    def ai_prompt(self, *args, **kwargs):
        return self.ai_service.ai_prompt(*args, **kwargs)

    def ai_drama_draft(self, *args, **kwargs):
        return self.ai_service.ai_drama_draft(*args, **kwargs)

    def ai_drama_episode(self, *args, **kwargs):
        return self.ai_service.ai_drama_episode(*args, **kwargs)

    def ai_storyboard(self, *args, **kwargs):
        return self.ai_service.ai_storyboard(*args, **kwargs)
