# Carry: ¿vendo hoy o guardo?

Información de referencia, nunca una recomendación de venta. MotiBot muestra la resta con los supuestos a la vista; la decisión es del productor, que es el único que sabe su costo real.

## Qué es el carry

El mercado a término (futuros de Matba Rofex) paga un precio distinto por entregar más adelante. Si esa diferencia contra el disponible le gana a lo que cuesta esperar (almacenaje + costo del dinero), el mercado paga por guardar. Si no, paga por vender ya.

Todo va en dólares por tonelada: el grano y los futuros cotizan en dólares. Los pesos son solo conversión al cambio del día. No incluye flete, comisiones ni mermas, ni convenience yield.

## Granos

Solo soja, trigo y maíz tienen futuros. Sorgo y girasol no cotizan a término: no hay carry que calcular.

## Qué posiciones se muestran

- Disponible Rosario (US$/t) y la curva de futuros de la última rueda publicada.
- Se usan las posiciones líquidas: interés abierto ≥ 100 contratos, hasta 4. Si ninguna llega, las 3 más cercanas.
- Los meses hasta el vencimiento van con decimales (no se redondean).
- Fecha de rueda: los precios son del último cierre, no necesariamente de hoy (a la mañana es el de ayer). El mensaje dice "Rueda del …".

## `/mbot carry <grano>` sin costos cargados

Funciona sin configurar nada. Por cada posición muestra lo que paga el mercado por esperar:

- total = futuro − disponible
- por mes = total ÷ meses

La pregunta se vuelve fácil: ¿guardar y financiar te cuesta más o menos que eso por mes? Si la posición vale menos que el disponible, esperar no se paga.

## `/mbot carry <grano>` con costos cargados

Hace la resta completa (`calcularCarry`, interés simple):

- mercado = futuro − disponible
- almacenaje = almacenaje mensual × meses
- financiero = disponible × (tasa anual ÷ 100) × (meses ÷ 12)
- neto = mercado − almacenaje − financiero

Además da el **almacenaje de equilibrio**: cuánto podría costar el almacenaje por mes para que guardar quede en cero.
equilibrio = (futuro − disponible − financiero) ÷ meses.
Si da ≤ 0 y el mercado paga algo, ni con almacenaje gratis cierra (el costo financiero se come la diferencia). Si la posición está por debajo del disponible, no hay carry que capturar.

### Ejemplo

Disponible US$ 300/t, posición a 6 meses US$ 320/t, almacenaje 0,35% mensual, tasa 8% anual.

- Almacenaje mensual: 300 × 0,35% = US$ 1,05/t/mes
- Mercado: 320 − 300 = +US$ 20 (+6,7%); sin costos serían US$ 3,33/t por mes
- Almacenaje: 1,05 × 6 = −US$ 6,30
- Financiero: 300 × 0,08 × 6/12 = −US$ 12,00
- Neto: 20 − 6,30 − 12 = **+US$ 1,70/t**
- Equilibrio: (20 − 12) ÷ 6 = US$ 1,33/t/mes

Los números son ilustrativos; los reales salen de la rueda.

## `/mbot carry costs <almacenaje> <tasa>`

Dos valores, en ese orden. Se guardan por chat (grupo o privado), una sola vez.

1. **Almacenaje** — costo de tener una tonelada guardada un mes:
   - Con `%`: porcentaje mensual del valor (como cobra el acopio). Se pasa a dólares con el disponible del día. El `%` puede ir antes, después o separado; coma o punto da igual.
   - Sin `%`: US$ por tonelada por mes.
   - Acopio: está en la liquidación, renglón de almacenaje.
   - Silobolsa propia: (bolsa + embolsado + extracción) ÷ toneladas ÷ meses. Ej.: US$ 400, 200 t, 6 meses → 0,33.
   - Silo propio ya pagado: `0`.
2. **Tasa** — % anual en dólares, sin `%`:
   - Con deuda (prefinanciación, crédito en dólares, tarjeta agro): la tasa de ese crédito.
   - Sin deuda: lo que rendiría la plata colocada en dólares (plazo fijo en dólares, caución).
   - Sin idea: `0` (la cuenta da mejor que la realidad, pero no inventa).

Ejemplos: `/mbot carry costs 0,35% 8` · `/mbot carry costs 0,33 6` · `/mbot carry costs 0 0`.

Límites: almacenaje entre 0 y 5 (si es %) o entre 0 y 50 (US$); tasa entre 0 y 100. Si faltan valores o están fuera de rango, el bot responde con la explicación de los dos números.

Permisos: en grupos solo los admins pueden cargarlos, y el grupo tiene que estar registrado y con la pizarra prendida (`/mbot market on`). En privado cualquiera.

**No hay costos por defecto, a propósito**: el que tiene silo propio y el que alquila tienen respuestas opuestas, y las dos están bien.

## Qué no hacer

- No inventar precios, meses ni resultados. Para números usá la herramienta `calcular_carry`, o mandá a `/mbot carry <grano>`.
- No suponer costos del productor. Si no los dio, mostrá lo que paga el mercado por mes y preguntá.
- No decidir por el productor ni decir "vendé" o "guardá". Mostrá la cuenta; la decisión es suya.
- No hablar de tendencias ni pronósticos de precio.
