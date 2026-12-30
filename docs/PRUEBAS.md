# Cómo probar CuadreFly en tu computadora

Guía paso a paso: encender la demo, cargar los datos y probar con cada usuario. Cada prueba dice qué hacer y qué deberías ver. Si algo no se ve así, anótalo con la hora y el usuario.

## 1. Antes de empezar (solo la primera vez)

1. Instala **Docker Desktop** y ábrelo. Espera a que diga «Engine running».
2. Abre PowerShell y entra a la carpeta del proyecto:

   ```powershell
   cd C:\dev\cuadrefly
   ```

3. Usa **Chrome** para las pruebas. Para ver dos usuarios a la vez, abre el segundo en una ventana de incógnito (Ctrl+Shift+N) o en otro perfil de Chrome: cada ventana guarda su propia sesión.

## 2. Encender la aplicación

```powershell
docker compose up -d
```

La primera vez tarda unos minutos, porque descarga e instala todo. Para ver que está lista:

```powershell
docker compose ps
```

Los servicios `db`, `redis`, `api` y `web` deben decir `Up`. Si `api` se reinicia una y otra vez, mira el error con `docker compose logs api --tail 50`.

## 3. Cargar los datos de prueba

```powershell
docker compose exec api python -m app.seed
```

Debe terminar con «Listo: Arepera La Esquina (31 platos) y Brasa y Pan (23 platos)». Crea las dos tiendas con sus menús, fotos y portadas, los usuarios y la tasa BCV del día. Si lo vuelves a correr, esas dos tiendas quedan como nuevas: se borran sus pedidos y lo que hayas cambiado en ellas.

La contraseña de todos los usuarios de prueba está en el archivo `.env.example`, en la línea `SEED_PASSWORD`.

| Usuario | Puesto | Qué puede hacer |
| --- | --- | --- |
| admin@cuadrefly.test | Superadmin | Todas las tiendas, altas, estados y dominios |
| dueno@laesquina.test | Dueño de La Esquina | Todo en su tienda: pedidos, caja, pagos, menú, mi tienda, entrega y equipo |
| caja@laesquina.test | Caja de La Esquina | Pedidos (también el pedido manual), pagos y agotados |
| cocina@laesquina.test | Cocina de La Esquina | Pedidos (preparar y listo) y agotados |
| moto@laesquina.test | Motorizado de La Esquina | Solo sus entregas, en http://localhost:5173/moto. No entra al panel |
| dueno@brasaypan.test | Dueño de Brasa y Pan | Todo lo de su plan, **Arranque** (cobra por WhatsApp, sin Pago Móvil, caja del día ni zonas) |

Los clientes de la tienda no tienen usuario: compran sin registrarse.

## 4. Cómo cargar cada página

| Qué | Dirección |
| --- | --- |
| Página de venta de CuadreFly | http://localhost:5173 |
| Índice de la demo (accesos rápidos) | http://localhost:5173/demo |
| Tienda La Esquina | http://localhost:5173/t/laesquina o http://laesquina.localhost:5173 |
| Tienda Brasa y Pan | http://localhost:5173/t/brasaypan o http://brasaypan.localhost:5173 |
| Panel (restaurantes y superadmin) | http://localhost:5173/panel |
| Banco simulado (R4) | http://localhost:5173/banco |
| Documentación de la API | http://localhost:8010/docs (o el puerto de `API_PORT` en `.env`) |
| Buzón de prueba (correos de la demo) | http://localhost:8025 |

- **Ver como teléfono en la computadora:** en Chrome pulsa F12 y luego Ctrl+Shift+M; arriba elige un modelo (por ejemplo iPhone 12 Pro).
- **En un teléfono de verdad:** enciende el túnel temporal y usa la dirección que te da:

  ```powershell
  docker compose --profile tunel up -d tunel
  docker compose logs tunel | Select-String trycloudflare
  ```

  Agrégale `/t/laesquina` para la tienda o `/panel` para el panel. Cada vez que arranca, la dirección cambia; si deja de abrir, pide otra con `docker compose --profile tunel up -d --force-recreate tunel`. Mientras está encendido cualquiera con la dirección ve la demo: apágalo al terminar con `docker compose stop tunel`.
