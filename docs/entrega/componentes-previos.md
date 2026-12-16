# Componentes previos

VencIA reutiliza código de **MAE Virtual**, un proyecto anterior del mismo autor. Se copió y se adaptó a un solo negocio: no hay dependencia en tiempo de ejecución.

## Código adaptado de MAE Virtual

| En VencIA | Origen en MAE Virtual | Qué cambió |
|---|---|---|
| `src/app/api/mcp/route.ts`, `src/lib/mcp/handler.ts` | `src/app/api/mcp/route.ts` | Mismo transporte HTTP sin estado, límite de cuerpo y errores JSON-RPC. Se quitaron los feature flags, el rate limit y el logger propio. |
| `src/lib/mcp/server.ts`, `types.ts`, `errors.ts` | `src/lib/connectors/mcp/{server,types,errors}.ts` | Mismo registro de herramientas, timeout y validación de salida, sin scopes ni planes. La bitácora va a `audit_log`. |
| `src/lib/mcp/auth.ts` | `src/lib/connectors/mcp/auth.ts` | Bearer con `WWW-Authenticate` y `resource_metadata`. El usuario es `owner` o `judge`. |
| `src/lib/oauth/authorize.ts` | `src/lib/connectors/oauth/authorize-request.ts` | Valida `/autorizar`: PKCE S256, `redirect_uri` registrada y `resource`. Hay un solo scope implícito. |
| `src/lib/oauth/clients.ts` | `src/lib/connectors/oauth/{clients,client-auth}.ts` | Registro dinámico de clientes públicos. Se quitaron los clientes estáticos, los secretos y la detección de proveedor. |
| `src/lib/oauth/tokens.ts` | `src/lib/connectors/oauth/{codes,tokens,grants}.ts` | Códigos de un solo uso y tokens guardados como hash, con rotación del refresh y revocación por familia. No hay tabla de grants. |
| `src/lib/oauth/{pkce,redirect-uri,cors,errors,request-params,metadata}.ts` | `src/lib/connectors/oauth/` (mismos nombres) | Casi sin cambios. La metadata sale de `PUBLIC_BASE_URL`. |
| `src/lib/oauth/handlers.ts` y `src/app/api/oauth/*` | `src/app/api/conectores/oauth/{registro,token,revocar,metadata}/route.ts` | Mismos endpoints, con rutas en inglés y rate limit en memoria por IP. |

Escrito desde cero para VencIA: el libro de pagos, el cliente de pey, el webhook, el servicio de trabajos, las aprobaciones (`/aprobar/[code]`), el inicio de sesión del dueño y del jurado, y las herramientas MCP.

## Librerías

Next.js, React, `@modelcontextprotocol/sdk`, `zod`, `drizzle-orm`, `postgres`, `standardwebhooks` y Tailwind CSS. Para las pruebas: `vitest` y `@electric-sql/pglite`.
