# Bitácora de MotiBot

## 2026-12-01 — Borrado de los chats sin frases, y bot caído

**Qué se hizo.** A pedido de Facu se borraron de la base de producción los 4
chats que tenían las frases apagadas: 3 grupos y su chat privado. Se fueron
21 frases, 1 cumple y 1 idea. Se usó `deleteGroupCompleto`, el mismo borrado
de `/admin delete`, más las alertas de precio de esos chats. Antes se hizo un
backup en `~/backups/motibot/motivacional-antes-de-borrar-grupos-*.db`.
Quedaron 4 grupos, 1040 frases, 31 cumples y 4 ideas, sin filas huérfanas.

**Qué se encontró.** El bot no funciona desde el 2026-11-25: perdió la sesión
de WhatsApp y está esperando que se escanee el QR. Hay que re-vincularlo.

**Por dónde seguir.** Re-vincular. Después hacer merge de `split-granos` y
pushear.

## 2026-12-01 — Separación de granos

**Qué se hizo.** MotiBot quedó solo con lo social. Lo de granos (pizarra
diaria, alertas de precio, `/mbot price`, carry, historia de Matba Rofex,
`/admin market` y `/admin history`, y las herramientas de granos del LLM) se
fue al repo nuevo `motibot-granos`. Ese repo es una copia con historial y
queda sin desplegar.

- Se borraron `mercado.js`, `matba.js`, `alertas.js`, `carry.js`,
  `historia.js` y los docs de granos para el LLM (`pizarra`, `precio`,
  `carry`, `alertas`).
- El "modo solo mercado" pasó a llamarse "frases apagadas". El flag
  `phrases_enabled` no cambió.
- `deploy.yml` hace un backup de la base antes de actualizar el código.

**Qué decidió Facu.**
- Granos como copia con historial, en un repo aparte que no se despliega.
- Los 4 grupos con frases apagadas siguen así: no se toca la base.
- El historial público de MotiBot no se reescribe. El código viejo de granos
  sigue visible en commits anteriores.

**Qué se probó.**
- `npm test` pasa.
- Se cargó el código nuevo contra una copia de la base de producción. Las 27
  tablas y todas las filas quedaron iguales, incluidas 1061 frases y 32
  cumples. Las tablas de granos también quedaron en el archivo.

**Qué no se probó.** El bot no se levantó con WhatsApp real. Lo primero
después del deploy: mirar `pm2 logs motibot`, pedir `/mbot phrase` en un
grupo y revisar que el backup esté en `~/backups/motibot/`.

**Por dónde seguir.** Ver el pendiente del grupo que solo recibía la pizarra en
`PLAN.md`.
