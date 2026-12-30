from functools import lru_cache
from typing import Literal

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Valores que solo sirven en la laptop. Fuera de APP_ENV=development la API se niega a arrancar con ellos.
_DEV_JWT_SECRET = "dev-solo-local-cambiar"
_DEV_CREDENTIALS_KEY = "OzdcKo4j2S0FstoIQ25IHwlvW_YPuQO90ojJ_fVXvuo="
_DEV_SEED_PASSWORD = "demo-cuadre-2026"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # development (la demo en la laptop) | staging | production
    app_env: str = "development"

    database_url: str = "postgresql+psycopg://cuadrefly:cuadrefly@localhost:5433/cuadrefly"
    redis_url: str = "redis://localhost:6379/0"

    jwt_secret: str = _DEV_JWT_SECRET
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

    # Pasarela transaccional de R4 (guía R4 Conecta v3.1, sección 1.1). La guía no menciona un ambiente de pruebas.
    r4_base_url: str = "https://r4conecta.mibanco.com.ve"
    # IP fija del servidor, para mostrársela a cada tienda: debe registrarla en su cuenta R4.
    server_public_ip: str | None = None
    # Pagos salientes a motorizados (r4/payouts.py): fuera del simulador, apagados hasta encenderlos a propósito.
    r4_payouts_enabled: bool = False
    # Topes por tienda, en dólares enteros: por motorizado en un pago y por día.
    r4_payout_max_usd: int = 200
    r4_payouts_max_usd_per_day: int = 500

    # Llave Fernet para cifrar credenciales en reposo. La de por defecto es solo para desarrollo local.
    credentials_key: str = _DEV_CREDENTIALS_KEY

    seed_password: str = _DEV_SEED_PASSWORD
    # WhatsApp de prueba para las tiendas del seed (formato 58412…). Vacío: los números de ejemplo.
    demo_whatsapp: str | None = None

    # Logos y portadas subidos desde el panel (en Docker, la carpeta api/media).
    media_dir: str = "media"

    # Cabecera con la IP real del cliente cuando la API está detrás de un proxy de confianza.
    # Con el túnel de Cloudflare: cf-connecting-ip. Vacío: la IP de la conexión (desarrollo).
    # Solo es seguro si la API no se puede alcanzar sin pasar por ese proxy.
    trusted_ip_header: str | None = None

    # Dominio raíz de las tiendas (<slug>.ROOT_DOMAIN); el mismo valor que VITE_ROOT_DOMAIN en la web.
    root_domain: str = "cuadrefly.app"
    # Destino del CNAME de los dominios propios (el «fallback origin» de Cloudflare for SaaS).
    # Vacío: tiendas.<root_domain>.
    custom_domain_target: str | None = None

    # «Continuar con Google»: ID de cliente OAuth (Google Cloud → Credenciales → ID de cliente web).
    # Vacío: el botón no aparece.
    google_client_id: str | None = None

    # Correo saliente (código de verificación). security: starttls (587) | ssl (465) | none (buzón local).
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_user: str | None = None
    smtp_password: str | None = None
    smtp_security: Literal["starttls", "ssl", "none"] = "starttls"
    mail_from: str = "CuadreFly <no-responder@cuadrefly.app>"
    # Código por correo al entrar. «off» solo a propósito, mientras no haya servicio de correo.
    login_code: Literal["on", "off"] = "on"

    # Delivery por GPS (routing.py). ROUTING_API_URL: un servidor OSRM. El público es solo para
    # desarrollo: no da garantías y puede cortar a un servicio comercial. Vacío, o si falla:
    # distancia estimada (línea recta × 1,35). Con MAPBOX_TOKEN se usa Mapbox en vez de OSRM.
    routing_api_url: str = ""
    mapbox_token: str | None = None
    # Cotizaciones con mapa por IP por minuto: cada pin nuevo puede consultar al proveedor de rutas.
    route_quotes_per_ip_minute: int = 60

    # Zona de contacto de la página de venta: solicitudes por IP por hora.
    contact_tries_per_hour: int = 5

    # Freno a pedidos falsos, por tienda (order_limits.py). El de la IP es holgado: las operadoras
    # móviles sacan a muchos clientes por la misma.
    orders_waiting_per_phone: int = 3
    orders_per_phone_hour: int = 5
    orders_per_ip_10min: int = 10
    orders_per_ip_hour: int = 30

    # Ingreso al panel: intentos fallidos por correo y por IP en 15 minutos.
    login_tries_per_email: int = 5
    login_tries_per_ip: int = 30

    @property
    def is_dev(self) -> bool:
        return self.app_env == "development"

    @property
    def r4_payouts_on(self) -> bool:
        return self.r4_mode == "simulator" or self.r4_payouts_enabled

    @property
    def login_code_active(self) -> bool:
        return self.login_code == "on" and bool(self.smtp_host)

    @property
    def domain_target(self) -> str:
        return (self.custom_domain_target or f"tiendas.{self.root_domain}").lower().rstrip(".")

    @model_validator(mode="after")
    def _safe_outside_dev(self) -> "Settings":
        """Fuera de la laptop no se arranca con el simulador de pagos ni con claves de ejemplo."""
        if self.is_dev:
            return self
        problems = []
        if self.r4_mode == "simulator":
            problems.append("R4_MODE=simulator (cualquiera podría marcar pedidos como pagados)")
        if self.r4_payouts_enabled and self.r4_mode != "production":
            problems.append("R4_PAYOUTS_ENABLED con R4_MODE distinto de production (movería dinero real sin querer)")
        if not self.r4_base_url.startswith("https://"):
            problems.append("R4_BASE_URL sin https")
        if self.jwt_secret == _DEV_JWT_SECRET or len(self.jwt_secret) < 32:
            problems.append("JWT_SECRET de ejemplo o con menos de 32 caracteres")
        if self.credentials_key == _DEV_CREDENTIALS_KEY:
            problems.append("CREDENTIALS_KEY de ejemplo")
        if self.seed_password == _DEV_SEED_PASSWORD:
            problems.append("SEED_PASSWORD de ejemplo")
        if self.login_code == "on" and not self.smtp_host:
            problems.append("sin SMTP_HOST (el superadmin entraría sin código; para aceptarlo: LOGIN_CODE=off)")
        if self.smtp_host and self.smtp_security == "none":
            problems.append("SMTP_SECURITY=none (el código viajaría sin cifrar)")
        if problems:
            raise ValueError(f"APP_ENV={self.app_env} no puede arrancar con: " + "; ".join(problems))
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
