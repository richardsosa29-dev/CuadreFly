from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://cuadrefly:cuadrefly@localhost:5433/cuadrefly"
    redis_url: str = "redis://localhost:6379/0"

    jwt_secret: str = "dev-solo-local-cambiar"
    jwt_ttl_minutes: int = 12 * 60

    # Minutos que dura congelada la tasa BCV mientras el cliente paga.
    rate_lock_minutes: int = 15
    timezone: str = "America/Caracas"

    # simulator | sandbox | production
    r4_mode: str = "simulator"

    seed_password: str = "demo-cuadre-2026"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