- **Si una página se ve vieja** después de actualizar el código: Ctrl+Shift+R (recarga sin caché). Si sigue igual, `docker compose restart web`.

## 5. Pruebas por usuario

Hazlas en este orden: el cliente genera los pedidos que luego atienden la cocina, la caja y el dueño.

### 5.1 Visitante: página de venta

1. Abre http://localhost:5173. Arriba ves la portada con el teléfono que muestra una tienda.
2. En **Cuatro plantillas**, toca Carta, Mostrador, Brasa y Vitrina: cambia la imagen. «Abrir la tienda …» lleva a la tienda de ejemplo con ese diseño.
3. Abre y cierra las preguntas frecuentes. Pulsa el botón de contacto: abre WhatsApp.
4. Repite en vista de teléfono (F12 → Ctrl+Shift+M): nada se sale de la pantalla.

Los precios de los planes ($15, $35 y $90 al mes) se cambian en `PLANS`, en `web/src/landing/Landing.tsx`; con `null`, el botón dice «Preguntar el precio». Las imágenes son capturas de la aplicación: si cambia una pantalla que sale ahí, hay que capturarla de nuevo.

### 5.2 Cliente: comprar en La Esquina (con Pago Móvil)

Hazlo en vista de teléfono.

1. Abre http://localhost:5173/t/laesquina.
2. **Portada:** La Esquina usa la plantilla **Carta**: el nombre en grande, si está abierto y cuánto tarda el delivery, las categorías y dos fotos de lo más pedido. Al tocar una foto se abre ese plato.
3. **Buscar:** en «Buscar un plato» escribe «queso»: solo quedan los platos con queso. Borra el texto.
4. **Categorías:** baja por el menú. La barra de categorías se queda fija arriba y se pinta la categoría que estás viendo. Toca «Bebidas»: baja directo a esa sección.
5. **Precios:** cada plato muestra su precio en dólares y en bolívares. Cambia a **Pick-up**: arriba dice en cuánto está listo.
6. **Agregar:** toca «Reina pepiada». Elige la masa (obligatoria) y un extra. Pulsa **Agregar**: abajo aparece «Ver pedido · 1 producto».
7. Agrega algo más hasta pasar de $5 (el pedido mínimo). Pulsa **Ver pedido**.
8. **Carrito:** cambia cantidades con − y +. Prueba el cupón `BIENVENIDO` (10 % desde $5). La barra de delivery gratis se llena según el total.
9. Pulsa **Continuar**. Elige **Delivery** y una zona, escribe dirección, nombre, teléfono y cédula, y elige **Pago Móvil**.
10. **Pago:** ves el monto exacto en Bs en una tarjeta oscura y el tiempo que queda con la tasa congelada (15 minutos). Pulsa **«Demo: simular el Pago Móvil desde el banco»**. En segundos dice que está pagado.
11. **Seguimiento:** la página «Seguir mi pedido» muestra el estado y una barra de avance. Déjala abierta: cambia sola cuando el restaurante mueve el pedido (5.4).

Prueba también:
- Al final de la página, toca **Escribir por WhatsApp**: abre una conversación con el número de prueba.
- El pie muestra la dirección, las zonas de delivery con su precio, los pagos y la tasa BCV.
- En la computadora, el menú se ve en dos columnas.

Límite contra pedidos falsos:
- Con el mismo teléfono envía 3 pedidos por WhatsApp sin que el restaurante los atienda. El cuarto avisa que ya tienes 3 esperando respuesta, y el carrito no se pierde.
- En el panel pasa uno a **En preparación**: ese teléfono puede pedir otra vez.

### 5.3 Cliente: comprar en Brasa y Pan (cobro por WhatsApp)

1. Abre http://localhost:5173/t/brasaypan: usa la plantilla **Mostrador**, con su color verde, un plato estrella arriba y el menú en fotos grandes.
2. Agrega una «Clásica»: elige el punto de la carne y el acompañante.
3. En el carrito prueba el cupón `DELIVERYGRATIS` (desde $15).
4. Continúa y envía el pedido: se abre WhatsApp con el pedido escrito. El pago se coordina por ese chat.
5. Los lunes Brasa y Pan está cerrada: bajo el nombre dice cuándo abre y se puede programar el pedido.

### 5.4 Cocina (cocina@laesquina.test)

