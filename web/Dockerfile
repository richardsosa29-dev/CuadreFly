# Producción: compila la web y la sirve con nginx, que además reenvía /api a la API.
# En la laptop no se usa: docker-compose.yml corre Vite en modo desarrollo.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Dominio de las tiendas: laesquina.<VITE_ROOT_DOMAIN>
ARG VITE_ROOT_DOMAIN=cuadrefly.app
ENV VITE_ROOT_DOMAIN=$VITE_ROOT_DOMAIN
# WhatsApp de ventas de la página principal (formato 58412…). Opcional.
ARG VITE_SALES_WHATSAPP=
ENV VITE_SALES_WHATSAPP=$VITE_SALES_WHATSAPP
# Mosaicos del mapa (TileJSON con el esquema OpenMapTiles). Vacío: OpenFreeMap, gratis y sin clave.
ARG VITE_MAP_TILES_URL=
ENV VITE_MAP_TILES_URL=$VITE_MAP_TILES_URL
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/healthz || exit 1
