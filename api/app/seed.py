"""Datos de demo: dos tiendas con menú inventado, usuarios de prueba y la tasa del día.

Uso:  docker compose exec api python -m app.seed
Borra y vuelve a crear las tiendas de demo (no toca otras tiendas).
Los menús son de relleno hasta tener los menús reales de los restaurantes.
"""

import asyncio
import re
import secrets
import shutil
import unicodedata
import uuid
from datetime import datetime, time
from decimal import Decimal
from pathlib import Path

import h3
from sqlalchemy import delete, select

from .config import settings
from .crypto import encrypt, token_hash
from .db import SessionLocal
from .delivery_pricing import H3_RES
from .hours import TZ
from .media import URL_PREFIX, media_root
from .models import (
    BusinessHours,
    Category,
    Coupon,
    DeliveryPricing,
    DeliveryZone,
    ExchangeRate,
    Membership,
    Option,
    OptionGroup,
    Product,
    R4Credentials,
    Tenant,
    User,
)
from .security import hash_password
from .settlement import ensure_rider

DEMO_RATE = Decimal("934.30")

# (nombre, descripción, precio en $, etiquetas, grupos de opciones)
# grupo: (nombre, mínimo, máximo, [(opción, extra en $)])
def _area(name: str, kind: str, west: float, south: float, east: float, north: float, cents: int = 0) -> dict:
    """Polígono de ejemplo (un rectángulo con una esquina cortada). Las áreas son aproximadas."""
    cut = (east - west) / 4
    ring = [[west, south], [east, south], [east, north - cut], [east - cut, north], [west, north], [west, south]]
    return {
        "type": "Feature",
        "properties": {"name": name, "kind": kind, "surcharge_usd_cents": cents, "return_pct": 50},
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }


RELLENO_AREPA = ("Tipo de masa", 1, 1, [("Maíz blanco", 0), ("Maíz amarillo", 0), ("Integral", 0.5)])
EXTRAS_AREPA = ("Extras", 0, 3, [("Queso extra", 1.0), ("Aguacate", 1.2), ("Tocineta", 1.5), ("Huevo frito", 0.8)])
QUITAR = ("Quitar", 0, 3, [("Sin mayonesa", 0), ("Sin salsa de ajo", 0), ("Sin vegetales", 0)])

