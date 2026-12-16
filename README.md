# VencIA

*Lo que te deben, al día.*

VencIA es el libro de trabajos de un negocio que **cobra anticipo, recibe abonos libres y cobra el saldo al entregar**: talleres, imprentas, sastres, pastelerías, paleterías con apartados de evento. Se opera desde el chat de **Muse** por **MCP**, y el dinero entra por **CoDi** con la API de [pey](https://docs.pey.mx).

- **Demo pública:** https://vencia.mduarteg.dev
- **Video (1:27):** https://youtu.be/GeHj2sgozZs
- **Servidor MCP:** `https://vencia.mduarteg.dev/api/mcp` (OAuth 2.1 con registro dinámico). Probado con Muse; otros asistentes compatibles con MCP podrían conectarse.

## Cómo funciona

1. **Le pides al asistente** «apártale a Ana 200 paletas para el sábado, $1,000 con $300 de anticipo». La herramienta `crear_trabajo` **no crea nada**: devuelve una liga de aprobación que vence en 10 minutos.
2. **Tú apruebas** en `/aprobar/<código>`, con tu sesión. Solo entonces VencIA crea el trabajo y su **QR CoDi de monto libre**: el mismo QR sirve para el anticipo y para todos los abonos.
3. **El cliente paga cuando quiera** desde la app de su banco y ve su saldo en vivo en `/t/<token>`. Cada pago llega por webhook firmado y se aplica al centavo.
4. **Al entregar**, `cobrar_saldo` propone un cobro CoDi al celular del cliente por el saldo exacto; sale solo cuando lo apruebas.
5. **En la noche**, `cierre_del_dia` suma lo cobrado, lista excedentes y pagos sin trabajo, y **cuadra contra las transacciones de pey**. También propone recordatorios para lo vencido, sin enviarlos.

## Herramientas MCP

| Herramienta | Tipo | Qué hace |
|---|---|---|
| `crear_trabajo` | propone | Cliente, descripción, total, anticipo y entrega → liga de aprobación. |
| `cobrar_saldo` | propone | Trabajo → liga para aprobar el cobro del saldo al celular. |
| `estado_aprobacion` | lectura | Pendiente, aprobada (con resultado), rechazada o expirada. |
| `ver_trabajo` | lectura | Total, anticipo, pagos, saldo, estado y liga pública. |
| `quien_me_debe` | lectura | Trabajos con saldo por fecha de entrega, días de vencido y último pago. |
| `cierre_del_dia` | lectura | Cobrado por origen, excedentes, huérfanos, vencidos, cuadre contra pey y recordatorios propuestos. |

**La IA propone y la persona aprueba.** Ninguna herramienta escribe ni mueve dinero: las escrituras ocurren solo en la página de aprobación, con un código de un solo uso que queda en la bitácora. El modelo no puede aprobar por sí mismo; lo garantiza el servidor, no el prompt.

## Tablero, reporte y recordatorios en Muse

- [Tablero de trabajos activos](docs/muse/tablero.md): el texto para que el negocio cree su espacio en Muse.
- [Reporte de cobranza en PDF](docs/muse/reporte.md): el texto, la [plantilla](docs/muse/plantilla-reporte.html) y un [ejemplo](docs/muse/ejemplo-reporte.pdf) con datos ficticios.
- [Recordatorios automáticos](docs/muse/recordatorios.md): cada mañana Muse le avisa al negocio a quién recordarle, con el mensaje listo para copiar o para enviarlo por WhatsApp. No le escribe a nadie por su cuenta.

Para conectar un asistente, sigue la [guía](docs/conectar-asistentes.md).

## Arquitectura

```
Muse ────────────────────MCP + OAuth──▶ /api/mcp ──┐
Dueño ──▶ /aprobar/<código> (sesión) ────────────────┤      ┌──────────┐
Cliente ──▶ /t/<token> ◀── polling /api/trabajos ────┼─────▶│ Postgres │
pey ──webhook firmado──▶ /api/pey/webhook ───────────┘      └──────────┘
VencIA ──REST──▶ api.pey.mx (QR, cobro al celular, transacciones)
```

- Un solo servicio **Next.js 16** (App Router, Node) con **Postgres**, desplegado con Docker Compose en Dokploy.
- `@modelcontextprotocol/sdk`, `zod`, `drizzle-orm`, `vitest`; las pruebas usan Postgres en proceso (PGlite) con las migraciones reales.
- Dinero siempre en **centavos enteros**; fechas en **America/Mexico_City**.

### Reglas de dinero

- El primer pago (o los primeros) cuentan para el **anticipo**; al cubrirlo, el trabajo pasa a activo. Después, cada pago es un **abono**, y al llegar a cero el trabajo queda **liquidado**.
- Un pago mayor que el saldo se aplica hasta cero y el resto queda como **saldo a favor**; un pago a un trabajo ya liquidado también. Nunca se pierde un centavo.
- Un pago que no se puede asociar a ningún trabajo se registra **sin trabajo** y aparece en el cierre.
- Idempotencia por `webhook-id` y por id de transacción de pey: un webhook repetido no hace nada.
- Asociación de un pago por QR: id del QR → `payableId` de la transacción → metadata → `numRef`. Por cobro al celular: id de la transacción.

### Cómo usa la API de pey

- `POST /codi/qr` con `amount: 0` (el pagador escribe el monto): un QR reutilizable por trabajo.
- `POST /codi/pn` para el cobro del saldo al celular, con vigencia de 1 hora.
- Webhooks `codi.qr.payment_received` y `codi.pn.payment_received`, verificados con Standard Webhooks sobre el cuerpo crudo.
- `GET /transaction/{id}` como respaldo para asociar pagos y `GET /transaction/api-key` para el cuadre del cierre.

### Seguridad y privacidad

- Secretos solo en variables de entorno del servidor; nunca en el repo ni en el cliente.
- La página pública muestra una lista blanca de campos: nunca CLABE, banco, teléfono ni datos del pagador. Los logs tampoco los registran.
- Usuario `jurado` con límites propios: trabajos de hasta $5, QR que vence en 24 h, cobros solo a teléfonos permitidos y 20 aprobaciones al día.
- Límite de solicitudes en `/api/mcp`, OAuth, webhook y página pública, y bloqueo temporal tras intentos fallidos de inicio de sesión.

## Similares

Lo que cada uno **menciona** en su sitio o repositorio público, revisado en diciembre de 2026. Que un producto no mencione algo no significa que no lo haga.

| | Cobro desde el chat (MCP) | Anticipo + abonos libres por trabajo | Saldo al entregar | Vencimientos | Cierre cuadrado contra pey |
|---|---|---|---|---|---|
| **VencIA** | Sí | Sí | Sí, con aprobación | Sí | Sí |
| pey it | Sí (OAuth, «¿quién me debe?», recordatorios) | No lo menciona | No lo menciona | No lo menciona | No lo menciona |
| Varísimo | Por WhatsApp | No lo menciona | No lo menciona | No lo menciona | No lo menciona |
| Nonco Cobranza | No lo menciona | No menciona abonos parciales | No lo menciona | Antigüedad de saldos | Conciliación por ids |

## Desarrollo

```bash
pnpm install
cp .env.example .env   # llena los valores
pnpm db:migrate
pnpm dev
pnpm test
```

- `pnpm pey:account [id]` muestra el estado CoDi de la cuenta receptora.
- `pnpm demo:create` crea el trabajo demo de la página de inicio e imprime su `DEMO_JOB_TOKEN`. En producción: `cd /app && node dist/demo-job.mjs` dentro del contenedor.

## Componentes previos

El código de OAuth y del servidor MCP se adaptó de un proyecto previo del autor; el detalle está en [`docs/entrega/componentes-previos.md`](docs/entrega/componentes-previos.md).
