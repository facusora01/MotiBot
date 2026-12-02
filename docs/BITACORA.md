# Bitácora de MotiBot

## 2026-12-02 — Prueba real de stickers y tres arreglos de logs

**Qué se probó.** Facu mandó en el grupo TEST una foto y un video con
`/mbot sticker`: salió el estático en 4 s y el animado con audio en 10 s, con
ffmpeg dentro de bwrap (en producción no se arma sin él). La cola no se probó:
la foto terminó antes de que llegara el video. El panel web también se probó
en Chrome por el túnel: login uniforme, canje de la llave a cookie, cabeceras,
validación del borrado y cerrar sesión.

**Qué se hizo.** Tres cosas que se vieron en el log de esa prueba:

- TEST figuraba como "Equipo 0591": se adoptó cuando WhatsApp no dejó leer el
  nombre, y el reintento solo corría al listar con `/admin`. Ahora
  `recuperarNombres` corre también en cada arranque.
- La línea de "Sticker pedido" mostraba `?` en vez del nombre: se arma
  después de buscar el grupo.
- La hora del log salía en UTC y en 12 h sin a. m./p. m. (las 18:16 eran
  "09:16"): `horaParaLog` la da en Argentina y en 24 h.

**Qué no se probó.** El nombre recuperado al arrancar: depende de que
WhatsApp tenga el chat cargado en `ready`. Si sigue "Equipo 0591" después del
deploy, `/mbot add` en TEST o `/admin groups` lo reintentan.
## 2026-12-02 — Grupos viejos sin el teléfono del creador en los logs

**Qué se hizo.** Después del deploy de #3 a #14, el log de arranque seguía
mostrando teléfonos: los grupos viejos de WhatsApp tienen un id con el
teléfono de quien los creó (`5491122334455-1600000000@g.us`) y
`chatParaLog` escribía los grupos enteros. Ahora `ocultarId` tapa esa parte
(`…4455-1600000000@g.us`); la marca de tiempo queda y alcanza para buscar el
grupo en la base. Los grupos nuevos (`120363…@g.us`) siguen enteros.
`ocultarIds` reconoce los ids de grupo y ya no corta un grupo nuevo en
`…0001@g.us`. El log de "recuperé el nombre" de `panel.js` usa `ocultarId`.

**Qué se probó.** `npm test`, con un caso nuevo que falla sin el arreglo.

**Qué no se probó.** El log real en el servidor; se ve en el próximo arranque.
Por dónde seguir: `pm2 flush motibot` una vez deployado.
## 2026-12-02 — Fuera `/mbot sync`

**Qué se hizo.** Se borró `/mbot sync`: no estaba en `allKnown`, así que
siempre contestaba "comando desconocido" y su rama nunca corría. Salió de
`validAdminCommands`, del menú del super admin, de las palabras de comando del
live y de la documentación. `syncGroups` (index.js) queda: corre al arrancar.
Ya no se exporta, porque solo la usaba ese comando.

**Decisión de Facu.** Borrarlo, no habilitarlo.

**Qué se probó.** `npm test`.

## 2026-12-02 — Rotación de los logs en el server

**Qué se hizo.** En el server, fuera del repo: `logrotate` del sistema con un
timer de systemd del usuario `sora` (no hay `cron`, y `linger` ya estaba
activo; otros proyectos usan timers igual). Rota los logs de PM2 de MotiBot y
su túnel todos los días a las 03:30 de Argentina y guarda 14 días. Detalle en
`docs/ai-admin/operacion.md`.

**Decisiones de Facu.** `logrotate` del sistema y no `pm2-logrotate`, que
deja un proceso de Node corriendo todo el tiempo (unos 40-60 MB de RAM en un
server de 1,8 GB). El motivo no es el espacio (56 MB de logs, 366 GB libres):
es no guardar datos personales para siempre.

**Qué se probó.** Prueba en seco (`logrotate -d`) con los 4 logs, y una
corrida real por el servicio: termina con `status=0` y deja el estado de los
4 logs. El bot y el túnel siguieron `online`. La primera rotación de verdad
es el 2026-12-03 a las 03:30.

**Pendiente.** `pm2 flush motibot` después del deploy de #10.

## 2026-12-02 — Frases automáticas off y comandos en dos idiomas

**Qué se hizo.**