LA_ESQUINA = {
    "slug": "laesquina",
    "name": "Arepera La Esquina",
    "tagline": "Arepas rellenas como en casa, desde 1998",
    "cuisine": "Arepera",
    "brand_color": "#E2562B",
    "template": "carta",
    "whatsapp": "584120000001",
    "address": "Av. Principal de Las Mercedes, local 4",
    "city": "Caracas",
    "plan": "pro",
    "payment_mode": "r4",
    "rif": "J-40123456-7",
    # Conectada al simulador de R4 (tokens de mentira generados en cada seed).
    "r4_phone": "584120000001",
    "prep_minutes": 20,
    "min_order_usd_cents": 500,
    "free_delivery_from_usd_cents": 2500,
    "zones": [("Las Mercedes", 1.5, 25), ("Chacao", 2.0, 35), ("El Rosal", 2.0, 35), ("Altamira", 2.5, 40)],
    # Delivery por GPS: coordenadas de Las Mercedes.
    "gps": {
        "store_lat": 10.48200, "store_lng": -66.86116, "base_fee_usd_cents": 150, "min_fee_usd_cents": 150,
        "included_km": 2, "cost_per_km_usd_cents": 40, "cost_per_min_usd_cents": 3, "max_delivery_radius_km": 8,
        "surge_enabled": True,
        "zones": [
            _area("Lomas con pendiente", "surcharge", -66.876, 10.460, -66.858, 10.472, 100),
            _area("Retorno largo", "dead_zone", -66.840, 10.450, -66.822, 10.466, 50),
            _area("Sin cobertura", "blocked", -66.818, 10.468, -66.798, 10.492),
        ],
    },
    # (código, tipo, valor, mínimo en $)
    "coupons": [("BIENVENIDO", "percent", 10, 5.0), ("ESQUINA2", "fixed", 200, 12.0)],
    "hours": [(d, time(7, 0), time(23, 0)) for d in range(7)],
    "menu": [
        ("Arepas clásicas", [
            ("Reina pepiada", "Pollo desmechado, aguacate y mayonesa", 4.5, ["mas_pedido"], [RELLENO_AREPA, EXTRAS_AREPA, QUITAR]),
            ("Pelúa", "Carne mechada y queso amarillo rallado", 5.0, ["mas_pedido"], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("Dominó", "Caraotas negras y queso blanco rallado", 3.8, [], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("Catira", "Pollo desmechado y queso amarillo", 4.8, [], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("Sifrina", "Reina pepiada con queso amarillo", 5.2, ["nuevo"], [RELLENO_AREPA, EXTRAS_AREPA, QUITAR]),
            ("Rumbera", "Pernil horneado y queso amarillo", 5.3, [], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("Pabellón", "Carne mechada, caraotas, plátano y queso", 6.0, ["mas_pedido"], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("De queso de mano", "Queso de mano fresco", 4.0, [], [RELLENO_AREPA]),
            ("Perico", "Huevo revuelto con tomate y cebolla", 3.5, [], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("Viuda", "Arepa sola con mantequilla", 1.5, [], [RELLENO_AREPA]),
        ]),
        ("Arepas especiales", [
            ("Llanera", "Carne asada, tomate, aguacate y queso de año", 6.5, [], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("Marinera", "Ensalada de mariscos", 7.5, [], [RELLENO_AREPA]),
            ("Tumbarrancho", "Arepa frita rellena de mortadela, repollo y salsas", 4.5, ["picante"], [QUITAR]),
            ("Vegetariana", "Plátano, caraotas, aguacate y queso blanco", 4.8, ["vegetariano"], [RELLENO_AREPA, EXTRAS_AREPA]),
            ("La Esquina", "Mechada, pollo, chicharrón, aguacate y queso de mano", 8.5, ["nuevo"], [RELLENO_AREPA]),
        ]),
        ("Empanadas y tequeños", [
            ("Empanada de carne", "Carne molida guisada", 2.0, [], []),
            ("Empanada de pollo", "Pollo guisado", 2.0, [], []),
            ("Empanada de queso", "Queso blanco", 1.8, [], []),
            ("Empanada de cazón", "Cazón guisado al estilo oriental", 2.5, [], []),
            ("Tequeños (6)", "Con salsa de ajo", 4.5, ["mas_pedido"], [("Salsa", 1, 2, [("Ajo", 0), ("Tártara", 0), ("Guasacaca", 0.5)])]),
            ("Tequeños (12)", "Con dos salsas", 8.0, [], [("Salsa", 1, 2, [("Ajo", 0), ("Tártara", 0), ("Guasacaca", 0.5)])]),
        ]),
        ("Cachapas", [
            ("Cachapa con queso de mano", "Maíz tierno y queso de mano", 6.0, [], [EXTRAS_AREPA]),
            ("Cachapa con cochino frito", "Con queso de mano y cochino frito", 8.5, [], []),
        ]),
        ("Bebidas", [
            ("Jugo natural", "Parchita, mango, fresa o guanábana", 2.5, [], [("Sabor", 1, 1, [("Parchita", 0), ("Mango", 0), ("Fresa", 0), ("Guanábana", 0.5)])]),
            ("Papelón con limón", "Bien frío", 2.0, ["mas_pedido"], []),
            ("Chicha", "Chicha de arroz con canela", 2.8, [], []),
            ("Malta", "Botella 355 ml", 1.5, [], []),
            ("Refresco", "Lata 355 ml", 1.5, [], []),
            ("Café marrón", "Guayoyo, marrón o negrito", 1.2, [], []),
        ]),
        ("Postres", [
            ("Quesillo", "Porción", 3.0, [], []),
            ("Bienmesabe", "Porción", 3.5, ["nuevo"], []),
        ]),
    ],
}

PUNTO = ("Punto de la carne", 1, 1, [("Término medio", 0), ("Tres cuartos", 0), ("Bien cocida", 0)])
EXTRAS_BURGER = ("Extras", 0, 4, [("Queso cheddar", 1.0), ("Tocineta", 1.5), ("Huevo", 0.8), ("Carne extra", 3.0), ("Pepinillos", 0.5)])
PAPAS = ("Acompañante", 1, 1, [("Papas fritas", 0), ("Papas rústicas", 0.5), ("Aros de cebolla", 1.0)])

BRASA = {
    "slug": "brasaypan",
    "name": "Brasa y Pan",
    "tagline": "Hamburguesas a la brasa, pan hecho en casa",
    "cuisine": "Hamburguesería",
    "brand_color": "#1F7A5C",
    "template": "mostrador",
    "whatsapp": "584140000002",
    "address": "C.C. Los Naranjos, feria, local 12",
    "city": "Caracas",
    "plan": "esencial",
    "payment_mode": "whatsapp",
    "prep_minutes": 25,
    "min_order_usd_cents": 800,
    "free_delivery_from_usd_cents": None,
    "zones": [("El Hatillo y La Lagunita", 1.5, 35)],  # Arranque: una sola tarifa
    # Queda listo, pero en Arranque no se usa: cobra la tarifa de arriba hasta pasar a Crece.
    "gps": {
        "store_lat": 10.44025, "store_lng": -66.83805, "base_fee_usd_cents": 150, "min_fee_usd_cents": 150,
        "included_km": 2, "cost_per_km_usd_cents": 45, "cost_per_min_usd_cents": 3, "max_delivery_radius_km": 7,
        "surge_enabled": False,
        "zones": [_area("Subida a La Lagunita", "surcharge", -66.826, 10.418, -66.806, 10.434, 80)],
    },
    "coupons": [("DELIVERYGRATIS", "free_delivery", 0, 15.0)],
    "hours": [(d, time(12, 0), time(22, 30)) for d in range(1, 7)],  # cierra los lunes
    "menu": [
        ("Hamburguesas", [
            ("Clásica", "Carne 150 g, queso, lechuga, tomate y salsa de la casa", 7.5, ["mas_pedido"], [PUNTO, PAPAS, EXTRAS_BURGER, QUITAR]),
            ("Doble queso", "Doble carne, doble cheddar y cebolla caramelizada", 10.5, ["mas_pedido"], [PUNTO, PAPAS, EXTRAS_BURGER]),
            ("La Brasa", "Carne, tocineta, queso de año y salsa barbecue", 11.0, ["nuevo"], [PUNTO, PAPAS, EXTRAS_BURGER]),
            ("Criolla", "Carne, plátano, queso de mano y guasacaca", 10.0, [], [PUNTO, PAPAS, EXTRAS_BURGER]),
            ("Picante", "Carne, jalapeños, pepper jack y salsa de ají", 9.5, ["picante"], [PUNTO, PAPAS, EXTRAS_BURGER]),
            ("Pollo crispy", "Pechuga empanizada, repollo y mayonesa de ajo", 8.5, [], [PAPAS, EXTRAS_BURGER, QUITAR]),
            ("Vegetal", "Medallón de garbanzo, aguacate y vegetales", 8.0, ["vegetariano"], [PAPAS, QUITAR]),
            ("Junior", "Carne 100 g y queso, para los chamos", 5.5, [], [PAPAS]),
        ]),
        ("Perros y sándwiches", [
            ("Perro caliente", "Con repollo, papitas y salsas", 3.5, [], [QUITAR]),
            ("Perro especial", "Con tocineta, queso y papitas", 5.0, [], [QUITAR]),
            ("Sándwich de pernil", "Pernil horneado en pan de la casa", 7.0, [], [PAPAS]),
        ]),
        ("Para compartir", [
            ("Papas fritas", "Porción grande", 3.5, [], []),
            ("Papas con queso y tocineta", "Cheddar fundido y tocineta", 6.0, ["mas_pedido"], []),
            ("Aros de cebolla", "Con salsa ranch", 4.5, [], []),
            ("Alitas (8)", "BBQ, búfalo o miel mostaza", 8.5, [], [("Salsa", 1, 1, [("BBQ", 0), ("Búfalo", 0), ("Miel mostaza", 0)])]),
            ("Combo familiar", "4 clásicas, 2 papas grandes y 4 refrescos", 34.0, ["descuento"], []),
        ]),
        ("Bebidas", [
            ("Refresco", "Lata 355 ml", 1.5, [], []),
            ("Té frío", "Durazno o limón", 2.0, [], []),
            ("Merengada", "Chocolate, fresa o vainilla", 4.0, [], [("Sabor", 1, 1, [("Chocolate", 0), ("Fresa", 0), ("Vainilla", 0)])]),
            ("Agua", "600 ml", 1.0, [], []),
            ("Cerveza", "Tercio", 2.0, [], []),
        ]),
        ("Postres", [
            ("Brownie con helado", "Brownie tibio y helado de vainilla", 4.5, [], []),
            ("Cheesecake", "De parchita", 4.0, ["nuevo"], []),
        ]),
    ],
}


def _cents(usd: float) -> int:
    return int(round(usd * 100))


# Fotos de la demo, ya en WebP con el tamaño final. Fuentes y licencias: demo_media/CREDITOS.md
DEMO_MEDIA = Path(__file__).parent / "demo_media"


def _file_slug(name: str) -> str:
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")


def _demo_image(tenant_id: uuid.UUID, store_slug: str, name: str, kind: str) -> str | None:
    """Copia la foto de demo a la carpeta de imágenes de la tienda y devuelve su URL."""
    src = DEMO_MEDIA / store_slug / f"{_file_slug(name)}.webp"
    if not src.is_file():
        return None
    folder = media_root() / str(tenant_id)
    folder.mkdir(parents=True, exist_ok=True)
    dest = f"{kind}-{uuid.uuid4().hex}.webp"
    shutil.copyfile(src, folder / dest)
    return f"{URL_PREFIX}/{tenant_id}/{dest}"


async def _create_store(session, data: dict) -> Tenant:  # noqa: ANN001
    tenant = Tenant(
        slug=data["slug"],
        name=data["name"],
        tagline=data["tagline"],
        cuisine=data["cuisine"],
        brand_color=data["brand_color"],
        template=data["template"],
        whatsapp=settings.demo_whatsapp or data["whatsapp"],
        address=data["address"],
        city=data["city"],
        plan=data["plan"],
        status="active",
        # Fuera de la laptop no hay simulador de R4: la demo cobra por WhatsApp hasta conectar R4.
        payment_mode=data["payment_mode"] if settings.is_dev else "whatsapp",
        prep_minutes=data["prep_minutes"],
        min_order_usd_cents=data["min_order_usd_cents"],
        free_delivery_from_usd_cents=data["free_delivery_from_usd_cents"],
        rif=data.get("rif"),
    )
    session.add(tenant)
    await session.flush()
    tid = tenant.id
    tenant.cover_url = _demo_image(tid, data["slug"], "cover", "cover")

    if data.get("r4_phone") and settings.is_dev:
        uuid_token = str(uuid.uuid4())
        session.add(
            R4Credentials(
                tenant_id=tid,
                environment="simulator",
                commerce_token_enc=encrypt(secrets.token_hex(32)),
                uuid_token_enc=encrypt(uuid_token),
                uuid_token_hash=token_hash(uuid_token),
                commerce_phone=data["r4_phone"],
                commerce_rif=data.get("rif"),
            )
        )

    for i, (name, fee, eta) in enumerate(data["zones"]):
        session.add(DeliveryZone(tenant_id=tid, name=name, fee_usd_cents=_cents(fee), eta_minutes=eta, position=i))
    gps = dict(data["gps"])
    zones_geojson = {"type": "FeatureCollection", "features": gps.pop("zones")}
    session.add(
        DeliveryPricing(
            tenant_id=tid,
            mode="route",
            store_h3=h3.latlng_to_cell(gps["store_lat"], gps["store_lng"], H3_RES),
            delivery_zones_geojson=zones_geojson,
            **gps,
        )
    )
    for code, kind, value, min_usd in data["coupons"]:
        session.add(Coupon(tenant_id=tid, code=code, kind=kind, value=value, min_order_usd_cents=_cents(min_usd)))
    for weekday, opens, closes in data["hours"]:
        session.add(BusinessHours(tenant_id=tid, weekday=weekday, opens_at=opens, closes_at=closes))

    for ci, (cat_name, products) in enumerate(data["menu"]):
        cat = Category(tenant_id=tid, name=cat_name, position=ci)
        session.add(cat)
        await session.flush()
        for pi, (pname, desc, price, tags, groups) in enumerate(products):
            product = Product(
                tenant_id=tid,
                category_id=cat.id,
                name=pname,
                description=desc,
                price_usd_cents=_cents(price),
                tags=tags,
                position=pi,
                image_url=_demo_image(tid, data["slug"], pname, "product"),
            )
            for gi, (gname, gmin, gmax, opts) in enumerate(groups):
                group = OptionGroup(tenant_id=tid, name=gname, min_select=gmin, max_select=gmax, position=gi)
                group.options = [
                    Option(tenant_id=tid, name=oname, price_delta_usd_cents=_cents(extra), position=oi)
                    for oi, (oname, extra) in enumerate(opts)
                ]
                product.option_groups.append(group)
            session.add(product)
    return tenant


async def _user(session, email: str, name: str, superadmin: bool = False) -> User:  # noqa: ANN001
    user = (await session.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None:
        user = User(email=email, full_name=name, is_superadmin=superadmin, password_hash="")
        session.add(user)
    user.password_hash = hash_password(settings.seed_password)
    await session.flush()
    return user


async def main() -> None:
    async with SessionLocal() as session:
        slugs = [LA_ESQUINA["slug"], BRASA["slug"]]
        # Las imágenes de las tiendas de demo anteriores se borran con ellas.
        old_ids = (await session.execute(select(Tenant.id).where(Tenant.slug.in_(slugs)))).scalars().all()
        for old_id in old_ids:
            shutil.rmtree(media_root() / str(old_id), ignore_errors=True)
        await session.execute(delete(Tenant).where(Tenant.slug.in_(slugs)))
        await session.flush()

        esquina = await _create_store(session, LA_ESQUINA)
        brasa = await _create_store(session, BRASA)

        await _user(session, "admin@cuadrefly.test", "Equipo CuadreFly", superadmin=True)
        owner1 = await _user(session, "dueno@laesquina.test", "Dueño La Esquina")
        owner2 = await _user(session, "dueno@brasaypan.test", "Dueña Brasa y Pan")
        session.add(Membership(user_id=owner1.id, tenant_id=esquina.id, role="owner"))
        session.add(Membership(user_id=owner2.id, tenant_id=brasa.id, role="owner"))
        # Personal de La Esquina para probar los permisos por puesto.
        kitchen = await _user(session, "cocina@laesquina.test", "Cocina La Esquina")
        cashier = await _user(session, "caja@laesquina.test", "Caja La Esquina")
        session.add(Membership(user_id=kitchen.id, tenant_id=esquina.id, role="kitchen"))
        session.add(Membership(user_id=cashier.id, tenant_id=esquina.id, role="cashier"))
        moto = await _user(session, "moto@laesquina.test", "Motorizado La Esquina")
        session.add(Membership(user_id=moto.id, tenant_id=esquina.id, role="rider"))
        await ensure_rider(session, esquina.id, moto)

        today = datetime.now(TZ).date()
        rate = (await session.execute(select(ExchangeRate).where(ExchangeRate.day == today))).scalar_one_or_none()
        if rate is None:
            session.add(ExchangeRate(day=today, rate=DEMO_RATE, source="demo"))

        await session.commit()

        n1 = sum(len(p) for _, p in LA_ESQUINA["menu"])
        n2 = sum(len(p) for _, p in BRASA["menu"])
        print(f"Listo: {esquina.name} ({n1} platos) y {brasa.name} ({n2} platos). Tasa {DEMO_RATE}.")
        print(
            "Usuarios: admin@cuadrefly.test, dueno@laesquina.test, dueno@brasaypan.test, "
            "cocina@laesquina.test, caja@laesquina.test, moto@laesquina.test"
        )
        print("Contraseña: la de SEED_PASSWORD (.env)")


if __name__ == "__main__":
    asyncio.run(main())
