"""Logo, portada y fotos de los platos.

Toda imagen que se sube se abre con Pillow y se vuelve a codificar como WebP: así se descarta lo que
no sea una imagen de verdad, se quitan los metadatos (GPS de la foto, por ejemplo) y se guarda en
un tamaño razonable para el teléfono. En la laptop se guarda en `api/media`; en producción irá a un
almacenamiento de objetos.
"""

import asyncio
import uuid
from io import BytesIO
from pathlib import Path
from typing import Literal

from fastapi import HTTPException, UploadFile, status
from PIL import Image, ImageOps

from .config import settings

Kind = Literal["logo", "cover"]  # imágenes de la identidad de la tienda
ImageKind = Literal["logo", "cover", "product"]

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
# 40 MP ya es enorme para un logo; más que eso puede ser una «bomba» de descompresión.
Image.MAX_IMAGE_PIXELS = 40_000_000
ACCEPTED_FORMATS = {"JPEG", "PNG", "WEBP"}
SIZES: dict[str, tuple[int, int]] = {"logo": (512, 512), "cover": (1600, 640), "product": (800, 800)}
URL_PREFIX = "/api/media"


def media_root() -> Path:
    root = Path(settings.media_dir)
    root.mkdir(parents=True, exist_ok=True)
    return root


def _process(data: bytes, kind: ImageKind) -> bytes:
    try:
        probe = Image.open(BytesIO(data))
        if probe.format not in ACCEPTED_FORMATS:
            raise ValueError("formato")
        probe.verify()
        img = Image.open(BytesIO(data))
        img = ImageOps.exif_transpose(img)
        img.load()
    except (Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Sube una imagen JPG, PNG o WebP."
        ) from exc
    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    img = img.convert("RGBA" if has_alpha else "RGB")
    # Recorta al centro con la proporción final: cuadrado el logo, apaisada la portada.
    img = ImageOps.fit(img, SIZES[kind], method=Image.Resampling.LANCZOS)
    out = BytesIO()
    img.save(out, "WEBP", quality=82, method=4)
    return out.getvalue()


async def save_image(tenant_id: uuid.UUID, kind: ImageKind, file: UploadFile) -> str:
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "La imagen pesa más de 5 MB. Prueba con una más liviana."
        )
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "El archivo está vacío.")
    webp = await asyncio.to_thread(_process, data, kind)
    folder = media_root() / str(tenant_id)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{kind}-{uuid.uuid4().hex}.webp"
    (folder / name).write_bytes(webp)
    return f"{URL_PREFIX}/{tenant_id}/{name}"


def delete_image(tenant_id: uuid.UUID, url: str | None) -> None:
    """Borra un archivo propio de la tienda; ignora URLs externas o de otra tienda."""
    prefix = f"{URL_PREFIX}/{tenant_id}/"
    if not url or not url.startswith(prefix):
        return
    name = url.removeprefix(prefix)
    if "/" in name or "\\" in name or name.startswith("."):
        return
    (media_root() / str(tenant_id) / name).unlink(missing_ok=True)
