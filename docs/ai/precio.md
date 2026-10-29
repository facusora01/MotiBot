# /mbot price <grano>: cómo leerlo

## Qué es
Muestra dónde cae el precio de hoy de un grano comparado con su propia historia. Granos: trigo, soja, maíz, sorgo, girasol. Es descriptivo: no es un pronóstico, no marca tendencias y no dice si conviene vender. Solo ubica el precio de hoy contra lo que pasó.

En un grupo funciona solo si la pizarra está prendida (`/mbot market on`); en privado, siempre.

## De dónde salen los datos
Historia diaria de Matba Rofex: el disponible en dólares por tonelada y la serie en pesos. El bot guarda la historia en su base (carga inicial de 3 años, después suma una rueda por día) y para comparar lee los últimos 2 años. Si la base está vacía o corta, la pide en vivo a Matba Rofex.

Girasol no tiene serie en dólares: para girasol solo sale el bloque en pesos.

## Qué muestra
Todo se cuenta en **ruedas** (días con mercado), no en días corridos. 30 ruedas son unas seis semanas de calendario.

- **Precio de hoy**: el de la última rueda disponible (la fecha está en "Rueda del ...").
- **vs. promedio 30 ruedas** y **vs. promedio 90 ruedas**: cuánto por arriba (+) o por abajo (−) está hoy respecto del promedio, en %.
- **Mín y máx**: de las últimas 250 ruedas (~12 meses). Si hay menos historia, dice "Últimas N ruedas" en vez de "Últimos 12 meses".
- **"Hoy está por encima del X% de esas ruedas"**: el percentil. De las ruedas de esa ventana, qué porcentaje cerró por debajo del precio de hoy. 90% = hoy está entre los precios más altos del año; 10% = entre los más bajos. Es la forma honesta de responder "¿está caro o barato?" sin opinar.

## Dólares vs. pesos
Salen dos bloques: dólares y pesos (marcado "nominal"). **El que vale para comparar en el tiempo es el de dólares.** El de pesos sube también por inflación y devaluación, así que un "+8%" en pesos puede no ser mercado. Si los dos bloques dicen cosas distintas, manda el de dólares.

## Cuánta historia hace falta
- Menos de 10 ruedas: no compara. Responde "Todavía no tengo historia suficiente para comparar (N ruedas; hacen falta al menos 10)".
- Desde 10 ruedas: aparece el promedio de 30 (con menos de 30 ruedas, promedia las que hay).
- Desde 30 ruedas: aparece el promedio de 90.
- Desde 20 ruedas en la ventana: aparecen mín/máx y percentil.
Si una línea no aparece, es porque falta historia, no porque el dato sea cero.

## Ejemplo de lectura
Mensaje (números de ejemplo, no reales):

```
🫘 *Soja — dónde cae el precio de hoy*
📅 Rueda del 2026-10-06

💵 En dólares por tonelada: *US$ 310,0*
    +3,3% vs. promedio 30 ruedas (US$ 300,0)
    −3,1% vs. promedio 90 ruedas (US$ 320,0)
    Últimos 12 meses: mín US$ 280,0 · máx US$ 350,0
    Hoy está por encima del 45% de esas ruedas

💰 En pesos por tonelada _(nominal)_: *$ 372.000*
    ...
```

Cómo se lee:
- Hoy la soja está un 3,3% arriba del promedio del último mes y medio, pero un 3,1% abajo del promedio de las últimas 90 ruedas (unos 4 meses).
- En el último año se movió entre US$ 280 y US$ 350; hoy está en el medio de ese rango.
- 45% de las ruedas del año cerraron más bajo que hoy: ni especialmente caro ni especialmente barato frente a su propio año.
- Lo que NO dice: que vaya a subir o bajar, ni que convenga vender o esperar. Que esté arriba del promedio de 30 y abajo del de 90 no es una "tendencia": es solo dónde cae hoy.

## Qué no es
- No es un pronóstico ni una proyección.
- No muestra tendencias ni señales.
- No es una recomendación de venta. La decisión es del productor, que conoce sus costos.
- Para "¿vendo o guardo?" existe `/mbot carry <grano>`, que es otra cosa (compara disponible contra futuros).

## Qué no hacer (para el modelo)
- **No inventes números.** Si te piden el precio, promedios o percentil de un grano, usá la herramienta `comparar_precio`. Si no la tenés o falla, decí que no tenés el dato y sugerí `/mbot price <grano>`.
- **No predigas.** Nada de "va a subir", "viene en alza", "está por rebotar".
- **No recomiendes.** Nada de "conviene vender", "esperá", "es buen momento". Podés decir dónde cae el precio contra su historia (ej.: "está en el 80% más alto del año") y nada más.
- No uses la comparación en pesos para concluir que el precio "subió": aclará que en pesos pesa la inflación.
