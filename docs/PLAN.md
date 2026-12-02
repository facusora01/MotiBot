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
  pedidos: el que espera recibe su posición y el tiempo estimado.
- Las 7 alertas de code scanning de GitHub (2026-12-02): nombre del grupo
  escapado en el `<title>` de los paneles, valores metidos en `<script>` con
  `jsStr`, límite de 60 pedidos cada 15 min por IP en `/frases`, `/ideas` y
  `/pair`, llaves comparadas en tiempo constante y permisos de solo lectura
  para el token del workflow de deploy.
- Dependencias al día (2026-12-02): `npm audit fix` (ws, express y su
  cadena), nodemailer 10 y Dependabot semanal. ffmpeg corre sin el entorno
  del bot, así no ve las keys.

## En curso

- Nada.

## Pendiente

- **Alta — módulo de acceso al panel web.** Juntar en un solo lugar la
  validación de las 4 rutas: solo ids `@g.us` de grupos activos, no mostrar el
  nombre antes de la llave, llave de 128 bits que rota en la baja, headers
  contra iframes y `no-referrer`, validar el body de los DELETE.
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
- **Media — probar `/mbot image`** después del parche de `__x_id`: sin el
  parche el envío de imágenes fallaba.
- **Baja — sacar el parche de `__x_id` de `index.js`** cuando whatsapp-web.js
  publique en npm el PR #201923.
