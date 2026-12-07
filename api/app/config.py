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
    # IP desde las que R4 envía avisos. En modo simulador no se filtra.
    r4_allowed_ips: list[str] = ["45.175.213.98", "200.74.203.91", "204.199.249.3"]
    # Minutos de gracia después de vencer la tasa para aceptar un pago con el monto anterior.
    r4_match_grace_minutes: int = 5

    # Llave Fernet para cifrar credenciales en reposo. Esta es solo para desarrollo local.
    credentials_key: str = "OzdcKo4j2S0FstoIQ25IHwlvW_YPuQO90ojJ_fVXvuo="

    seed_password: str = "demo-cuadre-2026"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