1. En una ventana de incógnito abre http://localhost:5173/panel y entra con **cocina@laesquina.test**.
2. Llegas directo a **Pedidos**. Pulsa **Activar sonido**.
3. Desde la ventana del cliente haz otro pedido pagado (5.2). En el panel suena, aparece el cartel «Pedido nuevo #…» y la pestaña dice «(1)».
4. Pasa el pedido a **En preparación** y luego a **Listo**: la tarjeta cambia de columna y de color, y la página de seguimiento del cliente se actualiza sola.
5. Abre **Menú** y marca un plato como **agotado**. En la tienda aparece en gris con «Agotado» y no se puede agregar. Vuelve a activarlo.
6. Comprueba lo que **no** puede hacer: no ve Caja, Pagos, Mi tienda ni Entrega; no puede cambiar precios, cancelar pedidos ni crear pedidos manuales.

### 5.5 Caja (caja@laesquina.test)

1. Entra con **caja@laesquina.test**.
2. **Pedido manual:** en Pedidos pulsa **Nuevo pedido**.
   - Toca «Chicha» dos veces: el ticket muestra 2.
   - Toca «Reina pepiada», elige la masa y un extra, y pulsa **Agregar**.
   - Cambia a **Delivery**, elige la zona y escribe la dirección: el total suma el delivery.
   - Escribe nombre y teléfono, elige la forma de pago y pulsa **Crear pedido**. Aparece en «Nuevos» con la etiqueta **Caja**, y en la cocina suena el aviso.
   - Funciona aunque la tienda esté cerrada o el pedido no llegue al mínimo.
3. **Pago que no calza:**
   - Como cliente, crea un pedido con Pago Móvil y **no** pulses el botón de simular. Anota el monto en Bs.
   - Abre http://localhost:5173/banco y manda un pago a La Esquina con **otra cédula** y ese monto exacto. Anota la referencia y el teléfono.
   - En el panel, la pestaña **Pagos** lo muestra como «sin pedido».
   - En la pantalla de pago del cliente escribe la **referencia completa** y el **teléfono** usados en /banco y pulsa «Validar pago»: el pedido queda pagado.
   - Deben fallar: con solo 4 dígitos pide la referencia completa; con otro teléfono no lo asocia; al sexto intento seguido pide esperar.
4. Comprueba que **no** ve la Caja del día, Mi tienda ni Entrega, y que en Menú solo marca agotados.

### 5.6 Dueño de La Esquina (dueno@laesquina.test)

1. Entra con **dueno@laesquina.test**. Llegas a **Inicio**: estado de la tienda, ventas y pedidos de hoy, «Pon tu tienda a punto» y lo más pedido.
2. **Pedidos:** puede hacer todo lo de cocina y caja, y además **cancelar** un pedido. Un pedido sin avanzar por 30 minutos se marca en rojo con «Atrasado».
3. **Caja:** ventas del día en $ y Bs, ticket promedio, cobros por método y ventas por hora. Con las flechas ve días anteriores. Los pedidos cancelados no cuentan.
4. **Pagos:** lo cobrado hoy por Pago Móvil y los pagos sin pedido.
5. **Menú:**
   - Crea la categoría «Prueba» con +. Cámbiale el nombre tocando el título y ocúltala con el interruptor.
   - Pulsa **Nuevo plato**: nombre, descripción, precio (muestra cuánto es en Bs), costo con su margen, etiquetas y una foto de tu computadora.
   - En **Opciones** agrega el grupo «Tamaño», márcalo como obligatorio y agrega «Porción» y «Entero +$15». Pulsa **Crear plato**.
   - Abre la tienda: el plato aparece con su foto y sus opciones. Cambia el precio en el panel y recarga la tienda: se actualiza.
   - Una categoría con platos no se puede borrar.
   - **Importar desde Excel:** descarga la plantilla, llénala, súbela, revisa la vista previa y aplica.
6. **Mi tienda:**
   - Elige otra **plantilla** (Carta, Mostrador, Brasa o Vitrina). La vista previa es tu tienda real con ese diseño: puedes tocarla y recorrerla. Los clientes no ven el cambio hasta que guardas.
   - Cambia el color: la vista previa se actualiza. Sube un logo y una portada.
   - Pulsa **Guardar y publicar** y recarga la tienda: la plantilla y el color nuevos ya se ven, y el logo aparece junto al nombre.
