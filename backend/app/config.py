"""Application configuration loaded from environment variables."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed backend configuration (no secrets ever logged or serialized plainly)."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    env: Literal["dev", "prod", "test"] = "dev"
    log_level: str = "INFO"

    supabase_url: str = ""
    supabase_service_role_key: SecretStr | None = None
    supabase_jwks_url: str = ""
    supabase_jwt_secret: SecretStr | None = None

    groq_key_1: SecretStr | None = None
    groq_key_2: SecretStr | None = None
    groq_key_3: SecretStr | None = None
    groq_key_4: SecretStr | None = None
    groq_key_5: SecretStr | None = None

    token_enc_key: SecretStr | None = None
    tick_secret: SecretStr | None = None

    google_client_id: str = ""
    google_client_secret: SecretStr | None = None

    owner_user_id: str = ""
    embed_model: str = "BAAI/bge-small-en-v1.5"
    models_config: str = "app/llm/models.yaml"

    max_request_bytes: int = 16 * 1024  # 16 KB (Arch §9, HARD-08)
    # LLM-09. The provider's own free limit is 200,000 a day for each of three models. The old cap
    # of 80,000 (DAILY_USER_TOKEN_QUOTA) dropped to the weakest model after a few dozen messages.
    daily_token_limit: int = 400_000
    cors_origins: str = ""  # Optional comma-separated extra CORS origins

    @property
    def allowed_cors_origins(self) -> list[str]:
        """Parse optional comma-separated CORS origins."""
        if not self.cors_origins.strip():
            return []
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def groq_keys(self) -> dict[str, SecretStr]:
        """Return configured Groq keys mapped by label k1..k5."""
        candidates = (
            ("k1", self.groq_key_1),
            ("k2", self.groq_key_2),
            ("k3", self.groq_key_3),
            ("k4", self.groq_key_4),
            ("k5", self.groq_key_5),
        )
        return {
            label: secret
            for label, secret in candidates
            if secret is not None and secret.get_secret_value().strip() != ""
        }

    @property
    def effective_jwks_url(self) -> str:
        """Resolve JWKS URL either explicitly or from SUPABASE_URL."""
        if self.supabase_jwks_url.strip():
            return self.supabase_jwks_url.strip()
        if self.supabase_url.strip():
            base = self.supabase_url.rstrip("/")
            return f"{base}/auth/v1/.well-known/jwks.json"
        return ""


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()
