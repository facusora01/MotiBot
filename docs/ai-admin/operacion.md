# Operación de MotiBot (solo para el dueño)

## Arquitectura
Bot de WhatsApp con whatsapp-web.js (Chromium por detrás, librería no oficial) + SQLite (`motivacional.db`), corriendo con pm2 en un servidor propio. Un proceso pm2, `motibot` (reinicio automático con backoff y por memoria a 600 MB), más `cloudflare-tunnel`. Piezas:
- Express en el puerto 3001 (paneles web, página `/pair`), expuesto por un túnel de Cloudflare (`scripts/tunnel.sh`); la URL cambia en cada arranque y el bot la lee de `.tunnel_url`.
- Gateway de LLMs en 127.0.0.1:3002 (`src/llm/gateway.js`), publicado con Tailscale Funnel en `/motibot-llm`. Ahí se conectan los agentes Ollama de la comunidad (`agent/motibot-agent.js`, corre en la PC de cada persona).
- Keys de Claude de la gente: cifradas en la base con `LLM_KEY_SECRET`.

## Deploy
Push a `main` dispara `.github/workflows/deploy.yml`: checkout, conecta a Tailscale (secret `TAILSCALE_AUTHKEY`), `npm ci`, `npm test` y, solo si pasan, entra por SSH (`SSH_HOST`, `SSH_USER`, `SSH_PRIVATE_KEY`): `git reset --hard origin/main`, `npm ci --omit=dev`, reinicia el túnel y el bot (`pm2 delete` + `pm2 start ecosystem.config.js`) y `pm2 save`. El `.env`, `bot_session/` y la base no se versionan.
Si la auth key de Tailscale vence (dura 90 días), el workflow falla en el paso de Tailscale y no llega al servidor. El bot que ya corre sigue andando; solo dejan de desplegarse cambios. Se arregla generando una auth key nueva en Tailscale y actualizando el secret en GitHub.

## Secretos
- Viven en el `.env` del servidor (`chmod 600`). Nombres: `SUPER_ADMINS`, `PAIR_TOKEN`, `BOT_PHONE`, `SMTP_*`, `ALERT_TO`, `LLM_KEY_SECRET`, `LLM_PUBLIC_URL`, `LLM_PORT`, `WA_WEB_VERSION`.
- En GitHub solo van los de deploy: `TAILSCALE_AUTHKEY`, `SSH_HOST`, `SSH_USER`, `SSH_PRIVATE_KEY`.
- Nunca pidas ni repitas valores de secretos.
- Backups: `motivacional.db` y, por separado, el `.env` (sobre todo `LLM_KEY_SECRET`). Base y secreto no deben guardarse juntos: juntos son las keys de Claude en claro. Si se pierde o cambia `LLM_KEY_SECRET`, todas las keys guardadas dejan de servir y la gente tiene que recargarlas. El backup de `bot_session/` es interno, no externo.

## Tareas programadas (hora Argentina)
Un cron corre cada minuto y dentro hace:
- Frase diaria y cumpleaños de cada grupo en su horario (`/mbot clock`, `/mbot freq`); los grupos con las frases automáticas apagadas no las reciben (pero responden todo lo que se les pide).
- Recordatorios del modo live.
- 04:00: limpia keys de IA sin uso (avisa a los 53 días, borra a los 60) y purga el historial de charlas de más de un día.
Aparte: watchdog que reinicia si WhatsApp se cuelga y backup interno de `bot_session/` cada 6 h.

## Quién puede qué
- Cualquiera: frases, cumples, ideas, `/mbot llm ...` por privado.
- Admins del grupo: `add`, `remove`, `lang`, `clock`, `freq`, `use`, `phrase on|off`, `live`, `image on|off`, paneles web (`list`, `ideas list`).
- Super admin (números de `SUPER_ADMINS`, en su chat privado): `/mbot stop` (apaga bot y túnel; se levanta de nuevo por SSH), el panel `/admin ...` (groups, info, rename, disable, enable, leave, delete, say, phrase). Para los demás estos comandos no existen (no contestan).

## Runbook
El modelo no puede ejecutar nada: le dice al dueño qué correr en el servidor.
- Bot no contesta: `pm2 status` (¿`motibot` online?), `pm2 logs motibot --lines 100`. Si está colgado: `pm2 restart motibot`. Si se apagó con `/mbot stop`, hay que levantarlo por SSH.
- "Keys no habilitadas": falta `LLM_KEY_SECRET` en el `.env`. Generar 32 bytes en base64 con `node` (`crypto.randomBytes(32)`), ponerlo en el `.env` y `pm2 restart motibot`. Si ya había keys guardadas con otro secreto, hay que recargarlas.
- LLMs de la comunidad no conectan: `tailscale funnel status` (debe figurar `/motibot-llm` hacia `http://127.0.0.1:3002`) y `LLM_PUBLIC_URL` correcto en el `.env`.
- Sesión de WhatsApp caída: manda un mail (SMTP, `ALERT_TO`) con link a `/pair?key=<PAIR_TOKEN>`, que genera el código en vivo (vence en ~3 min); se ingresa en WhatsApp > Dispositivos vinculados > vincular con número. Alternativa: `pm2 logs motibot` y escanear el QR. Si el mail no llega, poner varias direcciones en `ALERT_TO`.
- Autenticado pero congelado: probar otra `WA_WEB_VERSION` en el `.env` y reiniciar.

## Límites y riesgos
- whatsapp-web.js no es oficial: WhatsApp puede banear el número o romper la librería con una actualización de WhatsApp Web.
- Un solo servidor y un solo proceso: si cae el servidor, la red o Tailscale, cae todo (bot y gateway). Sin réplica.

## Rotación de logs

Los logs de PM2 de MotiBot y su túnel (`~/.pm2/logs/motibot-*.log`,
`cloudflare-tunnel-*.log`) rotan todos los días a las 03:30 (hora de
Argentina) y se guardan 14 días, comprimidos. Lo hace el `logrotate` del
sistema desde un timer de systemd del usuario `sora`, no `pm2-logrotate` (que
deja un proceso de Node corriendo todo el tiempo para algo de un segundo por
día). El server no tiene `cron`.

- Config: `~/.config/logrotate/motibot.conf` (con `copytruncate`: PM2 sigue
  escribiendo sin reiniciar nada). Estado: `~/.config/logrotate/estado`.
- Timer: `~/.config/systemd/user/logrotate-motibot.{service,timer}`.
  `systemctl --user list-timers | grep logrotate` muestra la próxima corrida.
- Los logs de los otros proyectos de PM2 no están incluidos.