- `/mbot phrase off` en un grupo ahora corta solo lo que el bot manda por su
  cuenta: la frase diaria y los saludos de cumpleaños (el scheduler ya los
  salteaba). Se borró el "silencio" (`FRASES_OFF_OK`) y el menú corto
  (`HELP_FRASES_OFF`): con las frases apagadas, `/mbot phrase`, los stickers,
  las ideas, los cumples y el live responden igual. Textos de on/off/estado
  y `/admin phrase` hablan de "frases automáticas".
- `comandos-en.js` traduce en los dos sentidos, sin mayúsculas ni tildes:
  `/mbot frase|ayuda|estado|hora|agregar|quitar|lista|idioma|usar|reloj|
  frecuencia|key new`, `/mbot delete my data [confirm]`, `/nueva`, `/guardar`
  (de `/add`; no `/agregar`, que se confundiría con `/mbot add`), `/cumple`,
  `/cumpleaños`, y `prender|activar|apagar|desactivar` como argumento de
  on/off. El menú muestra un nombre por comando y una línea: "Los comandos
  andan en español o en inglés".
- Con el live prendido, una palabra en español que también es habla común
  ("hora", "lista", "frase") cuenta como comando después de `@MotiBot` solo
  si va sola o con un argumento de comando: `@MotiBot hora de irnos?` va al
  LLM (`pareceCharla`).

**Decisiones de Facu.** Apagar solo lo automático, también los cumples.
Todos los comandos en los dos idiomas, menú sin duplicar.

**Qué se probó.** `npm test`: 48 traducciones, ningún alias pisa a otro
comando, `pareceCharla`, y un grupo con frases apagadas que responde
`/mbot phrase`, `/birthday list` e `/idea`.

**Qué no se probó.** Con WhatsApp real.

## 2026-12-02 — Retención y "borrar mis datos"

**Qué se hizo.**

- `groups.inactive_since` (epoch ms): `removeGroup` la anota (sin reiniciarla
  si ya estaba) y volver con `/mbot add` la limpia. `purgarBajasViejas` corre
  en el bloque de las 04:00 y borra con `deleteGroupCompleto` los chats dados
  de baja hace más de 90 días (`RETENCION_BAJAS_DIAS`). Los que ya estaban de
  baja empiezan a contar desde el deploy: no se borra nada de golpe.
- `/mbot borrar mis datos`, solo por privado. Primero muestra qué se va a
  borrar; con `/mbot borrar mis datos confirmar` dentro de 10 minutos borra,
  en una transacción, todo lo de la persona (por teléfono o lid, ids exactos):
  cumpleaños, votos, recordatorios, memoria personal, keys y LLMs (y el live
  que atendían) y su chat privado. Sus ideas quedan anónimas, porque son de la
  colección del grupo. `custom_phrases.added_by` queda: es solo un nombre, sin
  id. `live_history` se borra sola a las 24 h.

**Decisiones de Facu.** 90 días. El comando por privado y con confirmación.

**Qué se probó.** `npm test` con 13 casos nuevos: la purga borra solo las
bajas viejas, ids vacíos no borran nada, el flujo con y sin confirmación, la
confirmación no se reusa, las ideas quedan anónimas y los datos de otra
persona quedan intactos.

**Qué no se probó.** Contra la base real del server.

**A tener en cuenta.** Los backups de cada deploy (`~/backups/motibot`, los
10 últimos) guardan los datos borrados hasta que rotan.

## 2026-12-02 — Identidad y permisos

**Qué se hizo.**

- `/mbot use custom` comparaba el id crudo del remitente contra
  `SUPER_ADMINS`. Escrito desde un @lid, el id no es el teléfono y el super
  admin no tenía la activación inmediata. Ahora usa `esSuperAdmin`. Lo mismo
  en `/mbot sync`, que igual nunca se ejecuta (ver PLAN).
- `/admin say` rechaza un texto que empieza con `/`. Lo que manda el bot
  vuelve por `message_create` como mensaje propio y se ejecutaba como un
  comando del bot en ese grupo.
- El caché de `isAdmin` (2 min) se borra con el evento
  `group_admin_changed`: un admin dado de baja ya no puede actuar durante ese
  rato.

