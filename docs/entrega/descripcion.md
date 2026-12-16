# Descripción

VencIA es el libro de trabajos de un negocio que cobra un anticipo, recibe abonos y cobra el saldo al entregar: talleres, imprentas, sastres, pastelerías, paleterías con apartados de evento.

**El problema.** En esos negocios un trabajo no se paga de una vez. El cliente deja un anticipo, abona cuando puede y al entregar falta el saldo. La cuenta vive en una libreta o en el chat, y es fácil perder de vista quién debe, cuánto y desde cuándo.

**Cómo funciona.** El dueño lo maneja desde Muse, conectado por MCP con OAuth. Al ser un estándar abierto, otros asistentes compatibles también podrían conectarse; lo probamos con Muse:

1. Escribe: «Crea un trabajo para Ana: 200 paletas, $1,000 con $300 de anticipo, entrega el sábado».
2. VencIA responde con una liga de aprobación. Nada existe hasta que el dueño la abre y toca **Aprobar**.
3. Al aprobar se genera un QR CoDi de monto libre y una página para el cliente. El mismo QR sirve para el anticipo y para todos los abonos.
4. Cada pago actualiza solo el saldo y el estado del trabajo.
5. Al entregar, el dueño puede aprobar un cobro CoDi al celular del cliente por el saldo exacto.

También puede preguntar «¿quién me debe?» y pedir el cierre del día, que compara lo registrado con las transacciones de pey. El repositorio incluye textos para crear en Muse un tablero de trabajos activos, un reporte en PDF y recordatorios diarios. Cada recordatorio llega al dueño con el mensaje listo para copiarlo o enviarlo por WhatsApp.

**Cómo usa la API de pey.** El cobro es el centro del producto:

- Un QR CoDi reutilizable y de monto libre por trabajo.
- Cobros CoDi al celular para el saldo.
- Webhooks firmados: VencIA verifica la firma, ignora los repetidos y aplica el pago al centavo, primero al anticipo y después a los abonos. Lo que sobra queda como saldo a favor.
- Consulta de transacciones para asociar pagos y cuadrar el cierre.

Los cobros son reales y en producción, a favor de un solo negocio. VencIA no es una plataforma de cobros para terceros.

**Qué lo distingue.** Otras herramientas ya permiten cobrar desde el chat. VencIA se ocupa del trabajo completo: anticipo, abonos libres, saldo al entregar, vencimientos y un cierre que cuadra contra pey.

**La IA propone y la persona aprueba.** Ninguna herramienta del asistente crea trabajos ni manda cobros. Eso solo ocurre en la página de aprobación, con sesión iniciada y un código de un solo uso que vence en 10 minutos. Lo impone el servidor, no una instrucción al modelo.

- Demo: https://vencia.mduarteg.dev
- Código: https://github.com/mduarteg/vencia-mcp
- Componentes previos: [`componentes-previos.md`](componentes-previos.md)
