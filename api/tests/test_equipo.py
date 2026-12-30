"""Reglas del equipo: quién puede dar qué puesto."""

from .conftest import add_member, login


def test_gerente_solo_maneja_caja_y_cocina(owner):
    email, temp, _ = add_member(owner, "manager")
    gerente = login(email, temp)
    team = gerente.get("/api/panel/laesquina/team").json()
    assert team["assignable_roles"] == ["cashier", "kitchen", "rider"]
    r = gerente.post("/api/panel/laesquina/team", json={"email": "x.dueno@laesquina.test", "full_name": "Xx Yy",
                                                        "role": "owner"})
    assert r.status_code == 403
    dueno = next(m for m in team["members"] if m["role"] == "owner")
    assert gerente.patch(f"/api/panel/laesquina/team/{dueno['id']}", json={"role": "kitchen"}).status_code == 403


def test_nadie_se_cambia_a_si_mismo_ni_deja_la_tienda_sin_dueno(owner):
    yo = next(m for m in owner.get("/api/panel/laesquina/team").json()["members"] if m["is_you"])
    assert owner.patch(f"/api/panel/laesquina/team/{yo['id']}", json={"role": "kitchen"}).status_code == 409
    assert owner.delete(f"/api/panel/laesquina/team/{yo['id']}").status_code == 409


def test_cuenta_de_otro_comercio_no_recibe_clave_nueva(owner):
    r = owner.post("/api/panel/laesquina/team", json={"email": "dueno@brasaypan.test", "full_name": "Ya existe",
                                                      "role": "cashier"})
    assert r.status_code == 201 and r.json()["temp_password"] is None
    member_id = r.json()["member"]["id"]
    try:
        assert owner.post(f"/api/panel/laesquina/team/{member_id}/reset-password").status_code == 409
    finally:
        assert owner.delete(f"/api/panel/laesquina/team/{member_id}").status_code == 204


def test_plantilla_solo_valida_y_solo_el_dueno(owner):
    url = "/api/panel/laesquina/settings/identity"
    assert owner.patch(url, json={"template": "inventada"}).status_code == 422
    assert login("caja@laesquina.test").patch(url, json={"template": "brasa"}).status_code == 403
    before = owner.get(url).json()["template"]
    try:
        assert owner.patch(url, json={"template": "vitrina"}).json()["template"] == "vitrina"
        assert owner.get("/api/public/stores/laesquina").json()["store"]["template"] == "vitrina"
    finally:
        owner.patch(url, json={"template": before})
