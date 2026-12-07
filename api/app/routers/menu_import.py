"""Importar el menú desde un CSV (exportado de Excel o Google Sheets).

Columnas: categoria, nombre, precio (obligatorias) y descripcion, disponible, etiquetas (opcionales).
Cada fila crea el plato o actualiza el que tenga el mismo nombre en la misma categoría; los platos
que no estén en el archivo no se tocan. En un plato que ya existe, una celda vacía deja el valor como
está y un guion («-») borra la descripción o las etiquetas.

Primero se pide la vista previa (`apply=false`), que trae `plan_hash`. Para aplicar se manda ese
mismo hash: si el menú cambió entre medio, el plan ya no coincide y no se guarda nada (409). Si alguna
fila tiene un error, tampoco se guarda nada.
"""

import csv
import hashlib
import io
import json
import re
import unicodedata
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..models import AuditEvent, Category, Product, Tenant
from ..tenancy import PanelTenant

router = APIRouter(prefix="/api/panel/{slug}/menu", tags=["panel"])

MAX_ROWS = 1000
MAX_PRICE_CENTS = 100_000_00
EDITOR_ROLES = {"owner", "manager", "superadmin"}
CLEAR = "-"

HEADERS = {
    "categoria": "category",
    "category": "category",
    "nombre": "name",
    "producto": "name",
    "plato": "name",
    "name": "name",
    "descripcion": "description",
    "description": "description",
    "precio": "price",
    "precio usd": "price",
    "precio $": "price",
    "precio_usd": "price",
    "price": "price",
    "disponible": "available",
    "available": "available",
    "etiquetas": "tags",
    "tags": "tags",
}
TAGS = {
    "mas pedido": "mas_pedido",
    "mas_pedido": "mas_pedido",
    "nuevo": "nuevo",
    "descuento": "descuento",
    "picante": "picante",
    "vegetariano": "vegetariano",
}
YES = {"si", "s", "1", "true", "x", "disponible"}
NO = {"no", "n", "0", "false", "agotado"}


class ImportIn(BaseModel):
    csv: str = Field(max_length=500_000)
    apply: bool = False
    # Obligatorio al aplicar: el `plan_hash` de la vista previa que vio la persona.
    expected_plan_hash: str | None = Field(default=None, max_length=64)


class ImportRow(BaseModel):
    line: int
    category: str
    name: str
    price_usd_cents: int | None
    action: Literal["create", "update", "unchanged", "error"]
    changes: list[str] = []
    error: str | None = None


class ImportResult(BaseModel):
    applied: bool
    plan_hash: str
    rows: list[ImportRow]
    created: int
    updated: int
    unchanged: int
    errors: int
    new_categories: list[str]
    warnings: list[str]


@dataclass
class _Parsed:
    line: int
    category: str
    name: str
    price: int | None = None
    # None = sin cambio; "" = borrar.
    description: str | None = None
    available: bool | None = None
    # None = sin cambio; [] = borrar.
    tags: list[str] | None = None
    errors: list[str] = field(default_factory=list)


