# Cómo probar CuadreFly en tu computadora

## 1. Antes de empezar (solo la primera vez)

1. Instala **Docker Desktop** y ábrelo. Espera a que diga «Engine running».
2. Abre PowerShell y entra a la carpeta del proyecto:

   ```powershell
   cd C:\dev\cuadrefly
   ```

## 2. Encender la aplicación

```powershell
docker compose up -d
```

La primera vez tarda unos minutos, porque descarga e instala todo. Para ver que está lista:

```powershell
docker compose ps
```

Los cuatro servicios (`db`, `redis`, `api` y `web`) deben decir `Up`.

## 3. Cargar los datos de prueba

```powershell
docker compose exec api python -m app.seed
```

Este comando crea las tiendas La Esquina y Brasa y Pan, con sus menús y sus usuarios. Si lo vuelves a correr, todo queda como nuevo: se borran las tiendas y los pedidos de prueba que hayas creado.

La contraseña de todos los usuarios de prueba está en el archivo `.env.example`, en la línea `SEED_PASSWORD`.

| Usuario | Puesto |
| --- | --- |
| admin@cuadrefly.test | Superadmin (ve todas las tiendas) |
| dueno@laesquina.test | Dueño de La Esquina |
| caja@laesquina.test | Caja de La Esquina |
| cocina@laesquina.test | Cocina de La Esquina |
| dueno@brasaypan.test | Dueño de Brasa y Pan |

## 4. Direcciones

| Qué | Dónde |
| --- | --- |
| Tienda La Esquina | http://localhost:5173/t/laesquina |
| Tienda Brasa y Pan | http://localhost:5173/t/brasaypan |
| Panel | http://localhost:5173/panel |
| Banco simulado (R4) | http://localhost:5173/banco |
| API (documentación) | http://localhost:8010/docs |

Consejo: abre la tienda en una ventana normal y el panel en una ventana de incógnito (Ctrl+Shift+N). Así ves al cliente y al restaurante a la vez.

## 5. Recorridos para probar

### Pedido con Pago Móvil (lo principal)
1. Entra al panel como **dueno@laesquina.test** y pulsa «Activar sonido».
2. En la otra ventana abre la tienda La Esquina. Agrega platos por más de $5 y pulsa la barra «Ver carrito».
3. Pulsa «Continuar». Elige Pick-up o Delivery, escribe nombre, teléfono y cédula, y en «¿Cómo vas a pagar?» elige **Pago Móvil**.
4. En la pantalla de pago verás el monto exacto en Bs. Pulsa **«Demo: simular el Pago Móvil desde el banco»**.
5. En segundos el pedido queda pagado. En el panel suena y aparece el cartel **«Pedido nuevo #…»**, y la pestaña del navegador muestra «(1)».
6. Mueve el pedido por las columnas: En preparación, Listo y Entregado. La página de seguimiento del cliente se actualiza sola.

### Pago que no calza y referencia
1. Crea otro pedido con Pago Móvil, pero **no** pulses el botón de simular. Anota el monto en Bs.
2. Abre http://localhost:5173/banco y manda un pago a La Esquina con **otra cédula** y ese monto exacto. Anota la referencia y el teléfono que te muestra.
3. Ese pago queda «sin pedido» en la pestaña **Pagos** del panel.
4. Vuelve a la pantalla de pago del cliente. Escribe la **referencia completa del pago** y el **teléfono** que usaste en /banco, y pulsa «Validar pago». El pedido queda pagado.
5. Prueba también los casos que deben fallar:
   - con solo 4 dígitos, te pide la referencia completa;
   - con un teléfono equivocado, no lo asocia;
   - al sexto intento seguido, te pide esperar.

### Puestos del personal
Usa «Salir» en el panel y entra con cada usuario:
- **cocina@laesquina.test:** solo ve Pedidos y Menú. Puede pasar pedidos a «En preparación» y «Listo» y marcar platos como agotados. No puede cambiar precios ni cancelar.
- **caja@laesquina.test:** ve Pedidos, Pagos y Menú. No ve la Caja del día ni cambia precios.
- **dueno@laesquina.test:** lo ve todo, también la **Caja** con las ventas del día.

### Superadmin
1. Entra como **admin@cuadrefly.test** y pulsa «Tiendas».
2. Crea una tienda. La contraseña temporal del dueño aparece una sola vez: cópiala. Al entrar, el dueño tiene que cambiarla.
3. Suspende una tienda y entra con su dueño: el panel avisa que la tienda está suspendida.

### Mi tienda y Entrega
1. Entra como **dueno@laesquina.test** y abre la pestaña **Mi tienda**.
2. Toca otro color: la vista previa cambia al instante. Sube un logo y una foto de portada (JPG o PNG de tu computadora).
3. Pulsa «Guardar y publicar» y abre la tienda: ya se ve con lo nuevo.
4. Abre **Entrega**: agrega una zona, cambia el pedido mínimo o cierra un día, y guarda. La tienda lo usa de inmediato.
5. Apaga «Recibir pedidos» y guarda: la tienda dice que está cerrada.
6. Con **caja** o **cocina**, esas pestañas no aparecen.

### Tienda instalable y sin conexión
Hazlo en **Chrome** (el navegador de Claude no permite instalar ni funcionar sin conexión).
1. Abre `http://laesquina.localhost:5173` y espera unos segundos: la tienda guarda el menú y los platos en el teléfono.
2. Arriba aparece la tarjeta «Ten Arepera La Esquina a un toque». Pulsa **Instalar**, o el ícono de instalar a la derecha de la barra de direcciones. Se abre en su propia ventana con el ícono de la tienda (su logo, o su inicial sobre su color).
3. Agrega algo al carrito. Pulsa F12 → pestaña **Network** → cambia «No throttling» por **Offline**.
4. Recarga la página: aparece la franja «Sin conexión», el menú se ve y el carrito sigue ahí. Abre un plato, elige opciones y agrégalo: también funciona.
5. Ve a la entrega: el botón dice «Sin conexión · tu pedido te espera» y no deja enviar. Vuelve a **No throttling**: el botón se activa solo.
6. «Ahora no» oculta la tarjeta para esa tienda. Para verla de nuevo: F12 → Application → Local storage → borra `cf.install.hidden.laesquina`.

