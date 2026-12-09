"""Dominio propio de cada tienda (por ejemplo pedidos.mirestaurante.com).

Flujo:
1. El dueño escribe su dominio en el panel: queda «pending».
2. El dueño crea en su DNS un CNAME de ese nombre hacia `settings.domain_target`.
3. El equipo de CuadreFly lo agrega como Custom Hostname en Cloudflare for SaaS (que emite el HTTPS) y lo
   aprueba en el superadmin: queda «active» y desde ese momento el host abre la tienda.

La web pregunta a `/api/public/domains/resolve?host=…` qué tienda vive en el host en que la abrieron. Solo
responden los dominios aprobados, así que escribir el dominio de otro no le da nada a nadie.
"""

import asyncio
import ipaddress
import re
import socket
from dataclasses import dataclass

from .config import settings

_LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
_TLD = re.compile(r"^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$")
DNS_TIMEOUT_SECONDS = 5.0


class DomainError(ValueError):
    pass


def normalize_host(raw: str) -> str:
    """Minúsculas, sin esquema, ruta, puerto ni punto final; los nombres con ñ o acentos pasan a punycode."""
    host = raw.strip().lower()
    host = re.sub(r"^[a-z][a-z0-9+.-]*://", "", host)
    host = host.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if host.startswith("[") or host.count(":") > 1:
        return host  # IPv6: no es un dominio, lo rechaza la validación
    host = host.split(":", 1)[0].rstrip(".")
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError:
        pass
    return host


def validate_domain(raw: str) -> str:
    """El dominio normalizado, o DomainError con un mensaje para el dueño."""
    host = normalize_host(raw)
    if not host:
        raise DomainError("Escribe tu dominio, por ejemplo pedidos.mirestaurante.com.")
    if _is_ip(host):
        raise DomainError("Escribe un nombre de dominio, no una dirección IP.")
    labels = host.split(".")
    if len(host) > 253 or len(labels) < 2 or not all(_LABEL.match(label) for label in labels):
        raise DomainError("Ese dominio no es válido. Escríbelo así: pedidos.mirestaurante.com.")
    if not _TLD.match(labels[-1]):
        raise DomainError("Ese dominio no es válido. Revisa la terminación (.com, .com.ve, .net…).")
    root = settings.root_domain.lower()
    if host == root or host.endswith(f".{root}") or host == settings.domain_target:
        raise DomainError(f"Ese dominio es de CuadreFly. Tu tienda ya tiene su dirección en {root}.")
    # En la laptop, pedidos.mitienda.localhost sirve para probar (el navegador lo manda a 127.0.0.1).
    if labels[-1] == "localhost" and settings.is_dev and len(labels) >= 3:
        return host
    if labels[-1] in {"localhost", "local", "internal", "invalid", "example"}:
        raise DomainError("Ese dominio no se puede usar en internet.")
    return host


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return True


@dataclass
class DnsCheck:
    ok: bool
    message: str


def _addresses(host: str) -> set[str]:
    try:
        return {info[4][0] for info in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)}
    except (socket.gaierror, UnicodeError, OSError):
        return set()


async def check_dns(domain: str) -> DnsCheck:
    """Comprueba que el dominio llegue a las mismas IP que el destino del CNAME.

    No se pide el registro CNAME en sí (la biblioteca estándar no lo consulta): si el dominio resuelve a
    las IP del destino, el tráfico ya llega a CuadreFly, que es lo que importa.
    """
    target = settings.domain_target

    async def lookup(host: str) -> set[str]:
        try:
            return await asyncio.wait_for(asyncio.to_thread(_addresses, host), DNS_TIMEOUT_SECONDS)
        except TimeoutError:
            return set()

    mine, theirs = await asyncio.gather(lookup(domain), lookup(target))
    if not mine:
        return DnsCheck(False, f"{domain} todavía no existe en internet. Crea el CNAME hacia {target}.")
    if not theirs:
        return DnsCheck(False, f"No pudimos consultar {target}. Intenta de nuevo en unos minutos.")
    if mine & theirs:
        return DnsCheck(True, f"{domain} ya apunta a CuadreFly.")
    return DnsCheck(
        False,
        f"{domain} existe pero no apunta a CuadreFly. Cambia el registro por un CNAME hacia {target} "
        "(los cambios de DNS pueden tardar hasta unas horas).",
    )
