# Verificación de la API de pey

Notas de lo que confirmamos de la API de pey antes de construir sobre ella. Fuente principal: `https://docs.pey.mx/openapi.json` (versión `2026-10-20`) y las páginas de docs.pey.mx. Si algo aquí difiere de la spec, manda la spec.

## Webhooks (T03, leído el 5 de diciembre de 2026)

**Cómo se registra la URL y de dónde sale el secreto** ([Set Up Webhooks](https://docs.pey.mx/docs/tutorials/getting-started/set-up-webhooks/)):

- El webhook se configura **en el portal**, no por API: sección *Developer* → ícono de engrane de la API key → se pega la URL → **"Create Webhook"**.
- El webhook está ligado a la API key, y **cada API key tiene un solo webhook**.
- Al crearlo, el portal muestra el **secreto del webhook** (formato Standard Webhooks, `whsec_…`). Va en la variable `PEY_WEBHOOK_SECRET` del servidor, nunca en el repo.
- El secreto se puede **rotar** en el mismo lugar (engrane de la API key). Al rotarlo hay que actualizar la variable y redesplegar.
- El historial de entregas (payload enviado, respuesta y reintentos) está en el portal: engrane de la API key → **"Webhook Logs"**.

**Firma** ([Webhooks](https://docs.pey.mx/docs/webhooks/introduction/)):

- pey firma con [Standard Webhooks](https://www.standardwebhooks.com/): headers `webhook-id`, `webhook-timestamp` y `webhook-signature` (`v1,<base64>`), HMAC-SHA256 sobre `"{id}.{timestamp}.{body crudo}"`.
- `webhook-id` es la llave de idempotencia que recomienda la doc.
- VencIA verifica con la librería `standardwebhooks` sobre el body crudo, antes de parsear el JSON. Rechaza con 401 una firma inválida, headers faltantes o un timestamp con más de 5 minutos de diferencia.

**Eventos que usa VencIA:**

| Evento | Campos clave |
|---|---|
| `codi.qr.payment_received` | `amount` (MXN), `codiQrId`, `transactionId`, `numRef`, `datePaid` (unix, segundos), `metadata.externalMetadata` |
| `codi.pn.payment_received` | igual, sin `codiQrId` |

Otros eventos (por ejemplo, `payment_link.status_updated`) se guardan y se responden con 200, pero no mueven el libro.

**Lo que la doc no dice (pendiente de confirmar en T04):**

- La spec OpenAPI no trae sección `webhooks`; los payloads solo están en las páginas de la doc.
- No está documentada la **política de reintentos** (cuántas veces, cada cuánto ni qué respuestas cuentan como fallo). VencIA responde 401 si la firma no es válida, 400 si el body no es JSON y 500 si falta `PEY_WEBHOOK_SECRET` o si falla al procesar (para que pey reintente). Todo lo demás, duplicados y eventos que no mueven el libro incluidos, recibe 200. Un pago con payload malformado también recibe 200, y el motivo queda en `webhook_events.error` para el cierre del día.
- No sabemos si `codiQrId` es el mismo `id` que devuelve `POST /codi/qr`. La doc lo llama "IDC asignado por Banxico". T04 lo confirma.

## Prueba con dinero real (T04)

**Procedimiento** (herramienta: `scripts/pey-probe.ts`):

1. El webhook del portal apunta a `https://vencia.mduarteg.dev/api/pey/webhook`, desplegado con `PEY_WEBHOOK_PROBE_LOG=1`. Con esa variable, cada webhook verificado deja en el log una línea con los ids, nuestra `externalMetadata` y los **tipos** de cada campo, nunca los valores del pagador.
2. `pnpm pey:probe qr` crea un QR con `amount: 0`, `expiration: 0`, un `numRef` aleatorio de 7 dígitos y `metadata: { job_id: <número>, probe: "t04" }`. Un valor numérico y otro de texto, para ver si los tipos sobreviven el viaje.
3. Se paga $0.01 dos veces desde una app bancaria.
4. `pnpm pey:probe push <teléfono>` envía un push de $0.01 con `expiration: 3600`. El teléfono no se guarda.
5. `pnpm pey:probe check` consulta `GET /transaction/codi/qr/{id}` y `GET /transaction/{id}`, y se cruza con el log de los webhooks.

La prueba cobra a la cuenta de pruebas de la doc registrada por API: las propiedades que se verifican no dependen de qué cuenta recibe el dinero.

### Resultados (6 de diciembre de 2026)

**QR de monto libre, pagado dos veces con $0.01 desde una app bancaria:**

| Verificación | Resultado |
|---|---|
| (a) Llegan dos webhooks | ✅ Dos `codi.qr.payment_received`, con `webhook-id` y `transactionId` distintos, unos 3 s después de cada pago. Firma válida. |
| (b) `codiQrId` == `id` del alta | ✅ Idéntico. El `id` es un IDC de 10 caracteres hexadecimales, no un ULID. |
| (c) `GET /transaction/{id}` → `payableId` == `id` del alta | ✅ Con `payableType: "API_CODI_QR"`. `GET /transaction/codi/qr/{id}` lista los dos pagos. |
| (d) `metadata.externalMetadata` completa | ✅ Llegan todas las claves, pero **los valores vuelven como texto**: se mandó `job_id: 999001` (número) y llegó `"999001"`. |
| (e) `numRef` coincide | ✅ Igual al del alta, como texto. |

**Forma real del webhook:** objeto plano, sin sobre (`type`, `amount`, `apiKeyId`, `bankAccountId`, `codiQrId`, `concept`, `datePaid`, `numRef`, `transactionId`, `metadata`). `amount` es número en MXN (`0.01`), `datePaid` es unix en segundos y `numRef` es texto. Además de `externalMetadata`, `metadata` trae datos bancarios del pagador (`clabe`, `bankCode`, `accountType`, `trackingKey`, `description`): por eso nunca se muestran ni se registran en logs.

**Decisión:** se queda el diseño de **un QR de monto libre por trabajo**. La regla 7 se confirma en su orden: `codiQrId` → `payableId` → `externalMetadata.job_id` (se lee como texto o número) → `numRef`.

**Push de $0.01** (`expiration: 3600`, mismo receptor): se intentó dos veces. En ambas la solicitud llegó a la app del banco del pagador, que mostró monto, concepto y destino. Al confirmarla, **el banco del pagador la rechazó** con "Operación rechazada · 0264 I62 0100 0001: verificar en movimientos del día si la operación fue realizada" y avisó que se canceló el cargo. En pey las dos transacciones siguen en `PENDING`, con `payableType: "API_CODI_PN"` y sin `payableId`, y **no llegó ningún webhook**: pey no avisa de un push rechazado.

- **Consecuencia para el diseño:** un cobro push sin pago se marca `EXPIRED` cuando pasa `expires_at`, consultando `GET /transaction/{id}`. No se espera un evento de fallo.
- **Pendiente (T11):** confirmar que el `transactionId` del webhook `codi.pn.payment_received` es el mismo que devuelve `POST /codi/pn`. Se probará con la cuenta del negocio; si vuelve a fallar, se reporta a pey con los `transactionId` de esta prueba. Mientras tanto, la asociación por `transactionId` sigue como dice la doc.
- **Detalle visto en la app del banco:** el push sin `numRef` se muestra con referencia numérica `0`, el valor por defecto. En T05 conviene mandar `numRef` explícito.
