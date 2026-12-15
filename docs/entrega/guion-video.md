# Guion del video

Máximo 3 minutos; este guion dura unos 2:30. La regla 10.1.3 pide ver el flujo completo de un cobro CoDi: desde que se genera el mensaje de cobro hasta que el proyecto reacciona a su resultado. Eso ocurre entre 0:15 y 1:35.

## Antes de grabar

- [ ] Un pago de ensayo ya entró con otro trabajo (por ejemplo, el de Ana Prueba), desde la misma cuenta que pagará en el video. Esa cuenta no puede ser la que recibe.
- [ ] Quien paga está en llamada, con la app de su banco abierta y CoDi activo.
- [ ] Sesión de dueño iniciada en VencIA y conector VencIA activo en Muse.
- [ ] El espacio «Trabajos activos» está creado, con un recordatorio visible, y el reporte en PDF está listo y abierto en otra pestaña.
- [ ] Muse en un chat nuevo, sin otras conversaciones a la vista. Notificaciones apagadas.
- [ ] Pantalla a 1920×1080 con el navegador al 125 %.

No deben verse teléfonos, CLABE, correos, contraseñas, nombres reales ni saldos del banco. El trabajo del video se crea sin teléfono.

## Escenas

| Tiempo | En pantalla | Voz |
|---|---|---|
| 0:00–0:15 | Página de inicio de VencIA | «Si vendes por encargo, cobras un anticipo, luego te abonan y al entregar falta el saldo. VencIA lleva esa cuenta y tú la manejas desde el chat.» |
| 0:15–0:35 | Muse: se escribe el pedido (abajo) y responde con la liga | «Se lo pido a Muse. Todavía no se crea nada: me da una liga para aprobar.» |
| 0:35–0:50 | Página de aprobación, botón **Aprobar** | «La IA propone y yo apruebo. Con esto, VencIA genera el cobro CoDi con la API de pey.» |
| 0:50–1:05 | Página del trabajo con el QR y «Esperando anticipo» | «Este es el mensaje de cobro. El mismo QR sirve para el anticipo y para los abonos.» |
| 1:05–1:35 | La misma página, **sin cortes**, hasta que aparece «¡Llegó un pago de $0.04!» | «Mi cliente lo paga desde la app de su banco. pey avisa con un webhook firmado y la página cambia sola: anticipo pagado, saldo actualizado.» |
| 1:35–1:55 | Espacio «Trabajos activos» en Muse: tocar **Actualizar** (tarda unos 20 segundos; aquí sí se puede cortar) y bajar a **Recordatorios** | «En mi tablero veo qué sigue abierto y cuánto falta. Y si se acerca una entrega, me deja listo el recordatorio para copiarlo o enviarlo.» |
| 1:55–2:15 | El reporte en PDF | «Y Muse me arma el reporte: lo cobrado, lo pendiente y el cuadre contra pey.» |
| 2:15–2:30 | Página de inicio de VencIA | «VencIA. Lo que te deben, al día.» |

Pedido para Muse:

```text
Crea en VencIA un trabajo para Eva Prueba: apartado de evento, total $0.12, anticipo $0.04, entrega el 19 de diciembre. Sin teléfono.
```

Los montos son de centavos porque el cobro es real.

Usa un nombre distinto en cada toma. Si cliente, descripción y total son iguales a los de otro trabajo creado el mismo día, VencIA no lo duplica: te regresa el que ya existía, quizá ya pagado.

## Cómo grabar el pago

1. Graba en una sola toma de 0:50 a 1:35. Puedes recortar antes y después, no ahí.
2. Deja visible la página del trabajo: se actualiza cada 3 segundos, solo si la pestaña está al frente.
3. Comparte la liga de la página del trabajo con quien paga. Tiene que abrirla en otra pantalla para escanear el QR.
4. Avisa «ya» en la llamada y espera sin tocar nada.

Opcional: 5 segundos del celular de quien paga, solo con el monto y el botón de confirmar, sin cuentas ni nombres. La regla no lo pide, pero ayuda a ver que el pago es real.

## Si algo falla

- **La liga de aprobación venció:** dura 10 minutos. Pide el trabajo otra vez.
- **El banco rechaza el pago:** pey no avisa de rechazos, así que la página no cambia. Detén la toma y usa otra cuenta.
- **El pago salió y la página no cambia en un minuto:** recarga. Si sigue igual, revisa «Webhook Logs» en el portal de pey.
- **El tablero no se actualiza:** escribe en su chat «actualiza el tablero». Si tampoco funciona, muestra la respuesta de Muse a «¿quién me debe?».

## Al terminar

- [ ] Dura menos de 3 minutos y se escucha bien.
- [ ] Se ve la secuencia completa: QR, pago recibido y saldo nuevo.
- [ ] La liga abre en una ventana de incógnito.