@router.post("/import", response_model=ImportResult)
async def import_menu(ctx: PanelTenant, data: ImportIn) -> ImportResult:
    if ctx.role not in EDITOR_ROLES:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Solo el dueño o el gerente pueden importar el menú.")
    if data.apply and not data.expected_plan_hash:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Primero revisa la vista previa.")
    parsed = _parse(data.csv)

    if data.apply:
        # Una importación a la vez por tienda: la segunda espera a que termine la primera.
        await ctx.session.execute(select(Tenant.id).where(Tenant.id == ctx.tenant_id).with_for_update())

    cats = (await ctx.session.execute(ctx.select(Category).order_by(Category.position))).scalars().all()
    prods = (await ctx.session.execute(ctx.select(Product))).scalars().all()
    cat_by_key = {_key(c.name): c for c in cats}
    prod_by_key = {(p.category_id, _key(p.name)): p for p in prods}

    rows: list[ImportRow] = []
    seen: set[tuple[str, str]] = set()
    new_categories: list[str] = []
    hidden_categories: list[str] = []
    for p in parsed:
        pair = (_key(p.category), _key(p.name))
        if pair in seen:
            p.errors.append("Este plato ya aparece más arriba en el archivo.")
        seen.add(pair)
        if p.errors:
            rows.append(_row(p, "error", error=" ".join(p.errors)))
            continue
        cat = cat_by_key.get(pair[0])
        if cat is None and pair[0] not in {_key(n) for n in new_categories}:
            new_categories.append(p.category)
        if cat is not None and not cat.is_active and cat.name not in hidden_categories:
            hidden_categories.append(cat.name)
        existing = prod_by_key.get((cat.id, pair[1])) if cat else None
        if existing is None:
            rows.append(_row(p, "create"))
            continue
        changes = []
        if p.price is not None and p.price != existing.price_usd_cents:
            changes.append("precio")
        if p.description is not None and p.description != (existing.description or ""):
            changes.append("descripción")
        if p.available is not None and p.available != existing.is_available:
            changes.append("disponibilidad")
        if p.tags is not None and p.tags != (existing.tags or []):
            changes.append("etiquetas")
        if p.name != existing.name:
            changes.append("nombre")
        rows.append(_row(p, "update" if changes else "unchanged", changes=changes))

    warnings = [
        f"La categoría «{name}» está oculta: sus platos no se verán en la tienda hasta que la actives."
        for name in hidden_categories
    ]
    result = ImportResult(
        applied=False,
        plan_hash=_plan_hash(rows, new_categories),
        rows=rows,
        created=sum(r.action == "create" for r in rows),
        updated=sum(r.action == "update" for r in rows),
        unchanged=sum(r.action == "unchanged" for r in rows),
        errors=sum(r.action == "error" for r in rows),
        new_categories=new_categories,
        warnings=warnings,
    )
    if not data.apply or result.errors or not (result.created or result.updated):
        return result
    if data.expected_plan_hash != result.plan_hash:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "El menú cambió desde la vista previa. Revisa la vista previa de nuevo antes de aplicar.",
        )

    # Aplicar: todo en una transacción.
    next_cat_pos = max((c.position for c in cats), default=-1) + 1
    next_prod_pos: dict[object, int] = {}
    for p in parsed:
        ck = _key(p.category)
        cat = cat_by_key.get(ck)
        if cat is None:
            cat = ctx.add(Category(name=p.category, position=next_cat_pos))
            next_cat_pos += 1
            await ctx.session.flush()
            cat_by_key[ck] = cat
        existing = prod_by_key.get((cat.id, _key(p.name)))
        if existing is None:
            if cat.id not in next_prod_pos:
                current = (
                    await ctx.session.execute(
                        select(func.max(Product.position)).where(
                            Product.tenant_id == ctx.tenant_id, Product.category_id == cat.id
                        )
                    )
                ).scalar()
                next_prod_pos[cat.id] = (current if current is not None else -1) + 1
            prod_by_key[(cat.id, _key(p.name))] = ctx.add(
                Product(
                    category_id=cat.id,
                    name=p.name,
                    description=p.description or None,
                    price_usd_cents=p.price or 0,
                    is_available=True if p.available is None else p.available,
                    tags=p.tags or [],
                    position=next_prod_pos[cat.id],
                )
            )
            next_prod_pos[cat.id] += 1
        else:
            existing.name = p.name
            if p.price is not None:
                existing.price_usd_cents = p.price
            if p.description is not None:
                existing.description = p.description or None
            if p.available is not None:
                existing.is_available = p.available
            if p.tags is not None:
                existing.tags = p.tags
    ctx.session.add(
        AuditEvent(
            tenant_id=ctx.tenant_id,
            action="menu.imported",
            data={
                "role": ctx.role,
                "created": result.created,
                "updated": result.updated,
                "new_categories": new_categories,
            },
        )
    )
    await ctx.session.commit()
    result.applied = True
    return result


