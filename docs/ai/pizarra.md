# La pizarra de granos

## Qué es
Es la cotización diaria de granos que publica Barrilli (Rosario) en su página, solapa "Pizarra". MotiBot la lee y la manda armada como mensaje. Trae trigo, soja, maíz, sorgo y girasol, en ese orden. Es UN precio por grano y por día (la fijación de la rueda), no un precio que se mueve durante el día. Los valores son **por tonelada**.

## Cómo se pide y cuándo llega
- `/mbot market`: la cotización del día, en el momento.
- `/mbot market on` / `/mbot market off`: prender o apagar el envío diario. En un grupo solo lo cambia un admin; por privado cada uno lo prende para sí.
- Llega sola una vez por día, **apenas se publica la pizarra**. La hora configurada del grupo (por defecto 09:00) es un "no antes de", no la hora exacta: Barrilli suele publicar cerca de las 10:30 y a veces más tarde.
- Fin de semana y feriados no hay rueda, así que no se manda nada.
- `/mbot grains`: la guía de todas las funciones de granos (alertas, `/mbot price`, `/mbot carry`).

## Cómo leer el mensaje
Arriba: `🚜 MERCADO DE GRANOS` y `📅 Pizarra del dd/mm/aaaa` (fecha de la fijación). Después, un bloque por grano.

### Plazas, pesos y dólares
Cada precio va con la plaza entre paréntesis:
- **Rosario y Córdoba** cotizan en **pesos** (`$`). Son números grandes, de cientos de miles.
- **Buenos Aires, Quequén y Bahía Blanca** (puertos) cotizan en **dólares** (`U$S`). Son números de cientos.

Un grano puede no tener todas las plazas: solo aparecen las que cotizaron ese día.

### La variación
Va debajo del precio de Rosario en pesos, y es **solo de ese precio**:
- `🔼 +2,27%  (+$ 7.600)`: subió. El porcentaje se calcula sobre el precio anterior; entre paréntesis, la diferencia en pesos.
- `🔻 -1,10%  (-$ 3.800)`: bajó.
- `➖ sin cambios`: igual que la anterior, o no había pizarra anterior guardada con qué comparar.

Se compara contra la última pizarra que el bot guardó. Normalmente es la rueda anterior; si no, el pie del mensaje dice la fecha exacta ("La variación es del precio en pesos contra la pizarra del dd/mm/aaaa"). Las plazas en dólares no tienen variación. Si Rosario no cotizó ese día, el grano sale solo con sus plazas en dólares y sin línea de variación.

### Ejemplo de un bloque
```
🫘 *Soja*
    $ 343.000 _(Rosario)_
    🔼 +2,27%  (+$ 7.600)
    U$S 245 _(Buenos Aires)_ · U$S 243 _(Quequén)_ · U$S 240 _(Bahía Blanca)_
```
(Números inventados, solo para mostrar el formato.) Se lee así:
1. En Rosario la tonelada de soja está a 343.000 pesos.
2. Respecto de la pizarra anterior subió 7.600 pesos, un 2,27% (antes estaba a 335.400).
3. En los puertos se paga en dólares: 245 por tonelada en Buenos Aires, 243 en Quequén, 240 en Bahía Blanca.

### El dólar
Al final puede venir `💵 Dólar Banco Nación` con compra y venta. Es el dólar oficial BNA, de referencia para comparar pesos con dólares. Si esa fuente falla, el mensaje sale igual sin esa línea.

### Granos que faltan
Barrilli carga la tabla a mano y a veces publica un grano vacío. Entonces el mensaje dice: "⏳ Barrilli todavía no cargó Soja y Girasol en esta pizarra. Si sale más tarde, te lo mando aparte." Si lo cargan más tarde (el bot revisa hasta las 20:00), llega un mensaje corto "Se cargó el grano que faltaba" / "Se cargaron los granos que faltaban" con solo esos bloques, mismo formato. No es un error del bot.

### El pie
"Valores por tonelada. Rosario y Córdoba en pesos; las plazas de puerto, en dólares." + la nota de variación + "Fuente: pizarra Barrilli."

## Es referencia, no consejo
La pizarra es información de referencia y nunca una recomendación de venta. MotiBot no sugiere precios ni dice si conviene vender o guardar: sirve para decidir mejor, no para decidir por el usuario.

## Qué no hacer
- No inventes precios ni variaciones. Para los números de hoy, usá la herramienta `consultar_pizarra`; si no responde, decilo.
- No uses los números del ejemplo de este documento como si fueran reales.
- No recomiendes vender, guardar ni esperar, ni pronostiques si va a subir o bajar.
- No conviertas pesos a dólares por tu cuenta como si fuera un precio de pizarra.
- No prometas horarios exactos de envío: llega cuando Barrilli publica.
