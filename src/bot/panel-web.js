// ─── PANEL WEB (frases e ideas de cada chat) ──────────────────────────────────
// Las rutas /frases/:id e /ideas/:id, su pantalla de llave y el envío de la
// llave por WhatsApp. index.js arma el servidor y llama a montarPanel(app).
//
// La llave viaja en una cookie: el link con ?key= se canjea una vez por la
// cookie y redirige a la URL limpia, así la llave no queda en el historial,
// en la barra ni en el Referer. Sin llave válida, la respuesta es la misma
// exista o no el chat: el panel no sirve para averiguar qué chats hay.
const crypto = require("crypto");
const { rateLimit } = require("express-rate-limit");
const db = require("../services/database");
const { getTunnelUrl } = require("../services/tunnel-url");

const COOKIE = "mbot_llave";
const COOKIE_MS = 30 * 24 * 60 * 60 * 1000;
const PANELES = ["frases", "ideas"];
const MAX_IDS = 500;

// Las páginas con llave se pueden adivinar a fuerza bruta: 60 pedidos cada
// 15 min por IP alcanzan de sobra para un humano.
const limiteLlave = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false });

function safeHTML(str) {
  if (!str) return "";
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };
  return str.replace(/[&<>"']/g, m => map[m]);
}

// Compara la llave sin filtrar por tiempo cuántos caracteres acertó.
function llaveValida(key, token) {
  if (typeof key !== "string" || typeof token !== "string" || !token) return false;
  const a = Buffer.from(key), b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Ruta del panel tal como la pide el navegador: la "@" del id va literal (el
// navegador no la escapa en el path), y el Path de la cookie tiene que
// coincidir con eso o la cookie no se manda.
function ruta(panel, groupId) {
  return `/${panel}/${encodeURIComponent(groupId).replace(/%40/g, "@")}`;
}

// El chat solo si existe, está activo y la llave es la suya. Cualquier otro
// caso da null, sin distinguir cuál: así nadie puede enumerar chats.
function chatConLlave(groupId, key) {
  const group = db.getGroup(groupId);
  return group && group.active && llaveValida(key, group.web_token) ? group : null;
}

// Cookie a mano, sin cookie-parser: solo nos interesa una.
function llaveDeCookie(req) {
  const m = /(?:^|;\s*)mbot_llave=([^;]*)/.exec(req.headers.cookie || "");
  return m ? m[1] : undefined;
}

// Una cookie por panel, con la misma llave: un solo link abre los dos.
// Lax y no Strict: el link de la llave se abre desde WhatsApp Web (otro
// sitio), y con Strict la cookie no viaja en esa navegación. Los DELETE
// siguen a salvo: Lax no manda la cookie en un fetch desde otro sitio.
function opcionesCookie(panel, groupId) {
  return { httpOnly: true, secure: true, sameSite: "lax", path: ruta(panel, groupId) };
}

function ponerCookies(res, groupId, key) {
  for (const p of PANELES) res.cookie(COOKIE, key, { ...opcionesCookie(p, groupId), maxAge: COOKIE_MS });
}

function borrarCookies(res, groupId) {
  for (const p of PANELES) res.clearCookie(COOKIE, opcionesCookie(p, groupId));
}

// No se puede meter en un iframe ni cachear, y no deja la URL en el Referer.
function cabeceras(req, res, next) {
  res.set({
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  next();
}

// Ids del body de un DELETE: hasta 500 enteros (o strings de dígitos, que es
// lo que manda el checkbox). Cualquier otra cosa → null.
function idsValidos(v) {
  if (!Array.isArray(v) || v.length > MAX_IDS) return null;
  const ids = v.map(x => (typeof x === "number" || (typeof x === "string" && /^\d+$/.test(x))) ? Number(x) : NaN);
  return ids.every(Number.isSafeInteger) ? ids : null;
}

// Misma pantalla de llave para los dos paneles y para cualquier id: no lleva
// el nombre del chat ni el id, así no confirma si el chat existe.
function paginaLogin(fallo) {
  return `
      <!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="UTF-8"><title>🔒 Login - MotiBot</title>
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          body { font-family: sans-serif; background: #1a1a2e; color: white; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; }
          .login-box { background: #16213e; padding: 30px; border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); text-align: center; width: 320px; border: 1px solid #0f3460; }
          input { width: 100%; padding: 12px; margin: 20px 0; border-radius: 6px; border: none; background: #0f3460; color: white; box-sizing: border-box; text-align: center; }
          button { background: #e94560; color: white; border: none; padding: 12px; width: 100%; border-radius: 6px; cursor: pointer; font-weight: bold; }
          .error { color: #ff4d4d; font-size: 0.8em; margin-top: 10px; }
        </style>
      </head>
      <body>
        <!-- Sin action: un GET vuelve a esta misma ruta con ?key=, que pasa por
             el mismo canje por cookie que el link de WhatsApp. -->
        <form class="login-box" method="get">
          <h2>MotiBot 🤖</h2>
          <p>Ingresá la llave del panel</p>
          <input type="password" name="key" placeholder="••••••••••••••••" required autocomplete="off">
          <button>INGRESAR</button>
          ${fallo ? '<p class="error">❌ Llave inválida</p>' : ''}
        </form>
      </body>
      </html>
    `;
}

function paginaFrases(group) {
  const groupId = group.group_id;
  const frases = db.getCustomPhrasesList(groupId);
  return `
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8"><title>Panel - ${safeHTML(group.group_name)}</title>
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        :root { --bg: #f8f9fa; --border: #dee2e6; --primary: #007bff; --danger: #dc3545; }
        body { font-family: sans-serif; background: var(--bg); margin: 0; padding: 20px; color: #212529; }
        .container { max-width: 900px; margin: auto; background: white; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.05); overflow: hidden; }
        .header { padding: 20px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
        .search-bar { width: 100%; padding: 10px; border: 1px solid var(--border); border-radius: 5px; margin-top: 10px; }
        .phrase-row { display: flex; align-items: center; padding: 12px 20px; border-bottom: 1px solid var(--border); gap: 15px; }
        .phrase-row:hover { background: #f1f3f5; }
        .phrase-row.hidden { display: none; }
        .content-col { flex: 1; min-width: 0; }
        /* La frase entera, en varias líneas si hace falta: cortada con "…" no se leía. */
        .phrase-text { font-weight: 500; white-space: pre-line; overflow-wrap: anywhere; display: block; margin-bottom: 4px; }
        .meta-col { text-align: right; font-size: 0.85em; color: #6c757d; min-width: 150px; }
        /* En el celular la columna del autor le comía el ancho a la frase: va abajo. */
        @media (max-width: 600px) {
          body { padding: 10px; }
          .phrase-row { flex-wrap: wrap; align-items: flex-start; gap: 6px 12px; padding: 12px 14px; }
          .phrase-row .p-cb { margin-top: 4px; }
          .content-col { flex-basis: calc(100% - 40px); }
          .meta-col { flex-basis: 100%; min-width: 0; text-align: left; padding-left: 28px; }
        }
        .actions-bar { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: #343a40; color: white; padding: 12px 25px; border-radius: 50px; display: none; align-items: center; gap: 20px; box-shadow: 0 5px 15px rgba(0,0,0,0.2); }
        .btn { padding: 6px 12px; border-radius: 4px; border: none; cursor: pointer; font-weight: bold; }
        .btn-del { background: var(--danger); color: white; }
        .btn-out { background: transparent; border: 1px solid var(--danger); color: var(--danger); }
        .btn-idea { background: #ffc107; color: #212529; text-decoration: none; display: inline-block; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h3 style="margin:0">📚 ${safeHTML(group.group_name)} (${frases.length})</h3>
          <div style="display:flex; gap:8px;">
            <a class="btn btn-idea" href="${safeHTML(ruta("ideas", groupId))}">💡 Ideas (${db.countIdeas(groupId)})</a>
            <form method="post" action="${safeHTML(ruta("frases", groupId))}/salir" style="margin:0">
              <button class="btn btn-out">Cerrar Sesión 🔒</button>
            </form>
          </div>
          <input type="text" id="sIn" class="search-bar" placeholder="🔍 Buscar frase o autor..." onkeyup="filter()">
        </div>
        <div id="pList">
          ${frases.map(f => `
            <div class="phrase-row" data-s="${safeHTML(f.phrase + ' ' + f.author).toLowerCase()}">
              <input type="checkbox" class="p-cb" value="${f.id}" onchange="updateBar()">
              <div class="content-col">
                <span class="phrase-text" title="${f.source === 'add' ? 'Agregada con /add (reply)' : 'Agregada con /new'}">${f.source === 'add' ? '🗣️ ' : ''}"${safeHTML(f.phrase)}"</span>
                <small>— ${safeHTML(f.author)}</small>
              </div>
              <div class="meta-col">👤 ${safeHTML(f.added_by || 'Anónimo')}<br>ID: #${f.id}</div>
            </div>
          `).join('')}
        </div>
      </div>
      <div id="aBar" class="actions-bar">
        <span id="cText">0 seleccionadas</span>
        <button class="btn btn-del" onclick="deleteSelected()">🗑️ Borrar Seleccionadas</button>
      </div>
      <script>
        function filter() {
          const q = document.getElementById('sIn').value.toLowerCase();
          document.querySelectorAll('.phrase-row').forEach(r => r.classList.toggle('hidden', !r.dataset.s.includes(q)));
        }
        function updateBar() {
          const n = document.querySelectorAll('.p-cb:checked').length;
          document.getElementById('aBar').style.display = n > 0 ? 'flex' : 'none';
          document.getElementById('cText').innerText = n + " seleccionadas";
        }
        async function deleteSelected() {
          if(!confirm('¿Borrar frases seleccionadas?')) return;
          const ids = Array.from(document.querySelectorAll('.p-cb:checked')).map(c => c.value);

          try {
            // La llave va sola en la cookie (mismo origen).
            const res = await fetch(window.location.pathname, {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ phraseIds: ids })
            });
            if(res.ok) window.location.reload();
            else {
              const err = await res.json();
              alert('❌ Error: ' + (err.error || 'No se pudo borrar'));
            }
          } catch(e) { alert('❌ Error de conexión al servidor.'); }
        }
      </script>
    </body>
    </html>
  `;
}

function paginaIdeas(group) {
  const groupId = group.group_id;
  const ideas = db.getIdeasRanking(groupId);
  const maxVotos = ideas.reduce((max, i) => Math.max(max, i.votes), 0);
  return `
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8"><title>Ideas - ${safeHTML(group.group_name)}</title>
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        :root { --bg: #f8f9fa; --border: #dee2e6; --danger: #dc3545; --gold: #ffc107; }
        body { font-family: sans-serif; background: var(--bg); margin: 0; padding: 20px; color: #212529; }
        .container { max-width: 900px; margin: auto; background: white; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.05); overflow: hidden; }
        .header { padding: 20px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
        .idea-row { display: flex; align-items: center; padding: 12px 20px; border-bottom: 1px solid var(--border); gap: 15px; }
        .idea-row:hover { background: #f1f3f5; }
        .content-col { flex-grow: 1; }
        .idea-text { font-weight: 500; }
        .votes { min-width: 90px; text-align: right; font-weight: bold; color: #856404; }
        .bar { height: 6px; background: var(--gold); border-radius: 3px; margin-top: 6px; }
        .btn { padding: 6px 12px; border-radius: 4px; border: none; cursor: pointer; font-weight: bold; }
        .btn-del { background: var(--danger); color: white; }
        .btn-back { background: #6c757d; color: white; text-decoration: none; display: inline-block; }
        .actions-bar { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: #343a40; color: white; padding: 12px 25px; border-radius: 50px; display: none; align-items: center; gap: 20px; box-shadow: 0 5px 15px rgba(0,0,0,0.2); }
        .empty { padding: 40px; text-align: center; color: #6c757d; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h3 style="margin:0">💡 Ideas — ${safeHTML(group.group_name)} (${ideas.length})</h3>
          <a class="btn btn-back" href="${safeHTML(ruta("frases", groupId))}">← Volver a frases</a>
        </div>
        ${ideas.length === 0
          ? `<div class="empty">Todavía no hay ideas. Se cargan desde el grupo con <code>/idea &lt;recomendación&gt;</code>.</div>`
          : ideas.map(i => `
            <div class="idea-row">
              <input type="checkbox" class="i-cb" value="${i.id}" onchange="updateBar()">
              <div class="content-col">
                <span class="idea-text">${safeHTML(i.text)}</span>
                <div><small>— ${safeHTML(i.author)} · ID #${i.id}</small></div>
                ${i.votes > 0 ? `<div class="bar" style="width:${maxVotos ? Math.round((i.votes / maxVotos) * 100) : 0}%"></div>` : ''}
              </div>
              <div class="votes">🗳️ ${i.votes}</div>
            </div>
          `).join('')}
      </div>
      <div id="aBar" class="actions-bar">
        <span id="cText">0 seleccionadas</span>
        <button class="btn btn-del" onclick="deleteSelected()">🗑️ Borrar Seleccionadas</button>
      </div>
      <script>
        function updateBar() {
          const n = document.querySelectorAll('.i-cb:checked').length;
          document.getElementById('aBar').style.display = n > 0 ? 'flex' : 'none';
          document.getElementById('cText').innerText = n + " seleccionadas";
        }
        async function deleteSelected() {
          if(!confirm('¿Borrar ideas seleccionadas? También se borran sus votos.')) return;
          const ids = Array.from(document.querySelectorAll('.i-cb:checked')).map(c => c.value);

          try {
            const res = await fetch(window.location.pathname, {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ideaIds: ids })
            });
            if(res.ok) window.location.reload();
            else {
              const err = await res.json();
              alert('❌ Error: ' + (err.error || 'No se pudo borrar'));
            }
          } catch(e) { alert('❌ Error de conexión al servidor.'); }
        }
      </script>
    </body>
    </html>
  `;
}

// Lo que cambia entre un panel y otro.
const PANEL = {
  frases: { pagina: paginaFrases, campo: "phraseIds", borrar: (g, ids) => db.deleteMultiplePhrases(g, ids) },
  ideas: { pagina: paginaIdeas, campo: "ideaIds", borrar: (g, ids) => db.deleteIdeas(g, ids) },
};

function montarPanel(app) {
  app.use(cabeceras);

  for (const panel of PANELES) {
    const { pagina, campo, borrar } = PANEL[panel];

    app.get(`/${panel}/:groupId`, limiteLlave, (req, res) => {
      const { groupId } = req.params;
      // Link con ?key=: se canjea por la cookie y se va a la URL limpia.
      if (req.query.key !== undefined) {
        if (!chatConLlave(groupId, req.query.key)) return res.send(paginaLogin(true));
        ponerCookies(res, groupId, req.query.key);
        return res.redirect(303, ruta(panel, groupId));
      }
      const group = chatConLlave(groupId, llaveDeCookie(req));
      if (!group) return res.send(paginaLogin(false));
      res.send(pagina(group));
    });

    app.delete(`/${panel}/:groupId`, limiteLlave, (req, res) => {
      const { groupId } = req.params;
      if (!chatConLlave(groupId, llaveDeCookie(req))) {
        console.warn(`⚠️ Borrado de ${panel} RECHAZADO: llave incorrecta.`);
        return res.status(401).json({ error: "Llave maestra incorrecta o caducada." });
      }
      const ids = idsValidos(req.body?.[campo]);
      if (!ids) return res.status(400).json({ error: `Hasta ${MAX_IDS} ids numéricos.` });

      try {
        borrar(groupId, ids);
        console.log(`✅ Se borraron ${ids.length} ${panel} del chat ${require("../services/log-privado").ocultarId(groupId)}.`);
        res.json({ success: true });
      } catch (error) {
        console.error(`❌ Error borrando ${panel}:`, error);
        res.status(500).json({ error: "Error interno del servidor al borrar." });
      }
    });

    // Cerrar sesión: borra las dos cookies y vuelve a la pantalla de llave.
    app.post(`/${panel}/:groupId/salir`, limiteLlave, (req, res) => {
      borrarCookies(res, req.params.groupId);
      res.redirect(303, ruta(panel, req.params.groupId));
    });
  }
}

const AVISO_PUBLICO = {
  frases: (nombre, url) =>
    `📚 *Panel de Gestión - ${nombre}*\n\n` +
    `Entren acá para ver las frases:\n👉 ${url}\n\n` +
    `_(Nota: Se requiere la llave de acceso enviada al administrador)_`,
  ideas: (nombre, url) =>
    `💡 *Panel de Ideas - ${nombre}*\n\n` +
    `Entren acá para ver todas las ideas y sus votos:\n👉 ${url}\n\n` +
    `_(Nota: Se requiere la llave de acceso enviada al administrador)_`,
};

// Manda la llave del panel: en el chat, el link limpio (o `aviso`, si se
// pasa); al privado de quien la pidió, el link con la llave y la llave sola.
// Los chequeos de admin y de chat registrado los hace quien llama.
async function mandarLlave(message, client, groupId, panel, aviso = null) {
  // getTunnelUrl() lee la URL vigente del túnel (archivo .tunnel_url que
  // actualiza scripts/tunnel.sh), no una env var congelada.
  const baseUrl = getTunnelUrl();
  if (!baseUrl) {
    return message.reply("⚠️ Error de configuración: no hay URL de túnel disponible.");
  }

  const group = db.getGroup(groupId);
  const token = group?.web_token;
  if (!token) {
    return message.reply("⚠️ Error: Este grupo no tiene un token de seguridad generado.");
  }

  const url = baseUrl + ruta(panel, groupId);
  await message.reply(aviso || AVISO_PUBLICO[panel](group.group_name, url));

  try {
    const adminId = message.author || message.from;
    await client.sendMessage(adminId,
      `🔐 *Llave Maestra Privada*\n\n` +
      `Entrá directo al panel${panel === "ideas" ? " de ideas" : ""} de *${group.group_name}*:\n` +
      `👉 ${url}?key=${token}\n\n` +
      `Tu dispositivo va a recordar el acceso, no hace falta volver a ingresarla.\n\n` +
      `Si te la piden igual, el token te lo mando en el mensaje de abajo, solo, para que lo copies fácil.\n\n` +
      `⚠️ _No compartas estos mensajes con nadie del grupo._`
    );
    // El token va solo y sin formato: así se copia con un toque, sin
    // arrastrar texto ni los asteriscos del negrita.
    await client.sendMessage(adminId, token);
  } catch (error) {
    console.error("❌ Error enviando la llave por privado:", error);
    return message.reply("⚠️ No pude mandarte la llave por mensaje privado. ¿Me tenés bloqueado?");
  }
}

module.exports = { montarPanel, mandarLlave, limiteLlave, llaveValida, safeHTML };
