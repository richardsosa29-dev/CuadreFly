"""Piezas geográficas que comparten el motor de precios y el seguimiento."""

from pydantic import BaseModel, Field, model_validator

# Hexágonos H3 de unos 0,5 km de lado.
H3_RES = 8


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)

    @model_validator(mode="after")
    def _round(self) -> "Point":
        # 5 decimales ≈ 1 m: el mismo pin siempre es el mismo punto.
        self.lat, self.lng = round(self.lat, 5), round(self.lng, 5)
        return self
