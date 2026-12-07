"""Cifrado de credenciales en reposo (tokens de R4, datos bancarios)."""

import hashlib

from cryptography.fernet import Fernet

from .config import settings

_fernet = Fernet(settings.credentials_key.encode())


def encrypt(value: str) -> str:
    return _fernet.encrypt(value.encode()).decode()


def decrypt(value: str) -> str:
    return _fernet.decrypt(value.encode()).decode()


def token_hash(value: str) -> str:
    """Hash estable para buscar un token sin descifrar todos."""
    return hashlib.sha256(value.encode()).hexdigest()


def mask(value: str, visible: int = 4) -> str:
    """Nunca se muestra completo en el panel: '••••••3f9a'."""
    return "•" * 6 + value[-visible:]