7. **Dominio propio** (abajo, en Mi tienda):
   - Escribe `pedidos.laesquina.localhost` y pulsa **Conectar dominio**. Muestra el registro CNAME a crear y el estado «pendiente».
   - La aprobación la hace el superadmin (5.8). Una vez aprobado, abre http://pedidos.laesquina.localhost:5173: la tienda abre en ese dominio.
8. **Entrega:**
   - Agrega una zona, cambia el pedido mínimo o cierra un día, y guarda. La tienda lo usa de inmediato.
   - Apaga «Recibir pedidos» y guarda: la tienda dice que está cerrada. Vuelve a encenderlo.
9. **Equipo:**
   - Agrega a «Pedro Prueba», `pedro@laesquina.test`, como **Cocina**. Aparece su contraseña temporal una sola vez: cópiala y pulsa «Ya la compartí». En la lista sale con «Aún no entra».
   - En otra ventana entra con ese correo y esa contraseña: pide cambiarla y luego ve solo Pedidos y Menú.
   - Vuelve al dueño y cámbiale el puesto a **Caja**: al recargar, Pedro ve también Pagos.
   - Pulsa **Nueva contraseña**: la anterior deja de servir y aparece otra temporal.
   - Agrega a `dueno@brasaypan.test` como Caja: como ya tiene cuenta, no se crea contraseña y sale «También en otro comercio». A esa persona no se le puede generar contraseña desde aquí.
   - Pulsa **Quitar** y confirma: esa persona ya no entra a La Esquina.
   - Tu propia fila (marcada «Tú») no se puede cambiar, y la tienda nunca se queda sin dueño.
   - Al final, pulsa **Activar código por correo** y confirma el que llega a http://localhost:8025. Sal y vuelve a entrar: ahora te pide un código. Para apagarlo pide tu contraseña.

### 5.7 Dueño de Brasa y Pan (dueno@brasaypan.test)

