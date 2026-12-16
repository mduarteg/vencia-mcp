# Textos del formulario de pey.build

El formulario acepta 2,000 caracteres por campo, así que estos textos resumen la descripción y las instrucciones completas. La contraseña de `jurado` se escribe directo en el formulario.

## Descripción

VencIA es el libro de trabajos de un negocio que cobra anticipo, recibe abonos y cobra el saldo al entregar: talleres, imprentas, pastelerías, paleterías con apartados de evento.

El problema: un trabajo por encargo no se paga de una vez. La cuenta vive en una libreta o en el chat, y es fácil perder de vista quién debe, cuánto y desde cuándo.

Cómo funciona: el dueño lo maneja desde Muse, conectado por MCP. Pide «crea un trabajo para Ana: 200 paletas, $1,000 con $300 de anticipo». VencIA responde con una liga y nada existe hasta que el dueño la abre y aprueba. Entonces se genera un QR CoDi de monto libre, que sirve para el anticipo y todos los abonos, y una página para el cliente. Cada pago actualiza solo el saldo.

Cómo usa la API de pey:
- Un QR CoDi reutilizable por trabajo.
- Cobros CoDi al celular para el saldo.
- Webhooks firmados: verifica la firma, ignora repetidos y aplica el pago al centavo, primero al anticipo.
- Consulta de transacciones para cuadrar el cierre del día.

Los cobros son reales, en producción y a favor de un solo negocio.

La IA propone y la persona aprueba: ninguna herramienta del asistente crea trabajos ni manda cobros. Solo ocurre en la página de aprobación, con sesión y un código de un solo uso. Lo impone el servidor.

Lo que lo distingue: no se queda en cobrar desde el chat. Lleva el trabajo completo, con anticipo, abonos libres, saldo, vencimientos y un cierre que cuadra contra pey.

Código: https://github.com/mduarteg/vencia-mcp
Componentes previos y de terceros: https://github.com/mduarteg/vencia-mcp/blob/main/docs/entrega/componentes-previos.md

## Instrucciones para probarlo

Usuario: jurado
Contraseña: 

Los pagos son reales, van a la cuenta del autor y no hay devoluciones: paga $0.01.

1) SIN CUENTA
Abre https://vencia.mduarteg.dev, escanea el QR con la opción CoDi de tu banco, escribe $0.01 y confirma. El saldo baja solo en unos segundos. Una transferencia SPEI normal no sirve.

2) DESDE MUSE
- Escribe en un chat: «Agrega VencIA como conector personalizado. Servidor MCP: https://vencia.mduarteg.dev/api/mcp, con OAuth».
- Si pide el identificador del cliente, pega: vencia_client_WTVbsWPVqdt4w_u_-U_UipPRc1EpLB7y
- Usa MCP estándar; solo lo probamos con Muse. Guía para otros asistentes: https://github.com/mduarteg/vencia-mcp/blob/main/docs/conectar-asistentes.md
- Entra como jurado y toca Permitir.
- Escribe: «Crea en VencIA un trabajo para Ana Prueba: apartado de evento, total $0.12, anticipo $0.04, entrega el 31 de enero de 2027. Sin teléfono».
- Abre la liga antes de 10 minutos, revisa y toca Aprobar. Luego, Ver página del trabajo.
- Opcional: paga $0.04 con CoDi y el saldo baja a $0.08.
- Pregunta «¿Quién me debe?» o pide el «Cierre del día».

Límites de jurado: trabajos de hasta $5.00, 20 aprobaciones al día y QR de 24 horas. El cobro al celular solo llega a teléfonos autorizados. Si sale un trabajo que ya existía, cambia el nombre.

Video: https://youtu.be/GeHj2sgozZs
Respaldo del video: https://drive.google.com/file/d/1PKKOdjE2iOW7DPJ_3rGN3De_k2r8lqTc/view
Componentes previos y de terceros: https://github.com/mduarteg/vencia-mcp/blob/main/docs/entrega/componentes-previos.md
Instrucciones completas: https://github.com/mduarteg/vencia-mcp/blob/main/docs/entrega/instrucciones-de-prueba.md