def _parse(text: str) -> list[_Parsed]:
    text = text.lstrip("﻿")
    if "\x00" in text:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Ese archivo no es un CSV de texto. Guárdalo como CSV e intenta de nuevo."
        )
    lines = text.splitlines()
    if not lines or not lines[0].strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "El archivo está vacío.")
    delimiter = max(";,\t", key=lines[0].count)
    reader = csv.reader(io.StringIO(text), delimiter=delimiter, strict=True)
    try:
        header = next(reader)
        columns = [HEADERS.get(_key(h)) for h in header]
        missing = [
            label
            for col, label in (("category", "categoria"), ("name", "nombre"), ("price", "precio"))
            if col not in columns
        ]
        if missing:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Faltan columnas: {', '.join(missing)}. Descarga la plantilla para ver el formato.",
            )

        out: list[_Parsed] = []
        last_line = reader.line_num
        for cells in reader:
            # Línea del archivo donde empieza este plato (una celda puede ocupar varias líneas).
            line, last_line = last_line + 1, reader.line_num
            if not any(c.strip() for c in cells):
                continue
            if len(out) >= MAX_ROWS:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY, f"El archivo tiene más de {MAX_ROWS} platos."
                )
            out.append(_parse_row(line, columns, cells))
    except csv.Error as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"No pudimos leer el archivo cerca de la línea {reader.line_num}: revisa que las comillas estén cerradas.",
        ) from exc
    if not out:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "El archivo no tiene platos debajo de los títulos.")
    return out


def _parse_row(line: int, columns: list[str | None], cells: list[str]) -> _Parsed:
    values: dict[str, str] = {}
    for col, cell in zip(columns, cells):
        if col and col not in values:
            values[col] = cell.strip()
    p = _Parsed(line=line, category=values.get("category", ""), name=values.get("name", ""))
    if not p.category:
        p.errors.append("Falta la categoría.")
    elif len(p.category) > 80:
        p.errors.append("La categoría pasa de 80 letras.")
    if not p.name:
        p.errors.append("Falta el nombre.")
    elif len(p.name) > 120:
        p.errors.append("El nombre pasa de 120 letras.")

    raw_price = values.get("price", "")
    p.price = _price(raw_price)
    if p.price is None:
        p.errors.append(f"Precio inválido: «{raw_price}». Usa por ejemplo 4,50 (mayor que 0).")

    raw_description = values.get("description", "")
    if raw_description == CLEAR:
        p.description = ""
    elif raw_description:
        p.description = raw_description
        if len(raw_description) > 1000:
            p.errors.append("La descripción pasa de 1000 letras.")

    raw_available = _key(values.get("available", ""))
    if raw_available in YES:
        p.available = True
    elif raw_available in NO:
        p.available = False
    elif raw_available:
        p.errors.append(f"«Disponible» debe ser sí o no, no «{values['available']}».")

    raw_tags = values.get("tags", "")
    if raw_tags == CLEAR:
        p.tags = []
    elif raw_tags:
        tags: list[str] = []
        for t in re.split(r"[|,;/]", raw_tags):
            if not t.strip():
                continue
            tag = TAGS.get(_key(t))
            if tag is None:
                p.errors.append(f"Etiqueta desconocida: «{t.strip()}».")
            elif tag not in tags:
                tags.append(tag)
        p.tags = tags
    return p


def _price(raw: str) -> int | None:
    """'4,50', '4.50', '$4,50', '1.234,50' o '1,234.50' -> céntimos. None si no es válido o es 0."""
    s = raw.replace("$", "").replace("US", "").replace(" ", "").strip()
    if not s:
        return None
    if "," in s and "." in s:
        dec = "," if s.rfind(",") > s.rfind(".") else "."
        s = s.replace("." if dec == "," else ",", "").replace(dec, ".")
    elif "," in s:
        s = s.replace(",", ".")
    elif s.count(".") == 1 and len(s.split(".")[1]) == 3:
        s = s.replace(".", "")  # 1.500 = mil quinientos
    if not re.fullmatch(r"\d{1,6}(\.\d{1,2})?", s):
        return None
    try:
        cents = int(Decimal(s) * 100)
    except InvalidOperation:
        return None
    return cents if 0 < cents <= MAX_PRICE_CENTS else None


def _plan_hash(rows: list[ImportRow], new_categories: list[str]) -> str:
    plan = {
        "rows": [[r.line, r.category, r.name, r.price_usd_cents, r.action, r.changes] for r in rows],
        "new_categories": new_categories,
    }
    return hashlib.sha256(json.dumps(plan, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _key(text: str) -> str:
    """Minúsculas, sin acentos ni espacios repetidos: para comparar nombres y títulos."""
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", plain).strip().lower()


def _row(p: _Parsed, action: str, changes: list[str] | None = None, error: str | None = None) -> ImportRow:
    return ImportRow(
        line=p.line,
        category=p.category,
        name=p.name,
        price_usd_cents=p.price,
        action=action,  # type: ignore[arg-type]
        changes=changes or [],
        error=error,
    )