**Decisiones.** Facu pidió avanzar solo con las recomendaciones. No se
juntaron `identidadesDe` (`live.js`) y `resolverNumero` (`commands.js`) en un
módulo: no tienen bugs y juntarlas solo movería el código de lugar. Todos los
chequeos de super admin ahora pasan por `esSuperAdmin`/`isAdmin`/
`resolverNumero`.

**Qué se probó.** `npm test` con 2 casos nuevos: un `/admin say /mbot stop` no
manda nada, y el super admin escrito desde un @lid activa la librería custom
al instante (otro número no). Los dos fallan sin el arreglo y pasan con él.

**Qué no se probó.** El evento `group_admin_changed` con WhatsApp real.

## 2026-12-02 — Logs sin datos personales

**Qué se hizo.** Los logs de PM2 guardaban teléfonos, nombres de personas, el
texto de los comandos y el código de vinculación. `log-privado.js` tiene
cuatro helpers y se aplicaron en `index.js`, `commands.js`, `live.js`,
`llm.js`, `panel.js` y `panel-web.js`:

- `ocultarId`: `5491122334455@c.us` pasa a `…4455@c.us`. Los grupos (`@g.us`)
  van enteros, para poder buscarlos en la base.
- `ocultarIds`: lo mismo dentro de un texto (el log de `isAdmin=false`).
- `chatParaLog`: un grupo por nombre e id; un chat privado solo por su id
  tapado, porque su "nombre" es el de la persona.
- `comandoParaLog`: de un comando, solo las dos primeras palabras
  (`/mbot new …`). El resto puede ser una frase, una pregunta o un cumpleaños.

También se sacaron el texto de la frase enviada, el nombre del cumpleañero
(también de la etiqueta de timeout) y el código de vinculación, que es una
credencial y se ve en `/pair`. El dueño de un LLM se loguea por su número de
LLM y no por su nombre o teléfono.

**Decisiones.** Facu pidió avanzar solo con las recomendaciones: últimos 4
dígitos y no el número entero ni un hash; los grupos enteros; el mail de
alertas se sigue logueando (es el del admin).

**Qué se probó.** `npm test` con 4 casos nuevos sobre los helpers. Una
búsqueda en el código de variables con datos personales dentro de
`console.*`: lo que queda son nombres de grupos, el mail del admin y nombres
de herramientas. La salida de los tests no sirve como prueba: casi no pasa por
esos logs.

**Qué no se probó.** Los logs reales en el server después del deploy.
**Pendiente.** `pm2-logrotate` en el server (ver PLAN): los logs viejos siguen
ahí con los datos de antes.

## 2026-12-02 — Permisos de las tools del LLM

**Qué se hizo.** En el privado del super admin, el modelo tenía a la vez la
búsqueda web y `admin_decir`. Una página o un PDF con instrucciones podía
hacer que el bot publicara en cualquier grupo. Ahora:

- **Turno contaminado** (`tools.paraMensaje`): si el turno trae archivos,
  `admin_decir` no se ofrece. Apenas el modelo usa `web_search`, `llm-api.js`
  le pide a `tools.trasWeb` la lista para el resto del turno, sin
  `admin_decir`, y `ejecutar` lo rechaza. Si ya se había usado antes en el
  turno, queda en la lista (la API pide que exista una tool que aparece en el
  historial), pero igual no se ejecuta más.
- `admin_decir` rechaza textos con links.
- En grupos, el archivo de un mensaje citado entra solo si es de quien
  pregunta (`tools.aceptaArchivoCitado`, por teléfono o lid). Por privado,
  como antes.
- Al prender el live, el grupo también ve a dónde van sus mensajes
  (Anthropic con la key de X, o la PC de X).
- `web` (solo por privado) lo decide `tools.js`; `live.js` ya no.

**Decisiones de Facu.** Contaminación por turno, sin perder la búsqueda web en
su privado. Sin links en `admin_decir` (un link se manda a mano con
`/admin say`). Solo archivos propios en grupos. El aviso al grupo.

**Qué se probó.** `npm test` con 7 casos nuevos, entre ellos el loop de
`llm-api` con un cliente falso: después de `web_search`, `admin_decir` sale de
la lista y no manda nada.

**Qué no se probó.** Con la API real: una búsqueda web seguida de un pedido
de `admin_decir` en el mismo turno.

## 2026-12-02 — ffmpeg encerrado en bwrap

