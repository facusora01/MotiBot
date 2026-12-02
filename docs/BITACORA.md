# Bitácora de MotiBot

## 2026-12-01/02 — Stickers (`/mbot sticker`)

**Qué se hizo.** Un solo comando, `/mbot sticker`, de epígrafe en una foto,
video o GIF, o respondiendo a uno. Todos salen con nombre y autor "Motibot".
- Foto → sticker estático. Video o GIF mudo → sticker animado.
- Video con audio → sticker animado **con sonido**, como los de WhatsApp
  (ícono de mute, suena al tocarlo).
- Respondiendo a un sticker → el mismo sticker como Motibot, con su
  animación y su sonido (sin pasar por ffmpeg).

**Cómo funcionan los stickers con sonido** (función nueva de WhatsApp, sin
documentar ni soporte en whatsapp-web.js; se averiguó con logs y leyendo el
código de WA Web). El audio no va dentro del WebP: es un adjunto aparte que
viaja en el campo `stickerAudio` del mismo mensaje (en el proto,
`stickerMessage.audioMessage`). El bot sube el ogg con `processMediaData` de
la página y manda el sticker con `options.extra = { stickerAudio }`.
Android solo reproduce el audio si dura **menos de 5 s**: con 5 s justos
mostraba "Couldn't play sticker sound". Se corta en 4,8 s, opus mono 48 kHz,
perfil voz, 32 kbps (no se aisló si importó la duración o la codificación).
La animación dura lo mismo que el audio (4,8 s, o lo que haya quedado si se
acortó para entrar en 500 KB): con la animación a 6 s se desfasaban en cada
vuelta. El test lo chequea.
`duration` va como número.

**Otros arreglos en el camino.**
- Parche de whatsapp-web.js 1.34.7 en `index.js` (`delete message.__x_id`,
  PR #201923 de upstream): con WA Web actual fallaba el envío de toda media
  que no fuera sticker, incluido `/mbot image`. Un test avisa si deja de
  aplicar.
- La bajada de la librería fallaba con videos: se usa `bajar()` de
  `archivos.js`.
- "sticker" en `PALABRAS_COMANDO` de `live.js`, si no con el modo live
  prendido "@MotiBot sticker" iba al LLM.
- Videos con mucho detalle: se bajan calidad, fps (15 → 6) y duración hasta
  entrar en 500 KB.
- Grupo no adoptado: contesta en vez de callarse.

**Decisiones de Facu.**
- Nada del conversor de WhatsApp (recuadro blanco).
- Un solo comando; el tipo sale del archivo.
- Los archivos de la gente nunca se guardan: temporal en `/dev/shm` (RAM),
  borrado al terminar y restos limpiados al arrancar.
- Cuidar la memoria del server (1,8 GB): ffmpeg con `-threads 1` (~55 MB en
  vez de ~150 con un 1080p), una conversión a la vez, no arranca con menos de
  300 MB libres.

**Qué se probó.** En el grupo TEST con WhatsApp real: sticker animado desde
video, sticker con sonido desde video (suena en Android), y rehacer el
sticker de Plankton con su sonido. `npm test` arma los tres tipos y chequea
que el audio quede bajo 5 s.

**Qué no se probó.** `/mbot image` después del parche de `__x_id`; sticker
estático desde una foto con WhatsApp real; un sticker animado de la
comunidad como entrada.

**Por dónde seguir.** Probar `/mbot image`. Sacar el parche cuando npm
publique el PR #201923.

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
