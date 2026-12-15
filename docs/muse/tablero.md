# Tablero de trabajos activos en Muse

Un espacio de Muse con lo que está en proceso, lo que falta por cobrar y lo que ya venció. Lee los datos de VencIA; no cobra ni cambia nada.

**Antes de empezar:** conecta VencIA a tu Muse ([pasos](../conectar-asistentes.md#muse)) y prueba «¿quién me debe?».

**Para crearlo:** en Muse toca **Crear un espacio**, pega el texto completo y cambia el nombre del negocio en la primera línea.

```text
Crea un espacio llamado «Trabajos activos» para mi negocio: Paletería La Demo.

Es mi tablero de cobranza. Lo abro en el celular durante el día para saber qué trabajos siguen abiertos, cuánto me deben y a quién le cobro primero.

DATOS
Usa solo mi conector VencIA, siempre con consultas nuevas:
1. quien_me_debe: la lista de trabajos abiertos, el total pendiente y los vencidos.
2. ver_trabajo con el trabajo_id de cada uno: total, anticipo, pagado, pagos y cobro pendiente.
3. cierre_del_dia de hoy: lo cobrado hoy y el cuadre contra pey.
No uses datos de ejemplo, de tu memoria ni de otros chats.

ACTUALIZACIÓN
El espacio no puede usar mi conector por su cuenta: cada actualización te la pide a ti.
- Guarda en el espacio la lectura que hagas ahora, con su hora, para que nunca abra vacío.
- Al abrirlo, pide una sola consulta, y solo si la última lectura tiene más de 10 minutos. Después, pide otra solo cuando yo toque «Actualizar»; no reutilices una que ya terminó.
- No vuelvas a pedir datos porque cambió la lectura guardada: se haría un bucle.
- Mientras llega, deja a la vista la última lectura con su hora y el aviso «Actualizando…».
- Cuando la lectura nueva quede guardada, la pantalla debe mostrarla sola y quitar «Actualizando…».
- Si en 90 segundos no llega, conserva la última lectura con su hora, muestra «No se pudo actualizar» y vuelve a activar el botón.
- Si te escribo en el chat «actualiza el tablero», consulta VencIA y guarda la lectura en el espacio.

QUÉ MUESTRA, EN ESTE ORDEN
1. Encabezado: «Trabajos activos», el nombre del negocio, la hora de la última actualización y un botón «Actualizar».
2. Cuatro cifras: Por cobrar, Vencido, Cobrado hoy y Trabajos abiertos. «Vencido» es la suma de los saldos con dias_vencido mayor que 0.
3. Lista de trabajos. Primero los vencidos, del más atrasado al menos; después los demás por fecha de entrega. Cada uno lleva:
   - cliente y descripción;
   - estado: Vencido, Esperando anticipo o En curso;
   - fecha de entrega y, si aplica, «venció hace N días»;
   - barra de avance con lo pagado sobre el total, y los montos «$X de $Y»;
   - el saldo, como la cifra más visible;
   - el último pago, o «Sin pagos»;
   - un botón «Ver página» que abre su liga_publica.
4. Recordatorios: los trabajos vencidos, los que se entregan hoy o mañana y los que esperan anticipo y se entregan en 3 días o menos. Cada uno lleva cliente, motivo, el mensaje listo y dos botones: «Copiar mensaje» y «Enviar al cliente». El segundo abre https://wa.me/?text= con el mensaje codificado para URL; yo elijo el contacto en WhatsApp y lo envío. Usa el mensaje de recordatorios_propuestos de cierre_del_dia; si no viene, escribe uno corto y amable con el saldo, la fecha y la liga_publica. Si no hay ninguno: «Hoy no hay recordatorios.»
5. Al final, el cuadre de hoy contra pey: «Cuadra», «N diferencias» o «No disponible».
Si no hay trabajos abiertos, muestra «Nadie te debe. No hay trabajos con saldo.»

FILTROS
Todos, Vencidos, Esperando anticipo y En curso, con el número de trabajos en cada uno.

DISEÑO
Sobrio y fácil de leer en el celular, en una sola columna; en pantalla ancha, las cuatro cifras en una fila. Fondo blanco, texto #171717, texto secundario #5F6368, líneas #DFE1E4, verde #0F766E para el avance y rojo #B42318 solo para lo vencido. Tipografía del sistema, números alineados, sin emojis, sin degradados y sin gráficas de adorno. El estado se lee con texto, no solo con color.

REGLAS
- Todo en español de México, montos en pesos con centavos ($1,234.50) y hora de la Ciudad de México.
- Copia los montos tal como vienen de VencIA; para sumar usa saldo_centavos.
- Es de solo lectura: no llames a crear_trabajo ni a cobrar_saldo desde el espacio. Los cobros te los pido en el chat y los apruebo yo.
- No les mandes los recordatorios a mis clientes: yo decido si copio el mensaje o lo envío.
- No muestres teléfonos, cuentas ni datos bancarios.

Antes de decirme que quedó, abre el espacio, toca «Actualizar» y confirma que carga y que «Por cobrar» es igual al total de quien_me_debe.
```

## Después de crearlo

- Activa los [recordatorios automáticos](recordatorios.md) para recibir el aviso cada mañana sin abrir el tablero.
- Fíjalo en la barra lateral para tenerlo a la mano.
- Cada actualización tarda unos segundos, porque el espacio se la pide a Muse. Si el botón falla, escribe en el chat «actualiza el tablero».
- Compara «Por cobrar» con la respuesta a «¿quién me debe?». Deben ser iguales.
- Para cobrar, pídelo en el chat: «cóbrale el saldo a Ana». VencIA te da una liga y el cobro sale solo si lo apruebas.
