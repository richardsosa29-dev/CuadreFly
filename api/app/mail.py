"""Envío de correos por SMTP (sirve cualquier proveedor). En la laptop y en las pruebas llegan a un
buzón local (servicio «correo») y no salen a internet."""

import asyncio
import logging
import smtplib
import ssl
from email.message import EmailMessage

from .config import settings

log = logging.getLogger("cuadrefly.mail")
TIMEOUT_SECONDS = 10


class MailError(Exception):
    """El servidor de correo no respondió o rechazó el mensaje."""


def _send(msg: EmailMessage) -> None:
    host, port = settings.smtp_host or "", settings.smtp_port
    if settings.smtp_security == "ssl":
        server = smtplib.SMTP_SSL(host, port, timeout=TIMEOUT_SECONDS, context=ssl.create_default_context())
    else:
        server = smtplib.SMTP(host, port, timeout=TIMEOUT_SECONDS)
    with server:
        if settings.smtp_security == "starttls":
            server.starttls(context=ssl.create_default_context())
        if settings.smtp_user:
            server.login(settings.smtp_user, settings.smtp_password or "")
        server.send_message(msg)


async def send_mail(to: str, subject: str, text: str) -> None:
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = settings.mail_from, to, subject
    msg.set_content(text)
    try:
        await asyncio.to_thread(_send, msg)
    except (OSError, smtplib.SMTPException) as exc:
        log.error("No se pudo enviar el correo «%s»: %s", subject, type(exc).__name__)
        raise MailError(str(exc)) from exc
