# Reporte de cobranza en PDF con Muse

Una hoja tamaño carta con lo cobrado en el periodo, lo que falta por cobrar, los vencidos, el cuadre contra pey y qué hacer primero.

| Archivo | Para qué sirve |
|---|---|
| [`plantilla-reporte.html`](plantilla-reporte.html) | El diseño del reporte. Calcula totales y porcentajes a partir de los datos. |
| [`ejemplo-reporte.pdf`](ejemplo-reporte.pdf) | Cómo queda, con datos ficticios. |

**Antes de empezar:** conecta VencIA a tu Muse ([pasos](../conectar-asistentes.md#muse)).

**Para crearlo:** adjunta `plantilla-reporte.html` en un chat de Muse, pega el texto completo y cambia el negocio y el periodo.

```text
Haz mi reporte de cobranza en PDF con la plantilla HTML que adjunté.

Negocio: Paletería La Demo
Periodo: los últimos 7 días, incluido hoy

DATOS
Usa solo mi conector VencIA, con consultas nuevas:
1. quien_me_debe: los trabajos abiertos con saldo.
2. ver_trabajo con el trabajo_id de cada uno: total, pagado y saldo.
3. cierre_del_dia una vez por cada día del periodo, con su fecha.
No uses datos de ejemplo, de tu memoria ni de otros chats. No inventes ni estimes nada.

CÓMO LLENAR LA PLANTILLA
Cambia solo el contenido del bloque <script type="application/json" id="datos">. No toques el diseño ni el resto del código: la plantilla calcula sola los totales, los porcentajes y las barras.
- ejemplo: false
- negocio, periodo (por ejemplo «Del 8 al 14 de diciembre de 2026») y generado (fecha y hora de la consulta).
- trabajos: uno por cada trabajo de quien_me_debe, con id, cliente, descripcion, estado, total, pagado, saldo, vence y dias_vencido.
- dias: uno por cada cierre, del más antiguo al más reciente:
  - dia: abreviado, como «lun 14»
  - cobrado: cobrado
  - pagos: pagos_recibidos
  - excedentes: excedentes
  - sin_trabajo: pagos_sin_trabajo
  - cuadre_disponible: cuadre_pey.disponible
  - coinciden: cuadre_pey.coinciden, o 0 si no hubo cuadre
  - diferencias: cuántos elementos suman faltan_en_vencia, faltan_en_pey y montos_distintos
- acciones: de una a tres, en este orden de prioridad: diferencias con pey, trabajos vencidos, entregas de los próximos 3 días y anticipos sin pagar. Cada una dice qué hacer, con quién y cuánto, en una frase. Si no hay nada pendiente, deja la lista vacía.
Copia los montos tal como vienen de VencIA.

ENTREGA
1. Un PDF tamaño carta, con los colores de fondo, llamado reporte-cobranza-AAAA-MM-DD.pdf.
2. En el chat, tres líneas: lo cobrado, lo que falta por cobrar y lo más urgente.

ANTES DE ENTREGAR
- Revisa el PDF página por página: nada cortado, encimado ni vacío.
- Comprueba que «Por cobrar» sea igual a total_pendiente de quien_me_debe. Si no coincide, corrígelo.
- Si falló la consulta de algún día, dilo en el chat; no lo pongas en cero como si no hubiera cobros.
- No incluyas teléfonos, cuentas ni datos bancarios.
- No llames a crear_trabajo ni a cobrar_saldo, y no mandes el reporte a nadie.
```

## Para recibirlo cada semana

Cuando el primero te guste, pide en el mismo chat:

```text
Prepara este mismo reporte cada lunes a las 8:00 a.m., hora de la Ciudad de México, con los 7 días anteriores y sin contar el lunes. Usa la misma plantilla y déjamelo en este chat. No se lo mandes a nadie más.
```

El reporte es informativo: no es una factura ni tiene validez fiscal.
