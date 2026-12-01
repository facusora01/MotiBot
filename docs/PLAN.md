# Plan de MotiBot

## Hecho

- Bot social completo: frases (clásicas y del grupo), cumpleaños, ideas con
  votación, panel web de frases e ideas, panel `/admin` del super admin.
- LLM en vivo: Ollama de la comunidad (agente + gateway encerrado) y key propia
  de Claude con herramientas (recordatorios, memoria, docs) e imágenes.
- Separación de granos a `motibot-granos` (2026-12-01), sin tocar los datos de
  producción. Backup automático de la base en cada deploy.

## En curso

- Nada.

## Pendiente

- **Alta — el grupo que solo recibía la pizarra.** Tenía las frases apagadas y
  solo recibía la pizarra de granos. Desde la separación no recibe nada
  automático (`/admin phrase` lo lista). Decidir si prenderle las frases o
  sacar el bot.
- **Baja — limpiar las tablas de granos de la base de producción.** Solo si
  algún día molestan. Antes, sacar un backup y exportar `matba_history` y
  `market_history` para `motibot-granos`.
