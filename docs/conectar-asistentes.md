# Conectar VencIA a tu asistente

VencIA es un servidor MCP remoto con OAuth. No necesitas llaves ni configuración: el asistente se registra solo y te pide iniciar sesión en VencIA.

- **URL del servidor MCP:** `https://vencia.mduarteg.dev/api/mcp`
- **Usuarios:** `dueño` (el negocio) o `jurado` (modo de prueba con límites; su contraseña viene en las instrucciones de prueba).

## Claude (claude.ai o app de escritorio)

1. Abre **Configuración → Conectores** y elige **Agregar conector personalizado**.
2. Pega la URL del servidor MCP y guarda.
3. Toca **Conectar**. Se abre la página de VencIA: inicia sesión y toca **Permitir**.
4. En un chat nuevo, activa el conector VencIA y prueba: «¿quién me debe?».

## ChatGPT

1. En **Configuración → Apps y conectores**, activa el **modo desarrollador** si tu plan lo pide.
2. Crea un conector nuevo con la URL del servidor MCP y autenticación **OAuth**.
3. Inicia sesión en VencIA y toca **Permitir**.
4. En un chat, elige el conector y prueba: «¿quién me debe?».

Los nombres de los menús cambian seguido; si no los encuentras, busca «conector personalizado» o «MCP» en la ayuda de tu asistente.

## Qué probar

| Pide al asistente | Qué pasa |
|---|---|
| «Crea un trabajo para Ana: 200 paletas, $1,000 con $300 de anticipo, entrega el sábado» | Devuelve un resumen y una **liga de aprobación**. Nada se crea todavía. |
| Abre la liga y toca **Aprobar** | VencIA crea el trabajo con su QR CoDi y su página pública. |
| «¿Ya quedó?» | El asistente consulta `estado_aprobacion` y te da la liga pública del trabajo. |
| «¿Quién me debe?» | Trabajos con saldo, por fecha de entrega, con días de vencido. |
| «Cierre del día» | Lo cobrado, excedentes, pagos sin trabajo, vencidos, cuadre contra pey y recordatorios propuestos (no se envían). |
| «Cóbrale el saldo a Ana» | Propone el cobro CoDi a su celular; sale solo si lo apruebas. |

Con el usuario `jurado`, los trabajos son de hasta $5, su QR vence en 24 horas y los cobros al celular solo van a teléfonos permitidos.

## Si algo falla

- **«No autorizado» o el asistente pide conectar otra vez:** la sesión de OAuth caducó; vuelve a conectar.
- **La liga de aprobación dice «expiró»:** vence a los 10 minutos; pide al asistente que lo proponga de nuevo.
- **«Demasiadas solicitudes»:** espera un minuto.