**Qué se hizo.** ffmpeg abre archivos de cualquier miembro con decodificadores
en C. Con `env: {}` (en #5) ya no veía las keys del entorno, pero un exploit
igual podía leer el `.env`, la base, la sesión de WhatsApp y `~/.ssh`, y tenía
red. Ahora `sticker.js` lo corre con `bwrap --unshare-all --clearenv
--die-with-parent`: ve solo su binario (estático) y la carpeta temporal del
sticker en `/dev/shm`. Al arrancar se prueba una vez que `bwrap` ande. Si no
anda, en producción se rechazan los stickers ("No pude armar ese sticker") y
fuera de producción ffmpeg corre directo con un aviso (Windows y el CI).

**Decisiones de Facu.** `bwrap` y no `unshare` (que solo saca la red) ni
`systemd-run`. Falla cerrado en producción. Sin tope de memoria por ahora. No
se armó un módulo común con `imagen.js`: usan mecanismos distintos (permisos
de Node frente a un binario nativo), así que sería un seam hipotético.

**En el server.** Facu instaló `bubblewrap` 0.9.0 (`sudo` pide contraseña).
Ubuntu 24.04 permite user namespaces sin root, así que bwrap corre sin
privilegios.

**Qué se probó.** En el server, con los mismos argumentos del código: sticker
animado de un video con audio (2,9 s), volumedetect, opus y foto. Adentro del
sandbox no se ve el `.env`, no hay `/bin` y la red da "Network is
unreachable". También `sticker.js` de punta a punta en el server con
`NODE_ENV=production`: animado con audio. La prueba encontró un bug: `--dev
/dev` después del `--bind` tapaba la carpeta en `/dev/shm`; ahora va antes.
`npm test` con un caso nuevo sobre los argumentos de bwrap.

**Qué no se probó.** Un sticker real pedido por WhatsApp después del deploy.

## 2026-12-02 — Módulo de acceso al panel web

**Qué se hizo.** Las rutas `/frases` e `/ideas`, la pantalla de llave y la
entrega de la llave por WhatsApp pasaron a `panel-web.js`. `index.js` solo
llama a `montarPanel(app)`, y `commands.js` a `mandarLlave(...)`, que antes
estaba copiado en `/mbot list` e `/ideas list`.

- El link `?key=` se canjea por una cookie y redirige a la URL limpia: la
  llave ya no queda en el historial, en localStorage ni en el Referer. Los
  DELETE se autentican con la cookie. "Cerrar sesión" es un POST a `/salir`.
- Sin llave válida, la pantalla de login es idéntica para cualquier id y no
  muestra el nombre del chat: ya no sirve para averiguar quién usa el bot.
  Un chat dado de baja no abre el panel ni con su llave.
- Llaves nuevas de 128 bits (`rotateGroupToken`). Se renuevan al dar de baja
  el chat y con `/mbot llave nueva` (admins), que avisa en el chat sin
  mostrarla y le manda la nueva por privado a quien la pidió.
- Headers en todo el server: `X-Frame-Options: DENY`,
  `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`,
  `Cache-Control: no-store`, `nosniff`. Los ids del DELETE tienen que ser
  hasta 500 enteros (si no, 400).

**Decisiones de Facu.** Se mantiene el panel en chats privados, con respuesta
uniforme. La llave viaja en una cookie que guarda la llave misma, 30 días. Se
renueva al dar de baja y a pedido, sin vencimiento periódico. Las llaves de
64 bits que ya existen siguen valiendo hasta que se renueven: con el límite de
pedidos no se pueden adivinar. Headers a mano, sin `helmet`. La cookie quedó
`SameSite=Lax` y no `Strict`: con `Strict`, el link abierto desde WhatsApp Web
en la compu caía en el login.

**Qué se probó.** `npm test` con 15 casos nuevos del panel por HTTP real
(`app.listen(0)`): login uniforme, canje por cookie, headers, 401 y 400 en
DELETE, cerrar sesión, renovación y baja.

**Qué no se probó.** El flujo en un navegador real a través del túnel: abrir
el link desde WhatsApp Web y desde el celular, borrar y cerrar sesión.

## 2026-12-02 — Dependencias y ffmpeg sin secretos

**Qué se hizo.** Una auditoría pensada desde ISO 27001/27701 no encontró
inyección SQL, de comandos ni path traversal. Encontró dos cosas urgentes:

- `npm audit` daba 24 vulnerabilidades. `ws@8.22.0` se podía tumbar con pings
  sin autenticar, y el gateway del LLM está expuesto. `npm audit fix` subió
  ws a 8.23.1 y arregló la cadena de express. nodemailer pasó a la 10: el uso
  de `notify.js` (createTransport y sendMail) no cambia. Quedan 17, todas en
  zod y en la descarga de Chromium de puppeteer, que no se alcanzan (ver PLAN).
  Se agregó `.github/dependabot.yml`, semanal.
- ffmpeg parsea archivos de cualquier miembro y heredaba el entorno entero
  (`LLM_KEY_SECRET`, `SMTP_PASS`, `PAIR_TOKEN`). Ahora corre con el entorno
  vacío (solo `SystemRoot` en Windows).

**Decisión de Facu.** Hacer estos dos primero y después el módulo de acceso al
panel web (queda en el PLAN como prioridad alta).

**Qué se probó.** `npm test` (incluye stickers con ffmpeg) y un envío de
nodemailer 10 con `jsonTransport`.

**Qué no se probó.** Un mail real con nodemailer 10 ni un sticker en el server
Linux con el entorno vacío.

## 2026-12-02 — Las 7 alertas de seguridad de code scanning

**Qué se hizo.** GitHub (CodeQL) marcó 7 alertas. Las 7 se arreglaron:

- XSS (4 alertas, `index.js`). El nombre del grupo iba sin escapar en el
  `<title>` del login, del panel de frases y del de ideas. Lo cambia cualquiera
  del grupo de WhatsApp, así que se podía meter un `</title><script>`. Ahora
  pasa por `safeHTML`. Además, el `groupId` y la llave que se meten en los
  `<script>` pasan por `jsStr`: JSON con `<` escapado, para que un
  `</script>` no cierre el bloque.
- Sin límite de pedidos (2 alertas). `/frases`, `/ideas` (GET y DELETE) y
  `/pair` aceptaban adivinar llaves sin freno. Ahora tienen
  `express-rate-limit`: 60 pedidos cada 15 min por IP. Como todo entra por
  cloudflared en localhost, se puso `trust proxy` en `loopback`, así `req.ip`
  es la IP real que agrega Cloudflare y no 127.0.0.1 para todos.
  Las llaves se comparan con `timingSafeEqual` (`llaveValida`), que además
  rechaza llaves que no sean texto (`?key=a&key=b`).
- Workflow sin permisos (1 alerta). `deploy.yml` ahora pide solo
  `contents: read` para el token de Actions.

**Qué se probó.** `npm test` y un chequeo a mano de `jsStr` y `llaveValida`.

**Qué no se probó.** El límite contra el túnel real: confirmar en el server
que dos IPs distintas no comparten el contador (si `req.ip` diera 127.0.0.1,
todos compartirían los 60 pedidos).
## 2026-12-02 — Pedido de crédito en el README

**Qué se hizo.** Sección "Licencia y crédito" al final del README: el proyecto
es MIT y se agradece que quien lo use mencione "Basado en MotiBot, de
facusora01". No cambia la licencia.

**Decisión de Facu.** Pedir el crédito sin exigirlo. Se evaluó AGPL-3.0 con un
término de atribución (sección 7b), que sí obliga, y se descartó para no
frenar a quien lo quiera usar.

**Qué se probó.** Nada que probar: solo texto.
## 2026-12-02 — La cola de stickers prometía la mitad del tiempo

**Qué se hizo.** Facu probó la cola en 2° o 3° lugar: le prometió unos 45
segundos y el sticker tardó 1 min 30 s. Había dos causas. Primero, fotos y
videos compartían un solo promedio, así que una foto previa lo bajaba y un
video se estimaba como si fuera rápido. Segundo, se medía solo bajar y
convertir el archivo, sin subir el audio ni mandar el sticker. Ahora
`sticker.js` lleva un promedio por tipo (fotos arrancan en 8 s, videos y GIF
en 45 s). Cada pedido de la cola suma según su tipo, que se sabe antes de
bajar el archivo. El envío pasa a correr dentro del turno de la cola (un
`enviar` que le pasa `index.js`), así lo medido es lo que espera la gente. A
cambio, el que sigue espera también ese envío. El log muestra los segundos de
cada sticker.

**Qué se probó.** `npm test`, con un caso nuevo: con un video armándose y una
foto y otro video en la cola, la estimación suma según el tipo.

**Qué no se probó.** La cola real en WhatsApp. Por dónde seguir: repetir la
prueba con 2 o 3 videos y ajustar los valores iniciales con el log.

## 2026-12-02 — Video sin sonido ya no da sticker "con sonido" mudo

**Qué se hizo.** Facu encontró que un video sin sonido salía como sticker con
sonido, pero sin sonar. Causa: el video traía la pista de audio en silencio,
y solo se descartaba el audio si no había pista. Ahora `sticker.js` mide el
pico con `volumedetect` antes de codificar y, si está por debajo de -60 dB
(`SILENCIO_DB`), manda el sticker sin audio.

**Qué se probó.** `npm test`, con un caso nuevo: video con pista `anullsrc`
sale animado y sin audio.

**Qué no se probó.** El video real que falló, ni un GIF (los GIF de WhatsApp
llegan como mp4 sin pista, así que ya salían sin audio).

## 2026-12-02 — Stickers 1:1, recortados al centro

**Qué se hizo.** Una foto o video que no era cuadrado se achicaba hasta entrar
en 512x512 y el resto quedaba transparente, así que el sticker se veía chico.
Ahora se escala hasta cubrir 512x512 y se recorta al centro (`sticker.js`,
`AJUSTE`): llena todo el sticker.

**Decisión de Facu.** Relación 1:1 llenando el cuadro, aunque se pierdan los
bordes de las fotos verticales u horizontales.

**Qué se probó.** Una imagen 1280x720 sale en 512x512; `npm test` pasa.

**Qué no se probó.** Un sticker real en WhatsApp.

## 2026-12-02 — Cola de stickers

**Qué se hizo.** Antes, si llegaba un pedido mientras se armaba otro sticker,
contestaba "probá en un ratito" y lo descartaba. Ahora queda en una cola (de a
uno, en orden, hasta 10 esperando) y el bot contesta enseguida: "Te anoté en
la cola: estás 2°. Te lo mando en unos 40 segundos". La estimación usa un
promedio móvil de lo que tardan los stickers que pasan por ffmpeg (arranca
en 20 s), menos lo que ya lleva el que se está armando. En la cola solo queda
el mensaje: el archivo se baja recién cuando le toca, para no juntar videos
en memoria. El chequeo de memoria libre se hace al arrancar cada uno.

**Decisión de Facu.** Cola con posición y tiempo estimado, en vez de rechazar.

**Qué se probó.** `npm test`: tres tareas salen en orden, de a una, y avisan
la posición a las que esperan.

**Qué no se probó.** Dos pedidos reales a la vez en WhatsApp.

## 2026-12-02 — Stickers de hasta 10 s

**Qué se hizo.** Los stickers animados (con o sin audio) salían cortados a
4,8 s. Facu rehízo con `/mbot sticker` un sticker con sonido hecho en Android
que suena bien, y se leyó desde el Chrome del server: animación de 10 s (150
cuadros a 15 fps) y audio de 10 s, opus mono 48 kHz a ~71 kbps. El tope de
"menos de 5 s" era falso: el "Couldn't play sticker sound" de antes venía de
otra cosa (lo más probable, `duration` como texto, ya arreglado). Ahora
animación y audio van a 10 s; si no entra en 500 KB se bajan calidad y fps, y
recién al final la duración (7 s, 5 s). El timeout de ffmpeg pasó de 30 a
60 s: un intento de 10 s de un 1080p tarda ~16 s en el server.

**Qué se probó.** `npm test`: un video de 12 s sale con animación y audio de
10 s. Medido en el server el tiempo de un 1080p.

**Qué no se probó.** Que Android reproduzca el audio de 10 s de un sticker
armado por el bot desde un video (sí suena el de 10 s rehecho tal cual).

**Por dónde seguir.** Probar en WhatsApp real un video largo con audio.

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
~~Android solo reproduce el audio si dura menos de 5 s~~ (falso, ver la
entrada de arriba: van hasta 10 s). Con 5 s justos mostraba "Couldn't play
sticker sound". Se corta en 4,8 s, opus mono 48 kHz,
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
