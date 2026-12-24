"""Config-driven model registry loaded from models.yaml (LLM-01)."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, Field

TierName = Literal["fast", "mid", "max", "vision"]


class TierConfig(BaseModel):
    """Configuration for a model tier."""

    primary: str
    fallbacks: list[str] = Field(default_factory=list)
    max_input: int
    max_output: int
    params: dict[str, Any] = Field(default_factory=dict)

    @property
    def model_chain(self) -> list[str]:
        chain = [self.primary]
        for fb in self.fallbacks:
            if fb not in chain:
                chain.append(fb)
        return chain


class ModelLimits(BaseModel):
    """Per-key seed rate-limit caps for a model."""

    rpm: int | None = 30
    rpd: int | None = 100
    tpm: int | None = 8000
    tpd: int | None = None


class ModelRegistry(BaseModel):
    """Full tier + limit registry."""

    transcription_model: str = "whisper-large-v3-turbo"
    tiers: dict[TierName, TierConfig]
    limits: dict[str, ModelLimits] = Field(default_factory=dict)

    def get_tier(self, tier: TierName) -> TierConfig:
        return self.tiers[tier]

    def get_limits(self, model: str) -> ModelLimits:
        return self.limits.get(model, ModelLimits())


def load_model_registry(path: Path) -> ModelRegistry:
    """Load and validate models.yaml."""
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    return ModelRegistry.model_validate(raw)