1. Entra con **dueno@brasaypan.test**. Solo ve su tienda: no hay forma de entrar a La Esquina (prueba abrir http://localhost:5173/panel/laesquina: lo devuelve).
2. Su tienda está en el plan **Arranque**; el plan se lee arriba, bajo el nombre (La Esquina está en Crece):
   - **Inicio** no muestra las ventas de hoy: ofrece el plan Crece.
   - **Caja** y **Pagos** explican qué trae Crece, con el botón «Pasar a Crece, $35 al mes», que abre WhatsApp con el mensaje escrito.
   - **Entrega** permite una sola tarifa de delivery.
3. El menú, los pedidos, Mi tienda, los horarios y Equipo funcionan igual que en 5.6.

### 5.7b Gerente

1. Como dueño de La Esquina, agrega a alguien como **Gerente** (5.6, paso 9) y entra con esa cuenta.
2. Ve todo el panel, también **Equipo**, pero solo puede agregar, cambiar o quitar a **Caja** y **Cocina**: no da el puesto de dueño ni de gerente, y no toca al dueño.

### 5.8 Superadmin (admin@cuadrefly.test)

1. Entra con **admin@cuadrefly.test**. Después de la contraseña pide un código: ábrelo en el buzón de prueba, http://localhost:8025 (ahí llegan todos los correos de la demo; ninguno sale a internet).
   - Con un código equivocado avisa; a los 5 se bloquea 15 minutos.
   - «Enviar otro código» anula el anterior. Un código usado o de más de 10 minutos no sirve.
   - Ya adentro, puede elegir cualquier tienda y ver su panel completo.
2. Pulsa **Tiendas** (o abre http://localhost:5173/panel/admin):
   - Filtra por estado (prueba, activa, suspendida).
   - **Crea una tienda** con su dueño. La contraseña temporal aparece una sola vez: cópiala. Sal y entra con ese dueño: le pide cambiarla.
   - **Suspende** esa tienda y entra con su dueño: el panel avisa que está suspendida y su página no abre. Vuelve a activarla.
   - **Cambia el plan** de Brasa y Pan a Crece y entra como su dueño: aparecen la caja y las zonas. Al devolverla a Arranque pide confirmar; no se borra nada, las zonas de más dejan de ofrecerse y vuelven si la tienda regresa a Crece.
   - **Cadena** admite hasta 5 tiendas del mismo dueño: con la sexta, avisa y no cambia el plan.
3. **Dominios propios** (en la misma página): aparece el dominio pedido en 5.6, «por revisar».
   - Pulsa **Comprobar DNS**, luego **Aprobar**.
   - Abre http://pedidos.laesquina.localhost:5173: la tienda abre en ese dominio.
   - Prueba también **Rechazar** con una nota: el dueño la ve en Mi tienda.
4. En el teléfono (vista de teléfono) la lista de tiendas se ve como tarjetas, sin salirse de la pantalla.

### 5.9 Delivery por GPS (La Esquina)

Si ya tenías la aplicación instalada, vuelve a encenderla con `docker compose up -d --build` y carga otra vez los datos (sección 3).

1. **Cliente:** en La Esquina agrega un plato, pulsa «Continuar» y deja **Delivery**. Pulsa «Usar mi ubicación» o toca el
   mapa. Si estás lejos de Las Mercedes dirá que no llegan hasta ahí: toca un punto cercano. Verás la ruta, los km, el
   tiempo y el precio en $ y Bs. «Ver cómo se calcula» muestra cada parte.
2. Haz el pedido en efectivo y deja abierta la página del pedido.
3. **Caja:** en Pedidos pulsa «Preparar» y «Marcar listo». Luego «Motorizado» y «Simular el recorrido»: la moto sale sola,
   avisa cada segundo y termina «afuera».
4. En la página del cliente la moto avanza por la ruta. Al pulsar «Entregado», el mapa desaparece.
5. **Moto real:** sigue la sección 5.10.
6. **Dueño:** Entrega, «Delivery por GPS». Toca el mapa para probar precios, dibuja una zona, mueve sus esquinas y activa
   «Vista Hexágonos H3 / Demanda». Nada cambia en la tienda hasta pulsar «Guardar».

Brasa y Pan está en Arranque: sigue con su tarifa única y el panel le ofrece pasar a Crece.

### 5.10 Modo motorizado

Si ya tenías la aplicación instalada: `docker compose up -d --build` y carga otra vez los datos (sección 3).

**Alguien del equipo**
1. **Cliente:** haz un pedido con pin, elige «Efectivo en $» y en «¿Con cuánto pagas?» escribe 50.
2. **Caja:** «Preparar», «Motorizado» y toca «Motorizado La Esquina».
3. **Motorizado:** en una ventana de incógnito entra a http://localhost:5173/moto con **moto@laesquina.test**. Ve la dirección,
   la ruta, cuánto cobra y el vuelto. Si intenta abrir `/panel`, vuelve a sus entregas.
4. Pulsa «Llegué al local». El siguiente botón espera a que la caja pulse «Marcar listo».
5. «Iniciar viaje hacia el cliente»: desde ahí el cliente ve la moto. «Estoy afuera» también le avisa. «Marcar como entregado» cierra.

**Alguien sin cuenta**
1. En «Motorizado» pulsa «Copiar enlace» o «Enviar ruta por WhatsApp». Abre solo ese pedido.
2. «Anular enlaces enviados», o asignar a otra persona, deja sin efecto los anteriores. Al entregar vence solo.

**Código de entrega:** Entrega, «Pedir un código al entregar» y «Guardar». En los pedidos nuevos el cliente ve 4 dígitos y el
motorizado los necesita para cerrar. A los 5 intentos fallidos se bloquea, y la caja lo cierra desde el panel.

**Sin señal:** en el teléfono del motorizado activa el modo avión. Dice «Reconectando señal…», y lo que marque se envía al volver.

**En un teléfono real** hace falta https (el túnel) y dar permiso de ubicación. El navegador solo comparte el GPS con la página
a la vista: mientras usa Waze o Google Maps, el cliente ve la última posición. Quien tiene cuenta puede instalar el acceso
directo desde la lista de entregas.

### 5.11 Cuadre y abonos a motorizados

Con **dueno@laesquina.test**. El banco es simulado: no se mueve dinero.

1. **Equipo → «Motorizados: abonos y comisión»:** edita a «Motorizado La Esquina» y carga su cédula y su teléfono con banco, o
   una cuenta de 20 dígitos. Si los dígitos de control no cuadran, avisa. También puedes agregar a uno que no usa la app.
2. **Entrega:** elige la comisión que retienes (porcentaje, monto fijo o ninguna).
3. Entrega un pedido en efectivo (5.10) y abre **Caja → Motorizados**: dice cuánto debe entregar, ya descontada su ganancia.
4. «Recibir efectivo» → «Entrega $… y se queda con su ganancia» → «Registrar entrega en caja»: queda «Al día».
5. «Movimientos» → «Hacer un ajuste»: un bono por lluvia. Ahora la tienda le debe.
6. «Abonar»: revisa datos, tasa y total, escribe la contraseña y confirma. Queda «Pagado» con su referencia.
7. En http://localhost:5173/banco elige «Rechazarlos», «Dejarlos en espera» o «Cortar la conexión», y abona otra vez. Un rechazo
   devuelve el saldo. En espera, el banco simulado puede confirmar o rechazar después.
8. **moto@laesquina.test** en `/moto` → «Mis ganancias»: su saldo, el efectivo que lleva y sus abonos.
9. **caja@laesquina.test** ve Caja solo con el cuadre: recibe efectivo, pero no abona. El gerente prepara; el dueño autoriza.

### 5.12 Conectar R4 a una tienda

Con **dueno@laesquina.test**, en **Mi tienda → «Pago Móvil con R4 Conecta»**. Es la demo: **no pegues un token real**.

1. «Ver mi token de avisos» pide tu contraseña y lo muestra para copiarlo.
2. «Probar conexión» contesta al momento.
3. Apaga «Cobrar con Pago Móvil en la tienda»: en la tienda el pago pasa a coordinarse por WhatsApp. Enciéndelo de nuevo.
4. «Crear otro» token apaga el cobro en línea; en la demo puedes encenderlo enseguida.
5. El gerente ve la conexión, pero no puede cambiarla.

## 6. Pruebas generales

### Tienda instalable y sin conexión
Hazlo en **Chrome** (el navegador integrado de Claude no permite instalar ni funcionar sin conexión).
1. Abre http://laesquina.localhost:5173 y espera unos segundos: la tienda guarda el menú y los platos.
2. Arriba aparece la tarjeta «Ten Arepera La Esquina a un toque». Pulsa **Instalar**: se abre en su propia ventana con el ícono de la tienda.
3. Agrega algo al carrito. Pulsa F12 → pestaña **Network** → cambia «No throttling» por **Offline**.
4. Recarga: aparece la franja «Sin conexión», el menú se ve y el carrito sigue ahí. Abre un plato y agrégalo: también funciona.
5. Ve a la entrega: el botón dice «Sin conexión · tu pedido te espera». Vuelve a **No throttling**: el botón se activa solo.
6. «Ahora no» oculta la tarjeta. Para verla de nuevo: F12 → Application → Local storage → borra `cf.install.hidden.laesquina`.

En un teléfono real, instalar y abrir sin señal necesita HTTPS: usa el túnel (sección 4).

### Pantallas de distintos tamaños
Con F12 → Ctrl+Shift+M prueba iPhone SE (375), un Android angosto (360) y una tablet (768), y también la pantalla completa. En ninguna debe aparecer desplazamiento hacia los lados ni textos cortados: tienda, carrito, pago, panel y superadmin.

### Accesibilidad
- **Letra grande:** en el teléfono sube el tamaño de letra del sistema; en Chrome: Configuración → Apariencia → Tamaño de fuente → Muy grande. Todo crece y nada se tapa.
- **Teclado:** en la tienda llega a un plato con Tab y ábrelo con Enter. Tab da la vuelta dentro de la ficha; Escape la cierra y vuelves al plato.
- **Menos movimiento:** en Windows, Configuración → Accesibilidad → Efectos visuales → apaga «Efectos de animación». Las animaciones desaparecen.

## 6b. Pruebas automáticas

Corren en un **ambiente de pruebas aislado** (`docker-compose.test.yml`): la app compilada como en producción, con su propia base de datos en memoria. No toca la demo ni producción. Se abre en http://localhost:8090.

```powershell
docker compose -f docker-compose.test.yml up -d --build
docker compose -f docker-compose.test.yml exec api python -m app.seed
```

| Qué | Comando | Qué revisa |
| --- | --- | --- |
| API y seguridad (pytest, 81 pruebas, ~1 minuto) | `docker compose -f docker-compose.test.yml --profile pruebas run --rm --build api-tests` | Permisos decididos por el servidor, cookie de sesión, CSRF, «Salir», bloqueo de ingresos, contraseñas temporales que vencen, hashes, código por correo, límite de pedidos, equipo, contacto, Google, límites de cada plan, precio del delivery y modo motorizado |
| De punta a punta (Playwright, 33 pruebas, ~4 minutos) | `docker compose -f docker-compose.test.yml --profile pruebas run --rm e2e` | Un cliente compra en Android y en iPhone, paga con Pago Móvil; cocina, caja y dueño usan el panel; «Salir»; permisos; las cuatro plantillas; el cambio de plan; el delivery en el mapa y la entrega del motorizado, también sin señal |
| Carga (k6, ~5 minutos) | `docker compose -f docker-compose.test.yml --profile pruebas run --rm carga` | 300 clientes a la vez abren la tienda, miran platos, cotizan y piden. Con `-e PICO=1000` prueba con más; con `-e RAPIDA=1` dura un minuto |

- Si una prueba de punta a punta falla, Playwright deja capturas y un video paso a paso en `e2e/test-results/` y un reporte en `e2e/reporte/index.html`.
- La prueba de carga crea pedidos en La Esquina (abre de 7:00 a 23:00). Fuera de ese horario los pedidos se rechazan por estar cerrada.
- Para apagar el ambiente y borrar sus datos: `docker compose -f docker-compose.test.yml down -v`.

### Resultado de la prueba de carga (18 de diciembre de 2026)

En la laptop de desarrollo (Docker Desktop, API con 2 procesos), cada cliente virtual se comporta como una persona: abre la tienda, mira un plato, a veces cotiza y a veces pide, con pausas de lectura.

| Clientes a la vez | Peticiones por segundo | Errores | 95 % de las respuestas en | Pedidos creados |
| --- | --- | --- | --- | --- |
| 300 | 55 | 0 % | 42 ms | 453 de 453 |
| 1.000 | 163 | 0 % | 1,27 s | 1.293 de 1.293 |

- Hasta unos **500–700 clientes a la vez** la app responde rápido (menos de 1 s). Con 1.000 no falla, pero se pone lenta.
- Como referencia, un restaurante con mucho movimiento tiene 20–50 clientes mirando su tienda al mismo tiempo en hora pico: el servidor recomendado (2 vCPU, 4 GB) alcanza para decenas de restaurantes.
- Para crecer: subir los procesos de la API (`--workers`) y la memoria del servidor, en ese orden. Hay que repetir la prueba en el servidor real, porque la laptop no es igual.

## 7. Problemas comunes

| Pasa esto | Haz esto |
| --- | --- |
| La página no carga | `docker compose ps`; si algo no está «Up», `docker compose up -d` |
| Quiero ver los errores de la API | `docker compose logs api --tail 50` |
| Al entrar dice «Demasiados intentos» | Espera 15 minutos, o borra los contadores con `docker compose exec redis redis-cli FLUSHDB` |
| Los platos salen sin foto | Corre de nuevo el seed (paso 3) |
| Quiero empezar de cero | `docker compose exec api python -m app.seed` |
| `port is already allocated` en el 8010 | Otro proyecto usa ese puerto: pon `API_PORT=8011` en `.env` y repite `docker compose up -d` |
| Al pedir dice «demasiados pedidos desde tu conexión» | En la demo todos cuentan como una sola conexión (10 pedidos en 10 minutos). Espera, o borra los contadores con `docker compose exec redis redis-cli FLUSHDB` (cierra las sesiones abiertas) |
| Algo se ve raro después de actualizar el código | Ctrl+Shift+R; si sigue, `docker compose restart api web` |
| `pedidos.laesquina.localhost` no abre | El dominio tiene que estar aprobado por el superadmin (5.8) |

## 8. Apagar

```powershell
docker compose down
```

Los datos se conservan. Para borrar también la base de datos usa `docker compose down -v`; después tendrás que repetir el paso 3.
