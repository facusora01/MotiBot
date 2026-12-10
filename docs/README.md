# MotiBot — contexto del proyecto

Bot de WhatsApp (whatsapp-web.js + SQLite) para grupos de amigos y equipos:
frase motivacional diaria, colección de frases propia del grupo (`/new`,
`/add`), cumpleaños, ideas con votación, y charla con LLMs (el Ollama de un
miembro o su key de Claude, con recordatorios y memoria). Corre en `sora-srv`
bajo PM2 (`motibot`, puerto 3001) y se despliega solo al pushear a `main`.

El README de la raíz tiene el setup y la arquitectura. Acá van las decisiones
que importan para retomarlo.

## Decisiones de diseño

- **Stickers propios, sin el conversor de WhatsApp (2026-12).** ffmpeg arma
  el WebP 512x512 transparente (el conversor de WA Web deja un recuadro
  blanco). Los stickers con sonido llevan el audio como adjunto aparte en el
  campo `stickerAudio`. Animación y audio duran hasta 10 s, el tope de
  WhatsApp, y los dos lo mismo para no desfasarse.
  Detalle en la bitácora del 2026-12-01/02.
- **Los archivos de la gente nunca se guardan (regla de Facu, 2026-12-01).**
  Fotos, videos, audios y documentos se usan y se descartan: nada a la base,
  nada a disco que quede. `archivos.js` solo anota la referencia en memoria y
  baja el archivo cuando hace falta. `sticker.js` lo escribe en una carpeta
  temporal en RAM (`/dev/shm`) que se borra al terminar, y al arrancar borra
  restos de una conversión cortada. Cualquier feature nueva con archivos
  tiene que cumplir esto.
- **Granos va aparte (2026-12-01).** Pizarra, alertas, precio, carry y la
  historia de Matba Rofex se fueron al repo `motibot-granos`. MotiBot quedó
  solo con lo social. Motivo: dos productos distintos con públicos distintos.
  El de granos no está desplegado.
- **La base nunca se migra de forma destructiva.** Las tablas y columnas de
  granos (`market_*`, `matba_history`, `carry_*`, `market_*` en
  `group_settings`) siguen en `motivacional.db` de producción, sin usarse. El
  código ya no las crea en una base nueva, pero tampoco las borra: los grupos
  tienen más de mil frases y no vale el riesgo. Sin foreign keys hacia
  `groups`, así que no molestan al borrar un grupo.
- **Backup antes de cada deploy.** `deploy.yml` copia la base con la API de
  backup de SQLite a `~/backups/motibot/` (quedan las 10 últimas) antes del
  `git reset`. Si falla, el deploy se corta.
- **"Frases apagadas" (`phrases_enabled = 0`).** Antes se llamaba "modo solo
  mercado". Desde 2026-12-02 apaga solo lo que el bot manda por su cuenta: la
  frase diaria y los saludos de cumpleaños. Todo lo que se le pide (una frase,
  un sticker, ideas, cumples, el LLM) sigue andando. Antes, además, el bot
  ignoraba esos comandos; Facu decidió que con no hablar solo alcanza.
- **Comandos en dos idiomas.** `comandos-en.js` traduce los alias de los dos
  idiomas al nombre interno de cada comando apenas llega el mensaje. El menú
  muestra un solo nombre por comando. Con el live prendido, una palabra en
  español que también es habla común ("hora", "lista", "frase") cuenta como
  comando solo sola o con un argumento de comando (`pareceCharla`).
- **Instalación sin opcionales ni navegadores (2026-12-10).** `.npmrc` omite
  las dependencias opcionales (el deploy pasa `--omit=optional` aparte, porque
  su `--omit=dev` pisa el `.npmrc`): las de whatsapp-web.js (archiver, fs-extra,
  unzipper) son solo para RemoteAuth, y el bot usa LocalAuth. `.puppeteerrc.cjs`
  le dice a Puppeteer que no baje navegadores, porque el bot usa el Chromium
  del sistema. Así no se instala `unzipper` y nunca corre `extract-zip`, que
  tienen vulnerabilidades sin parche. Pendiente: pasar el servidor a Node 22,
  que es lo que piden better-sqlite3 13 y @puppeteer/browsers 3 (este ya no
  usa extract-zip).
- **Repo público.** Secretos y teléfonos solo en `.env`. Los logs de Actions
  son públicos: no se imprime la URL del túnel ni nada sensible.
- **Licencia MIT, crédito pedido y no exigido.** El README pide una mención a
  facusora01 a quien use el bot, pero la licencia sigue siendo MIT estándar.
  Se descartó AGPL con atribución obligatoria (sección 7b) para no espantar a
  quien lo quiera usar, y una MIT con cláusula agregada porque deja de ser
  estándar.
