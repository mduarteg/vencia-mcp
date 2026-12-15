# Recordatorios automáticos en Muse

Cada mañana Muse revisa VencIA, te dice a quién conviene recordarle y te deja el mensaje escrito. **A tus clientes no les manda nada:** tú copias el mensaje y lo envías por donde siempre hablas con ellos.

**Para activarlos:** con VencIA conectado ([pasos](../conectar-asistentes.md#muse)), pega este texto en un chat de Muse.

```text
Programa una tarea diaria a las 9:00 a.m., hora de la Ciudad de México, llamada «Recordatorios de cobranza», para mi negocio: Paletería La Demo.

Cada día consulta mi conector VencIA, siempre con datos nuevos:
1. quien_me_debe: los trabajos abiertos con saldo.
2. cierre_del_dia de hoy: usa recordatorios_propuestos.

Incluye un trabajo si cumple alguna de estas condiciones, en este orden:
1. Vencido: dias_vencido es mayor que 0. Recuérdalo el primer día de atraso y después cada 3 días (días 1, 4, 7, 10…).
2. Se entrega hoy.
3. Se entrega mañana.
4. Está esperando anticipo y se entrega en 3 días o menos.

Para cada uno dame:
- cliente, trabajo, saldo y el motivo, en una línea;
- el mensaje listo para copiar. Si viene en recordatorios_propuestos, úsalo tal cual. Si no, escríbelo con este formato, corto y amable:
  «Hola, [cliente]. Te recuerdo que queda un saldo de [saldo] de «[descripción]», con entrega el [fecha]. Puedes pagarlo con CoDi aquí: [liga_publica]. ¡Gracias!»
  Si espera anticipo, di «falta el anticipo de [anticipo menos lo pagado]» en lugar del saldo; saca esos montos de ver_trabajo.

REGLAS
- No les escribas a mis clientes por ningún medio. Solo avísame a mí, en este chat.
- No llames a crear_trabajo ni a cobrar_saldo.
- Si ningún trabajo cumple, no me mandes nada ese día.
- Si VencIA no responde, avísame que no pudiste revisar. No uses datos de días anteriores.
- Copia los montos tal como vienen. No muestres teléfonos ni datos bancarios.

Prográmala y enséñame ahora cómo se vería el aviso de hoy.
```

Para cambiar la hora o apagarlos, pídelo en el mismo chat: «cambia los recordatorios a las 8:00» o «pausa los recordatorios».
