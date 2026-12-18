"""Zona de contacto: se guarda, el robot no, y solo el superadmin la ve."""

import uuid

import httpx

from .conftest import BASE_URL, client


def test_solicitud_se_guarda_y_la_ve_el_superadmin(admin):
    negocio = f"Arepas {uuid.uuid4().hex[:6]}"
    r = client().post("/api/public/contact", json={"name": "Ana Prueba", "business": negocio, "phone": "0412-555-1234",
                                                   "city": "Valencia", "message": "Quiero ver una demo"})
    assert r.status_code == 201
    rows = admin.get("/api/admin/contacts").json()
    row = next(c for c in rows if c["business"] == negocio)
    assert row["phone"] == "584125551234" and row["status"] == "new"
    assert admin.patch(f"/api/admin/contacts/{row['id']}", json={"status": "done"}).json()["status"] == "done"


def test_robot_no_se_guarda(admin):
    negocio = f"Robot {uuid.uuid4().hex[:6]}"
    r = client().post("/api/public/contact", json={"name": "Bot Bot", "business": negocio, "phone": "0412-555-1234",
                                                   "website": "http://spam.example"})
    assert r.status_code == 201
    assert all(c["business"] != negocio for c in admin.get("/api/admin/contacts").json())


def test_sin_cabecera_y_datos_malos():
    bare = httpx.post(BASE_URL + "/api/public/contact", json={"name": "Ana", "business": "Arepas", "phone": "0412-555-1234"})
    assert bare.status_code == 403
    assert client().post("/api/public/contact", json={"name": "Ana", "business": "Arepas", "phone": "123"}).status_code == 422


def test_dueno_no_ve_los_contactos(owner):
    assert owner.get("/api/admin/contacts").status_code == 403
