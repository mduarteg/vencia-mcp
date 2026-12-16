# Instrucciones de prueba

La demo está en https://vencia.mduarteg.dev. La parte 1 no pide cuenta. Para la parte 2 usa el usuario `jurado`; la contraseña va solo en el formulario de entrega, no en este repositorio.

**Los pagos son reales.** Van a la cuenta del autor y la demo no hace devoluciones, así que paga $0.01.

## 1. Pagar el trabajo demo

1. Abre https://vencia.mduarteg.dev en la computadora. Verás el trabajo demo «Paletería La Demo — apartado de evento», con su QR.
2. Escanea el QR desde la opción CoDi de la app de tu banco, escribe $0.01 y confirma.
3. Deja la página al frente. Se actualiza sola en unos segundos: aparece el aviso del pago y baja el saldo.

Necesitas una app bancaria que pague CoDi; no todas lo hacen. Una transferencia SPEI normal no sirve, porque pey no la reporta. Si tu banco rechaza el pago, la página no cambia: pey solo avisa de los pagos recibidos.

## 2. Usarlo desde Muse

**Conectar**

- **Servidor MCP:** `https://vencia.mduarteg.dev/api/mcp` (OAuth)
- **Muse:** escribe en un chat «Agrega VencIA como conector personalizado. Servidor MCP: https://vencia.mduarteg.dev/api/mcp, con OAuth». Si pide el **Identificador del cliente**, pega `vencia_client_WTVbsWPVqdt4w_u_-U_UipPRc1EpLB7y`.
- **Otros asistentes:** VencIA usa MCP y OAuth estándar, pero solo lo probamos con Muse. Los pasos para Claude y ChatGPT están en la [guía](https://github.com/mduarteg/vencia-mcp/blob/main/docs/conectar-asistentes.md).

Cuando se abra VencIA, entra como `jurado` y toca **Permitir**.

**Crear un trabajo**

1. Escribe en el chat: «Crea en VencIA un trabajo para Ana Prueba: apartado de evento, total $0.12, anticipo $0.04, entrega el 31 de enero de 2027. Sin teléfono».
2. El asistente responde con una liga de aprobación. El trabajo todavía no existe.
3. Abre la liga antes de 10 minutos. Si te pide entrar, usa `jurado`. Revisa los datos y toca **Aprobar**.
4. Toca **Ver página del trabajo**. Es lo que recibiría el cliente: total, saldo, QR y pagos.
5. Opcional: paga $0.04 con CoDi. El anticipo queda cubierto y el saldo baja a $0.08. El mismo QR sirve para los abonos.

**Consultar**

- «¿Quién me debe?»: trabajos con saldo, por fecha de entrega.
- «Cierre del día»: lo cobrado, lo vencido y el cuadre contra las transacciones de pey.
- «¿Ya quedó aprobado?»: estado de la última propuesta.

Verás también otros trabajos de la demo. Todos los clientes son ficticios.

## Límites del usuario `jurado`

- Trabajos de hasta $5.00 y 20 aprobaciones al día.
- El QR de sus trabajos vence en 24 horas.
- El cobro del saldo al celular solo puede enviarse a teléfonos autorizados por el autor, así que no podrás completarlo con el tuyo.

## Si algo falla

- **Sale un trabajo que ya existía:** VencIA no duplica un trabajo con el mismo cliente, descripción y total el mismo día. Cambia el nombre, por ejemplo «Ana Prueba 2».
- **La liga expiró:** pide el trabajo otra vez.
- **El asistente pide conectar de nuevo:** repite el inicio de sesión.
- **«Demasiadas solicitudes»:** espera un minuto.