En un teléfono real, instalar y abrir sin señal necesita HTTPS: abre la tienda por el túnel de Cloudflare (ver «Abrirla en el teléfono» en el README) o en su dominio. Por la IP de la red local (`http://192.168…`) la tienda abre, pero el navegador no deja instalarla.

### Panel nuevo e Inicio
1. Entra como **dueno@laesquina.test**. Llegas a **Inicio**: portada con el estado de la tienda, ventas y pedidos de hoy, «Pon tu tienda a punto» con los pasos que faltan y lo más pedido.
2. La barra lateral oscura lleva a cada sección. En el teléfono se vuelve una franja arriba con pestañas que se deslizan.
3. Pedidos ahora está en `/panel/laesquina/pedidos`. Caja y cocina entran directo ahí.
4. En **Pedidos**, cada columna tiene su color (nuevos fucsia, en preparación naranja, listos verde, programados violeta) y dice qué falta cuando está vacía. Pasa un pedido a «Preparar»: la tarjeta cambia de columna y de color. Tras 30 minutos sin avanzar, la tarjeta se marca en rojo con «Atrasado».
5. En **Caja**, las flechas cambian de día; el gráfico de ventas por hora muestra una barra por hora. **Pagos** muestra lo cobrado hoy por Pago Móvil y los pagos sin pedido.

### Pedido manual (teléfono o mostrador)
1. Entra como **caja@laesquina.test** y abre **Pedidos**. Pulsa **Nuevo pedido**.
2. Toca «Chicha» dos veces: el ticket muestra 2. Toca «Reina pepiada»: elige la masa y un extra, y pulsa **Agregar**.
3. Cambia a **Delivery**, elige la zona y escribe la dirección: el total suma el delivery.
4. Escribe nombre y teléfono, elige la forma de pago y pulsa **Crear pedido**. Aparece en «Nuevos» con la etiqueta **Caja**, y en la cocina suena el aviso.
5. Funciona aunque la tienda esté cerrada o el pedido sea menor al mínimo. Con **cocina@laesquina.test** el botón no aparece.

### Compra de punta a punta en el teléfono
1. Abre la tienda con el teléfono (o F12 → vista de teléfono). Abre un plato con opciones: lo que eliges se tiñe del color de la tienda.
2. En el carrito, la barra del delivery gratis se llena con ese color. En **Entrega y pago** los pasos van numerados del 1 al 4.
3. Elige Pago Móvil: el monto en Bs va en una tarjeta oscura con el tiempo que le queda. Pulsa «Demo: simular el Pago Móvil desde el banco».
4. En **Seguir mi pedido** la cabecera dice el estado actual con una barra de avance. Muévelo desde el panel y espera unos segundos: cambia solo.

### Editar el menú
1. Abre **Menú**. A la izquierda están las categorías; las flechas cambian su orden en la tienda.
2. Escribe «Postres» en «Nueva categoría» y pulsa +. Cámbiale el nombre tocando el título; el interruptor la oculta de la tienda.
3. Pulsa **Nuevo plato**: nombre, descripción, precio (se ve cuánto es en Bs), costo opcional con su margen, etiquetas y foto.
4. En **Opciones** agrega un grupo, por ejemplo «Tamaño», márcalo como obligatorio y agrega «Porción» y «Entero +$15». Pulsa **Crear plato**.
5. Abre la tienda: el plato aparece con su foto y sus opciones. Vuelve, ábrelo y cambia el precio: la tienda lo muestra al recargar.
6. Una categoría con platos no se puede borrar; primero mueve o borra sus platos.
7. Con **caja** o **cocina**, Menú solo deja marcar platos como agotados.

### Importar el menú
En Menú, pulsa «Importar desde Excel» y descarga la plantilla. Llénala en Excel y súbela. Revisa la vista previa y aplica.

### Accesibilidad
- **Letra grande:** en el teléfono, sube el tamaño de letra del sistema. En la computadora, en Chrome: Configuración → Apariencia → Tamaño de fuente → Muy grande. Todo crece y nada se tapa.
- **Teclado:** en la tienda, llega a un plato con Tab y ábrelo con Enter. Tab da la vuelta dentro de la ficha. Escape la cierra y vuelves al plato.
- **Menos movimiento:** en Windows, ve a Configuración → Accesibilidad → Efectos visuales y apaga «Efectos de animación». Las animaciones desaparecen.

### Ver la tienda como en un teléfono desde la computadora
En Chrome pulsa F12 y luego Ctrl+Shift+M. Arriba, elige un modelo de teléfono.

## 6. Problemas comunes

| Pasa esto | Haz esto |
| --- | --- |
| La página no carga | `docker compose ps`; si algo no está «Up», `docker compose up -d` |
| Quiero ver los errores de la API | `docker compose logs api --tail 50` |
| Al entrar dice «Demasiados intentos» | Espera 15 minutos, o borra los contadores con `docker compose exec redis redis-cli FLUSHDB` |
| Quiero empezar de cero | `docker compose exec api python -m app.seed` |
| Algo se ve raro después de actualizar el código | `docker compose restart api web` |

## 7. Apagar

```powershell
docker compose down
```

Los datos se conservan. Para borrar también la base de datos usa `docker compose down -v`; después tendrás que repetir el paso 3.
