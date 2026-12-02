# Bitácora de MotiBot

## 2026-12-01 — Stickers

**Qué se hizo.** `/mbot sticker` en `sticker.js`: con una foto, video o GIF
de epígrafe, o respondiendo a uno. Foto da sticker estático; video o GIF da
sticker animado (6 s, 15 fps); `/mbot sticker sound` además manda el audio
del video como nota de voz. Todos salen con nombre y autor "Motibot".

**Decisiones.**
- No se usa el conversor de WhatsApp Web (`WAWebImageUtils.toWebpSticker`),
  que deja el recuadro blanco. ffmpeg arma el WebP 512x512 con fondo
  transparente y whatsapp-web.js lo manda tal cual, solo con el EXIF.
- WhatsApp no tiene stickers con sonido: el "sticker con sonido" es el
  sticker animado y atrás una nota de voz.
- ffmpeg viene de `ffmpeg-static` (el server no tiene ffmpeg). Se puede pisar
  con `FFMPEG_PATH`.
- ffmpeg lee archivos de cualquiera: el demuxer va fijo por mimetype y solo
  se permite el protocolo `file`, para que un video armado (playlist HLS) no
  lea archivos del server. Máximo 16 MB, 30 s y 2 conversiones a la vez.
- Solo en grupos adoptados, igual que `/mbot image`.

**Qué se probó.** `npm test` pasa con un test nuevo que arma los tres tipos
con archivos generados por ffmpeg: la foto sale WebP estático de menos de
100 KB, el video mudo sale animado sin audio, el video con audio sale
animado con un ogg/opus, y un formato fuera de la lista no llega a ffmpeg.

**Qué no se probó.** Nada con WhatsApp real: ni el envío, ni que el nombre
"Motibot" aparezca en el sticker, ni que se vea sin recuadro.

**Después del deploy.** WhatsApp volvió solo, sin escanear el QR. Al
probarlo apareció un bug: "sticker" faltaba en `PALABRAS_COMANDO` de
`live.js`, así que en un grupo con el modo live prendido "@MotiBot sticker"
se iba al LLM como pregunta. Se sumó, con un test, y ahora cada pedido de
sticker deja una línea en el log.

Probándolo en el grupo TEST salieron dos fallas más. `message.downloadMedia()`
de la librería fallaba con los videos (error "t" de la página): ahora se usa
`bajar()` de `archivos.js`, que ya andaba para el LLM. Y un video con mucho
detalle no entraba en 500 KB ni con la calidad al mínimo: ahora también se
bajan los fps (15 → 6) y, en el último intento, la duración (6 → 3 s).

Archivos: por pedido de Facu, nunca se guardan. El temporal de ffmpeg va a
`/dev/shm` (RAM) y se limpian restos al arrancar. Facu marcó el riesgo de
memoria (server con 1,8 GB y swap en uso): se midió ffmpeg con un video
1080p, ~150 MB con hilos automáticos y ~55 MB con `-threads 1` (+1 s). Quedó
`-threads 1`, una conversión a la vez y no se arranca con menos de 300 MB
libres (`os.freemem()`, que en Linux es MemAvailable).

El sticker animado ya sale, pero la nota de voz fallaba con "Data passed to
getter must include an id property". Es un bug de whatsapp-web.js 1.34.7 con
WA Web actual (issue #201921, arreglo en el PR #201923, sin publicar en npm):
rompe el envío de toda media que no sea sticker, así que `/mbot image`
probablemente también estaba roto. `index.js` mete el arreglo de una línea
(`delete message.__x_id`) en el código que se inyecta en la página, y un
test avisa si una actualización de la librería lo deja de aplicar.

**Por dónde seguir.** Probar `/mbot sticker sound` y `/mbot image` en un
grupo. Sacar el parche cuando npm publique el PR #201923.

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
