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

## En curso

- **Stickers (`/mbot sticker`)**: estático, animado y animado con audio.
  Código y test listos (`npm test` pasa). Falta desplegar y probarlo en un
  grupo real, después de re-vincular WhatsApp.

## Pendiente

- **Urgente — re-vincular WhatsApp.** La sesión se cayó el 2026-11-25 y el bot
  quedó esperando el QR. Re-vincular, y después desplegar la rama de la
  separación de granos.
- **Media — irse de los grupos borrados.** El bot sigue adentro de los grupos
  que se borraron de la base. Si alguien hace `/mbot add` ahí, se vuelve a
  registrar de cero.
- **Baja — limpiar las tablas de granos de la base de producción.** Solo si
  algún día molestan. Antes, sacar un backup y exportar `matba_history` y
  `market_history` para `motibot-granos`.
- **Baja — stickers desde stickers animados.** El decoder WebP de ffmpeg no
  lee WebP animado: responder a un sticker animado con `/mbot sticker` da
  error. Las fotos, videos, GIFs y stickers estáticos andan.
