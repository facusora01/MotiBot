# Plan de MotiBot

## Hecho

- Bot social completo: frases (clásicas y del grupo), cumpleaños, ideas con
  votación, panel web de frases e ideas, panel `/admin` del super admin.
- LLM en vivo: Ollama de la comunidad (agente + gateway encerrado) y key propia
  de Claude con herramientas (recordatorios, memoria, docs) e imágenes.
- Separación de granos a `motibot-granos` (2026-12-01), sin tocar los datos de
  producción. Backup automático de la base en cada deploy.
- Borrados de la base los 4 chats con las frases apagadas (2026-12-01), con
  backup previo en el server.
- Stickers (`/mbot sticker`, 2026-12-02): estático, animado y animado con
  sonido (campo `stickerAudio`), sin el recuadro de WhatsApp y con nombre
  Motibot. Responder a un sticker lo rehace con su animación y sonido.
  Cuadrados 1:1, recortados al centro.
  Animación y audio de hasta 10 s (antes se cortaban en 4,8 s). Cola de
  pedidos: el que espera recibe su posición y el tiempo estimado, con un
  promedio aparte para fotos y para videos, y contando el envío.
- Las 7 alertas de code scanning de GitHub (2026-12-02): nombre del grupo
  escapado en el `<title>` de los paneles, valores metidos en `<script>` con
  `jsStr`, límite de 60 pedidos cada 15 min por IP en `/frases`, `/ideas` y
  `/pair`, llaves comparadas en tiempo constante y permisos de solo lectura
  para el token del workflow de deploy.
- Dependencias al día (2026-12-02): `npm audit fix` (ws, express y su
  cadena), nodemailer 10 y Dependabot semanal. ffmpeg corre sin el entorno
  del bot, así no ve las keys.
- Módulo de acceso al panel web (2026-12-02), en `panel-web.js`. La llave se
  canjea por una cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, 30 días) y la
  URL queda limpia. Sin llave, la respuesta es la misma exista o no el chat, y
  sin el nombre. Un chat dado de baja no abre el panel. Las llaves nuevas son
  de 128 bits, se renuevan al dar de baja y con `/mbot llave nueva`. Headers
  contra iframes y `no-referrer`, ids del DELETE validados. Tests por HTTP.
- ffmpeg en sandbox (2026-12-02): en el server corre adentro de `bwrap`, sin
  red ni entorno, viendo solo su binario y la carpeta temporal del sticker. En
  producción, sin `bwrap` funcionando, no se arman stickers.
- Permisos de las tools del LLM en `tools.js` (2026-12-02): `admin_decir` no
  se ofrece ni se ejecuta en un turno con archivos o después de una búsqueda
  web, y rechaza links. En grupos, el archivo citado entra solo si es de quien
  pregunta. El grupo se entera, al prender el live, de a dónde van sus
  mensajes.
- Logs sin datos personales (2026-12-02), con `log-privado.js`: teléfonos y
  lids con los últimos 4 dígitos, chats privados sin el nombre de la persona,
  de cada comando solo las dos primeras palabras, sin el texto de las frases,
  sin el nombre del cumpleañero y sin el código de vinculación.
- Identidad y permisos (2026-12-02): la activación inmediata de la librería
  custom usa `esSuperAdmin` (antes, desde un @lid, no reconocía al super
  admin). `/admin say` rechaza textos que empiezan con `/`. El caché de
  `isAdmin` se borra cuando cambian los admins de un grupo.
- Retención (2026-12-02): un chat dado de baja se borra entero a los 90 días
  (cron de las 04:00). `/mbot borrar mis datos`, por privado y con
  confirmación, borra lo de una persona en todos los chats y anonimiza sus
  ideas.
- `/mbot phrase off` apaga solo lo automático (2026-12-02): la frase diaria y
  los saludos de cumple. Lo pedido responde igual. Todos los comandos andan en
  español y en inglés.
- Rotación de los logs de MotiBot en el server (2026-12-02): timer de systemd
  del usuario, 14 días (ver `docs/ai-admin/operacion.md`).
- Borrado `/mbot sync` (2026-12-02): era código muerto.
- Grupos viejos sin el teléfono del creador en los logs (2026-12-02):
  `…4455-1600000000@g.us`; los grupos nuevos van enteros.
- Logs con hora de Argentina en 24 h y con el nombre del grupo en los
  stickers; los nombres de relleno se reintentan al arrancar (2026-12-02).
- Prueba real de stickers (2026-12-02): foto 4 s, video con audio 10 s.
- Prueba del panel web en el navegador (2026-12-02).
- Logs viejos vaciados con `pm2 flush motibot` (2026-12-02), después del
  deploy que tapa los teléfonos de los grupos viejos.
- Pedido de crédito en el README (2026-12-02): se agradece mencionar a
  facusora01; la licencia sigue siendo MIT.

## En curso

- Nada.

## Pendiente

- **Baja — probar la cola de stickers en WhatsApp.** Mandar 2 o 3 videos
  seguidos y comparar el tiempo prometido con el real.
- **Baja — renovar las llaves viejas del panel.** Los 5 grupos tienen la de
  64 bits; `/mbot llave nueva` en cada uno da la de 128.
- **Baja — tope de memoria para ffmpeg.** Hoy lo acotan la cola (de a uno)
  y el timeout de 60 s. Agregarlo si el server muestra presión de memoria;
  ojo, `prlimit --as` puede romper ffmpeg por la memoria virtual de los hilos.
- **Baja — CSP estricta en los paneles.** Hoy la CSP es solo
  `frame-ancestors 'none'`; los paneles usan scripts y handlers inline.
- **Baja — vulnerabilidades que quedan en `npm audit`.** zod (por el SDK de
  Anthropic y chromium-bidi) y la cadena de descarga de Chromium de puppeteer
  (basic-ftp, extract-zip, glob, minimatch). No se alcanzan en runtime: el bot
  no valida entrada con zod ni descarga Chromium. Se van cuando
  whatsapp-web.js y el SDK actualicen.

- **Media — irse de los grupos borrados.** El bot sigue adentro de los grupos
  que se borraron de la base. Si alguien hace `/mbot add` ahí, se vuelve a
  registrar de cero.
- **Baja — limpiar las tablas de granos de la base de producción.** Solo si
  algún día molestan. Antes, sacar un backup y exportar `matba_history` y
  `market_history` para `motibot-granos`.
- **Media — probar un sticker de 10 s con audio desde un video** en Android:
  que suene entero.
- **Media — probar la estimación de la cola** con 2 o 3 videos en fila y
  ajustar los valores iniciales (8 s y 45 s) con los segundos que ahora
  muestra el log.
- **Media — probar `/mbot image`** después del parche de `__x_id`: sin el
  parche el envío de imágenes fallaba.
- **Baja — sacar el parche de `__x_id` de `index.js`** cuando whatsapp-web.js
  publique en npm el PR #201923.
