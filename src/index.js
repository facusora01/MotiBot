require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });

// WA Web (sep-2026) dejó de aceptar el __x_id vacío que la 1.34.7 copia del
// modelo de media al mensaje: fotos, videos, audios y documentos fallan con
// "Data passed to getter must include an id property" (los stickers no, que
// van por otro camino). Es el arreglo de una línea del PR #201923 de upstream,
// metido en el código que se inyecta en la página. Tiene que ir antes de
// cargar whatsapp-web.js, que se guarda LoadUtils al cargarse.
// ponytail: sacar cuando npm publique una versión con el PR #201923.
{
  const injected = require("whatsapp-web.js/src/util/Injected/Utils.js");
  const codigo = injected.LoadUtils.toString();
  const ANCLA = "// Bot's won't reply if canonicalUrl is set (linking)";
  if (!codigo.includes("delete message.__x_id")) {
    if (codigo.includes(ANCLA)) {
      // Como string: puppeteer lo evalúa igual que la función original.
      injected.LoadUtils = `(${codigo.replace(ANCLA, `delete message.__x_id;\n        ${ANCLA}`)})()`;
    } else {
      console.warn("⚠️ No pude parchear el envío de media de whatsapp-web.js: cambió la librería.");
    }
  }
}
const { Client, LocalAuth, MessageMedia, Message } = require("whatsapp-web.js");

// WA Web (jul-2026) renombró id._serialized a id.$1 y la 1.34.7 de npm todavía
// lee _serialized: sin esto downloadMedia, reply, getQuotedMessage, react… usan
// un id undefined y la página tira "r". Mismo arreglo que el PR #201832 de upstream.
// ponytail: sacar cuando npm publique una versión con Base._normalizeId.
const patchOriginal = Message.prototype._patch;
Message.prototype._patch = function (data) {
  const r = patchOriginal.call(this, data);
  const id = this.id;
  if (id && id._serialized == null && id.$1 != null) this.id = { ...id, _serialized: id.$1 };
  return r;
};
const qrcode = require("qrcode-terminal");
const cron = require("node-cron");
const fs = require("fs");
const path = require("path");
const { ocultarId, chatParaLog, comandoParaLog, horaParaLog } = require("./services/log-privado");
const db = require("./services/database");
const { getPhraseInstant, iniciarPool } = require("./bot/phrases");
const { handleCommand, handleReaction, esSuperAdmin } = require("./bot/commands");
const { alertarRevinculacion } = require("./services/notify");
const { respaldarSesion, restaurarSesionSiHaceFalta, borrarSesionYBackup } = require("./services/session-backup");
const { getTunnelUrl } = require("./services/tunnel-url");
const live = require("./bot/live");
const llm = require("./llm/llm");
const { traducirComando, PALABRAS_RAIZ } = require("./bot/comandos-en");
const { taparKeys } = require("./llm/llm-api");
const archivos = require("./media/archivos");
const sticker = require("./media/sticker");

const HORA_ENVIO = process.env.HORA_ENVIO || "08:00";

// Perfil de Chromium que usa LocalAuth: <dataPath>/session-<clientId>
const SESSION_DIR = path.join(__dirname, "..", "bot_session", "session-motibot");

// Limpia locks de un Chromium que no cerró bien (si no: "already running" bloquea
// el arranque). Seguro: en el arranque el proceso es nuevo (PM2 reinició), así
// que cualquier lock encontrado es de un huérfano.
function limpiarLocksHuerfanos() {
  const locks = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
  for (const f of locks) {
    try {
      fs.rmSync(path.join(SESSION_DIR, f), { force: true });
    } catch (e) {
      console.warn(`⚠️ No pude limpiar lock ${f}:`, e.message);
    }
  }
}

function buildCronExpression(horaStr) {
  const [h, m] = horaStr.split(":").map(Number);
  return `${m} ${h} * * *`;
}

// No cancela la promesa original (JS no lo permite), pero libera al que espera:
// evita quedar pending eterno si Puppeteer cuelga con la página en mal estado.
const REPLY_TIMEOUT = 30000; // 30s: un reply normal tarda <1s; 30s = trabado
function conTimeout(promise, ms, label = "operación") {
  let t;
  const limite = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(`${label} excedió ${ms}ms`)), ms);
  });
  return Promise.race([promise, limite]).finally(() => clearTimeout(t));
}

function formatMessage(frase, isCustom = false) {
  const emojis = ["🌟", "💪", "🔥", "✨", "🚀", "🌈", "⚡", "🎯", "💡", "🏆"];
  const emoji = emojis[Math.floor(Math.random() * emojis.length)];
  const tag = isCustom ? "⭐ *Frase del día* ⭐" : `${emoji} *Frase del día* ${emoji}`;

  const marca = frase.source === "add" ? "🗣️ " : "";
  return `${tag}\n\n_"${frase.texto}"_\n\n— ${marca}*${frase.autor}*`;
}

async function sendDailyPhrases(client, specificGroupId = null) {
  const allGroups = db.getActiveGroups();
  const groups = specificGroupId
    ? allGroups.filter(g => g.group_id === specificGroupId)
    : allGroups;

  if (groups.length === 0) {
    console.log("📭 No hay grupos activos.");
    return;
  }

  for (const group of groups) {
    try {
      db.checkAndActivateCustom(group.group_id);

      const settings = db.getGroupSettings(group.group_id);
      let frase;
      let isCustom = false;

      // Un chat personal suscripto a la frase diaria recibe el libro clásico:
      // la librería custom es del equipo que la escribió.
      const esGrupo = String(group.group_id).endsWith("@g.us");

      if (esGrupo && settings?.use_custom === "active") {
        const customPhrase = db.getRandomCustomPhrase(group.group_id);
        if (customPhrase) {
          frase = { texto: customPhrase.phrase, autor: customPhrase.author, source: customPhrase.source };
          isCustom = true;
        }
      }

      if (!frase) {
        frase = getPhraseInstant(settings?.language || "es");
      }

      const mensaje = formatMessage(frase, isCustom);
      // timeout: un send trabado no debe frenar el resto de los grupos de este tick.
      await conTimeout(client.sendMessage(group.group_id, mensaje), REPLY_TIMEOUT, `envío a ${chatParaLog(group.group_id, group.group_name)}`);

      const ahora = horaParaLog(new Date(), { conFecha: true });
      console.log(`✉️  [${ahora}] → ${chatParaLog(group.group_id, group.group_name)}`);
    } catch (error) {
      console.error(`❌ Error enviando a ${chatParaLog(group.group_id, group.group_name)}:`, error.message);
    }
  }
}

// El server puede correr en UTC: la fecha "de hoy" tiene que ser la argentina,
// si no un cumple del día 5 se saluda el 4 a las 21hs.
function fechaArgentina() {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const [year, month, day] = partes.split("-").map(Number);
  return { year, month, day, iso: partes };
}

function esBisiesto(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

// Saluda a los cumpleañeros del grupo. El regalo es una frase: del equipo si el
// modo custom está activo, del libro clásico si no.
async function enviarCumpleanios(client, group) {
  const hoy = fechaArgentina();

  const fechas = [{ month: hoy.month, day: hoy.day }];
  // Los nacidos un 29/2 se quedarían sin saludo 3 de cada 4 años: los sumamos al 1/3.
  if (hoy.month === 3 && hoy.day === 1 && !esBisiesto(hoy.year)) {
    fechas.push({ month: 2, day: 29 });
  }

  const cumples = db.getBirthdaysDelDia(group.group_id, fechas, hoy.iso);
  if (!cumples.length) return;

  db.checkAndActivateCustom(group.group_id);
  const settings = db.getGroupSettings(group.group_id);

  for (const cumple of cumples) {
    try {
      let frase = null;
      if (settings?.use_custom === "active") {
        const custom = db.getRandomCustomPhrase(group.group_id);
        if (custom) frase = { texto: custom.phrase, autor: custom.author, source: custom.source };
      }
      if (!frase) frase = getPhraseInstant(settings?.language || "es");

      const nombre = cumple.name || "crack";
      const edad = cumple.year ? hoy.year - cumple.year : null;
      const marca = frase.source === "add" ? "🗣️ " : "";

      // Para que WhatsApp muestre la mención (y le llegue la notificación) el
      // texto tiene que traer el "@<número>"; la lista de mentions sola no
      // alcanza. Va fuera de los asteriscos para que no se coma el formato.
      const arroba = cumple.user_id ? `@${String(cumple.user_id).split("@")[0]}` : nombre;

      const mensaje =
        `🎉🎂 *¡FELIZ CUMPLEAÑOS!* 🎂🎉\n\n` +
        (edad !== null
          ? `${arroba}, hoy soplás *${edad}* velitas. ¡Que sea un año enorme! 🥳\n\n`
          : `${arroba}, ¡que sea un año enorme! 🥳\n\n`) +
        `🎁 Y de regalo, una frase para vos:\n\n` +
        `_"${frase.texto}"_\n\n— ${marca}*${frase.autor}*`;

      await conTimeout(
        client.sendMessage(group.group_id, mensaje, { mentions: cumple.user_id ? [cumple.user_id] : [] }),
        REPLY_TIMEOUT,
        "saludo de cumple"
      );

      // Recién acá: si el envío falló, mañana no lo damos por saludado.
      db.markBirthdayGreeted(group.group_id, cumple.user_id, hoy.iso);
      console.log(`🎂 [${hoy.iso}] Saludo de cumple enviado en ${chatParaLog(group.group_id, group.group_name)}`);
    } catch (error) {
      console.error(`❌ Error saludando un cumple en ${chatParaLog(group.group_id, group.group_name)}:`, error.message);
    }
  }
}

// Sincronización de grupos desactivada temporalmente.
async function syncGroups() {
  console.log("🔄 Sincronización de grupos desactivada.");
}

// Versión de WhatsApp Web que carga el bot. Sin fijarla, Chromium se baja la
// que Meta esté sirviendo ese día, y cuando esa build cambia por dentro la
// librería no la sabe manejar: autentica, queda esperando que AppState salga de
// 'OPENING' —una espera SIN timeout, adentro de la librería— y nunca llega a
// 'ready'. El bot queda congelado sin error ninguno.
//
// El default NO es la build más nueva sino una que sabemos que funcionó: la del
// 9/9/2026, con el bot respondiendo comandos. Fijar la más nueva no alcanzó —
// se congeló igual—, y tiene sentido: lo que rompe es que Meta cambie la página
// por dentro, así que la que sirve es la última con la que la librería anduvo,
// no la última que existe.
//
// Va por env var para poder cambiarla desde el .env sin tocar código ni esperar
// un deploy. Las disponibles están en el repo wa-version (llevan sufijo -alpha).
const WA_WEB_VERSION = process.env.WA_WEB_VERSION || "2.3000.1047079153-alpha";
// {version} es el placeholder que reemplaza la librería (RemoteWebCache).
const WA_WEB_URL = "https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/{version}.html";

console.log(`📌 WhatsApp Web fijado en ${WA_WEB_VERSION}`);

const client = new Client({
  authStrategy: new LocalAuth({
    clientId: "motibot",
    dataPath: path.join(__dirname, "..", "bot_session")
  }),
  webVersion: WA_WEB_VERSION,
  webVersionCache: { type: "remote", remotePath: WA_WEB_URL },
  puppeteer: {
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    protocolTimeout: 120000, // 2min: la página WA cuelga operaciones bajo carga
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run",
      "--no-zygote",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ],
  },
});

// El código de pairing se genera EN VIVO en /pair (expira cada ~3min); por mail
// solo va el aviso + link.
const PAIR_TOKEN = process.env.PAIR_TOKEN || "";
// Vive fuera de session-motibot/ (sobrevive al logout) para distinguir primer
// setup (no alarmar) de re-vinculación tras perder sesión (sí alarmar).
const LINKED_MARKER = path.join(__dirname, "..", "bot_session", ".was_linked");

// Tras LOGOUT o inestabilidad repetida la sesión queda inválida y reiniciar sin
// más solo repite el loop de re-inject. Contamos reinicios inestables seguidos
// (marcador en disco); al límite, borramos sesión+backup antes del próximo boot.
const CLEAN_FLAG = path.join(__dirname, "..", "bot_session", ".clean_on_boot");
const UNSTABLE_COUNTER = path.join(__dirname, "..", "bot_session", ".unstable_count");
const LIMITE_INESTABLE = 2;

function leerContadorInestable() {
  try { return parseInt(fs.readFileSync(UNSTABLE_COUNTER, "utf8"), 10) || 0; }
  catch (e) { return 0; }
}
function resetContadorInestable() {
  try { fs.rmSync(UNSTABLE_COUNTER, { force: true }); } catch (e) { /* nada */ }
}

// Persistido en 'ready' desde client.info.wid, fuera de session-motibot/ para
// sobrevivir al logout. Prioridad: BOT_PHONE del .env, si no, este marcador —
// así tras el primer QR las siguientes re-vinculaciones no necesitan el .env.
const BOT_PHONE_MARKER = path.join(__dirname, "..", "bot_session", ".bot_phone");
function getBotPhone() {
  const env = (process.env.BOT_PHONE || "").replace(/\D/g, "");
  if (env) return env;
  try {
    return (fs.readFileSync(BOT_PHONE_MARKER, "utf8") || "").replace(/\D/g, "");
  } catch (e) {
    return "";
  }
}
let ultimoPairingCode = null; // último código emitido por WhatsApp
let necesitaAuth = false;     // true mientras espera vinculación
let estuvoReady = false;      // ya estuvo conectado al menos una vez
let alertaEnviada = false;    // evita spamear mails
let pairingSolicitado = false;// evita pedir code en cada qr

// En modo QR la función page-side que devuelve el código no está expuesta.
async function pedirPairingCode() {
  try {
    try {
      await client.pupPage.exposeFunction("onCodeReceivedEvent", (code) => {
        client.emit("code", code);
        return code;
      });
    } catch (e) {} // ya estaba expuesta en esta página
    await client.requestPairingCode(getBotPhone());
  } catch (e) {
    console.error(`⚠️ No pude pedir pairing code: ${e?.name || ""} ${e?.message || e}`);
    pairingSolicitado = false; // permitir reintento en el próximo qr
  }
}

// Una alerta por episodio (alertaEnviada resetea en 'ready'). Se llama desde
// 'qr' Y desde el LOGOUT: si el inject post-logout crashea, 'qr' nunca se
// emite y sin esto no llegaría ningún mail.
// Promesa del mail en vuelo. El cierre del proceso la espera: mandar el mail y
// salir de inmediato mataba el envío a mitad del handshake SMTP, que tarda
// segundos. Ese era el motivo por el que una desconexión por LOGOUT podía no
// avisar nunca — justo el caso en el que hace más falta el aviso.
let alertaEnVuelo = null;

function dispararAlertaRevinculacion() {
  const yaVinculado = estuvoReady || fs.existsSync(LINKED_MARKER);
  if (!yaVinculado || alertaEnviada || alertaEnVuelo) return alertaEnVuelo || Promise.resolve();

  const base = getTunnelUrl();
  if (!base) {
    console.warn("⚠️ Sin URL de túnel: el mail va a salir sin link de vinculación.");
  }
  const pairUrl = base ? `${base}/pair?key=${PAIR_TOKEN}` : "(sin URL de túnel disponible)";

  alertaEnVuelo = alertarRevinculacion(pairUrl)
    .then((ok) => {
      // Solo damos el aviso por hecho si SALIÓ. Antes se marcaba antes de
      // enviar, así que un fallo de SMTP dejaba el episodio sin aviso y sin
      // reintento.
      alertaEnviada = !!ok;
      if (!ok) console.error("❌ La alerta de re-vinculación NO se pudo enviar.");
      return ok;
    })
    .catch((e) => {
      console.error("❌ Error inesperado enviando la alerta:", e.message);
      return false;
    })
    .finally(() => { alertaEnVuelo = null; });

  return alertaEnVuelo;
}

client.on("qr", (qr) => {
  necesitaAuth = true;

  console.log("==========================================");
  console.log(`🕒 [${horaParaLog()}] ESPERANDO VINCULACIÓN`);
  console.log("==========================================\n");
  qrcode.generate(qr, { small: true });

  // Pairing es opt-in (solo al abrir /pair): pedirlo acá navegaría la página y
  // podría gatillar el loop post-logout.

  dispararAlertaRevinculacion();
});

client.on("code", (code) => {
  ultimoPairingCode = code;
  // El código no va al log: es una credencial. Se ve en /pair.
  console.log("🔑 Hay un código de vinculación nuevo (se ve en /pair).");
});

// 'authenticated' llega cuando WhatsApp acepta el QR o el código; 'ready',
// cuando la página terminó de cargar y el bot puede trabajar. Entre las dos se
// puede quedar colgado: la página re-inyecta en loop, 'authenticated' se repite
// y 'ready' no llega nunca. Guardamos CUÁNDO fue la primera, para que las
// repeticiones del loop no reinicien la cuenta regresiva.
let autenticadoTs = 0;

client.on("authenticated", () => {
  console.log("✅ Autenticado correctamente.");
  if (!autenticadoTs) autenticadoTs = Date.now();
});
client.on("auth_failure", (msg) => console.error("❌ Error de autenticación:", msg));

let cronRegistrado = false;
let ultimoReadyTs = 0;
let backupProgramado = false;

// Backup diferido 30s + periódico cada 6h; idempotente pese a redisparos de 'ready'.
function programarBackupSesion() {
  if (backupProgramado) return;
  backupProgramado = true;
  setTimeout(respaldarSesion, 30000).unref();
  setInterval(respaldarSesion, 6 * 60 * 60 * 1000).unref();
}

client.on("ready", async () => {
  // 'ready' puede emitirse en ráfaga tras re-inyecciones; colapsamos para no
  // repetir trabajo.
  const ahoraTs = Date.now();
  if (ahoraTs - ultimoReadyTs < 10000) return;
  ultimoReadyTs = ahoraTs;

  console.log("🤖 Bot listo y conectado a WhatsApp!\n");

  necesitaAuth = false;
  estuvoReady = true;
  autenticadoTs = 0;
  alertaEnviada = false;
  pairingSolicitado = false;
  ultimoPairingCode = null;

  // Reset diferido 5 min: en el loop de sesión muerta 'ready' dispara brevemente
  // antes de romperse — resetear al instante nunca dejaría escalar al borrado.
  setTimeout(() => { if (!cerrando) resetContadorInestable(); }, 5 * 60 * 1000).unref();

  // A partir de acá, cualquier QR futuro es re-vinculación (dispara el mail).
  try {
    fs.writeFileSync(LINKED_MARKER, new Date().toISOString());
  } catch (e) {
    console.warn("⚠️ No pude escribir el marcador de vinculación:", e.message);
  }

  // Persistimos el número de esta sesión para futuras re-vinculaciones por código.
  try {
    const num = String(client.info?.wid?.user || "").replace(/\D/g, "");
    if (num) fs.writeFileSync(BOT_PHONE_MARKER, num);
  } catch (e) {
    console.warn("⚠️ No pude guardar el número del bot:", e.message);
  }

  // Backup para poder restaurar la sesión si el perfil se corrompe/pierde en un reinicio.
  programarBackupSesion();

  armarWatchdog();

  // Con la sesión viva ya sabemos con qué ids nos arrobaría la gente.
  await registrarIdsDelBot();

  // Pre-cargamos el pool para que /mbot phrase responda al instante; idempotente.
  iniciarPool();

  await syncGroups();

  // Los grupos que quedaron con el nombre de relleno ("Equipo 0591") se
  // intentan leer de nuevo en cada arranque, no solo al listar con /admin.
  await require("./bot/panel").recuperarNombres(client, db.getActiveGroups()).catch(() => 0);
  const groups = db.getActiveGroups();
  console.log(`📋 Grupos activos: ${groups.length}`);
  groups.forEach((g) => console.log(`   • ${chatParaLog(g.group_id, g.group_name)}`));

  // Evita apilar otro cron si 'ready' redispara tras reconexión.
  if (cronRegistrado) {
    console.log("⏭️  Cron ya registrado, omito re-registro.");
    return;
  }
  cronRegistrado = true;

  console.log(`\n📅 Scheduler iniciado\n`);

  cron.schedule("* * * * *", async () => {
  // un grupo con datos corruptos no debe tirar unhandledRejection ni romper el tick.
  try {
    const now = new Date().toLocaleTimeString("es-AR", {
      timeZone: "America/Argentina/Buenos_Aires",
      hour: "2-digit", minute: "2-digit", hour12: false,
    });

    const activeGroups = db.getActiveGroups();
    for (const group of activeGroups) {
      // Frases apagadas: ni frase diaria ni saludos de cumple.
      if (!db.isPhrasesEnabled(group.group_id)) continue;

      // settings puede ser undefined si el grupo no tiene fila en group_settings.
      const settings = db.getGroupSettings(group.group_id);
      const baseTime = settings?.send_time || "08:00";
      const freq = settings?.frequency || 1;

      const [h, m] = baseTime.split(':').map(Number);
      const baseTotal = h * 60 + m;
      const interval = Math.floor(1440 / freq);

      const [nowH, nowM] = now.split(':').map(Number);
      const nowTotal = nowH * 60 + nowM;

      // Los cumpleaños salen una sola vez por día, en el horario base del grupo
      // (no en cada pasada de la frecuencia). Va antes de la frase del día para
      // que el saludo encabece.
      if (nowTotal === baseTotal) {
        await enviarCumpleanios(client, group);
      }

      for (let i = 0; i < freq; i++) {
        const slot = (baseTotal + (i * interval)) % 1440;
        if (nowTotal === slot) {
          await sendDailyPhrases(client, group.group_id);
          break;
        }
      }
    }

    // Recordatorios de /mbot live. Try propio: un envío roto no corta el tick.
    try {
      await live.enviarRecordatorios(client);
    } catch (err) {
      console.error("⚠️ Error enviando recordatorios:", err.message);
    }

    // Keys de IA sin uso: una vez por día, de madrugada, avisa a los 53 días y
    // borra a los 60. Try propio para que un DM fallido no corte el tick.
    if (now === "04:00") {
      try {
        await live.limpiarKeysInactivas(client);
      } catch (err) {
        console.error("⚠️ Error limpiando keys inactivas:", err.message);
      }
      // Historial de charlas del modo live: más de un día no se usa como
      // contexto y solo ocupa disco (y guarda conversaciones de más).
      try {
        db.purgarCharla(Date.now() - 24 * 60 * 60 * 1000);
      } catch (err) {
        console.error("⚠️ Error purgando el historial de charlas:", err.message);
      }
      // Chats dados de baja hace más de 90 días: se borran enteros. Al log va
      // solo la cantidad, nada que identifique a los chats.
      try {
        const n = db.purgarBajasViejas(Date.now());
        if (n) console.log(`🧹 Chats dados de baja hace más de ${db.RETENCION_BAJAS_DIAS} días borrados: ${n}`);
      } catch (err) {
        console.error("⚠️ Error purgando chats dados de baja:", err.message);
      }
    }
  } catch (err) {
    console.error("⚠️ Error en tick del scheduler (se omite, no se cae el bot):", err.message);
  }
}, { timezone: "America/Argentina/Buenos_Aires" });
});

// Tras reconexiones, whatsapp-web.js reinyecta la página y duplica hooks: el
// mismo mensaje se entrega varias veces. Procesamos cada id una sola vez.
const mensajesVistos = new Map(); // id -> timestamp
function yaProcesado(id) {
  if (!id) return false;
  if (mensajesVistos.has(id)) return true;
  mensajesVistos.set(id, Date.now());
  return false;
}
setInterval(() => {
  const limite = Date.now() - 2 * 60 * 1000;
  for (const [id, ts] of mensajesVistos) {
    if (ts < limite) mensajesVistos.delete(id);
  }
}, 2 * 60 * 1000).unref();

// Marca de arranque (con margen por desfasaje de reloj): ignora comandos viejos
// que whatsapp-web.js re-dispara al sincronizar el historial.
const ARRANQUE_TS = Math.floor(Date.now() / 1000) - 60;

// Mismo síntoma que cubre el watchdog (página colgada), detectado del lado del
// envío: si CADA reply vence por timeout, no hace falta esperar el sondeo de 60s.
let timeoutsReplySeguidos = 0;
const MAX_TIMEOUTS_REPLY = 3;

// --- ARROBAR AL BOT ---------------------------------------------------------
// Además de /mbot, el bot atiende cuando lo arroban: "@MotiBot phrase" equivale
// a "/mbot phrase". WhatsApp escribe la mención en el body como "@<número>"
// (o "@<lid>" en cuentas nuevas), así que necesitamos saber con qué ids se
// identifica esta sesión; se completan en 'ready'.
const idsDelBot = new Set();

function sumarId(raw) {
  const user = raw?.user || (typeof raw === "string" ? String(raw).split("@")[0] : null);
  if (user) idsDelBot.add(String(user));
}

async function registrarIdsDelBot() {
  for (const raw of [client.info?.wid, client.info?.me, client.info?.lid]) sumarId(raw);

  const env = getBotPhone();
  if (env) idsDelBot.add(env);

  // En cuentas nuevas WhatsApp arroba por @lid, que no siempre viaja en
  // client.info. Se lo preguntamos a la página; si esta versión no expone el
  // helper, seguimos con el número (la mayoría de los grupos arroban así).
  try {
    const lid = await client.pupPage.evaluate(() => {
      // whatsapp-web.js 1.34.x no expone window.Store: se pide el módulo.
      const u = window.require?.("WAWebUserPrefsMeUser") || window.Store?.User;
      const wid = u?.getMaybeMeLidUser?.() || u?.getMeLidUser?.();
      return wid?.user || wid?._serialized || null;
    });
    if (lid) sumarId(lid);
  } catch (e) {
    console.warn("⚠️ No pude leer mi @lid desde la página:", e.message);
  }

  console.log(`🏷️  Me reconozco arrobado como: ${[...idsDelBot].join(", ") || "(ninguno todavía)"}`);
}

// Comandos que viven en la raíz (no cuelgan de /mbot): "@MotiBot idea X" tiene
// que volverse "/idea X" y no "/mbot idea X".
const COMANDOS_RAIZ = ["new", "add", "birthday", "idea", "ideas", "admin", ...PALABRAS_RAIZ];

// ¿Ese "@<token>" nos nombra a nosotros?
function esIdDelBot(token) {
  const soloDigitos = String(token || "").replace(/\D/g, "");
  return /^motibot$/i.test(token) || Boolean(soloDigitos && idsDelBot.has(soloDigitos));
}

// Devuelve el comando equivalente, o null si el mensaje no nos arroba. Exigimos
// que la mención ABRA el mensaje: así un "gracias @MotiBot" en medio de una
// charla no dispara nada, y la intención de darle una orden es inequívoca.
function comandoDeArroba(message) {
  const body = (message.body || "").trim();
  const m = body.match(/^@(\S+)\s*([\s\S]*)$/);
  if (!m) return null;

  if (!esIdDelBot(m[1])) return null;

  const resto = (m[2] || "").trim();
  if (!resto) return "/mbot help";
  if (resto.startsWith("/")) return resto; // "@MotiBot /mbot phrase"

  const primera = resto.split(/\s+/)[0].toLowerCase();
  return COMANDOS_RAIZ.includes(primera) ? `/${resto}` : `/mbot ${resto}`;
}

// Pregunta para el LLM del modo live. Espera la respuesta sin el timeout de
// REPLY_TIMEOUT (un LLM tarda más que un comando y no es señal de página
// colgada); solo el envío final lleva timeout.
async function responderLive(message, pedido) {
  const msgId = message.id?._serialized || message.id?.id;
  if (yaProcesado(msgId)) return;

  try {
    const texto = await live.responder(message, client, pedido);
    if (!texto) return;
    await conTimeout(message.reply(texto, undefined, { linkPreview: false }), REPLY_TIMEOUT, "respuesta live");
  } catch (error) {
    console.error("❌ Error respondiendo en modo live:", error.message);
  }
}

// /mbot image: igual que el modo live, se atiende sin el timeout de los
// comandos (traducir y dibujar tarda más, y no es señal de página colgada).
// Solo el envío final lleva timeout.
async function atenderImagen(message) {
  const msgId = message.id?._serialized || message.id?.id;
  if (yaProcesado(msgId)) return;

  try {
    const r = await live.comandoImagen(message, client);
    if (!r) return;
    if (r.imagen) {
      const media = new MessageMedia("image/jpeg", r.imagen.data, "motibot.jpg");
      const enviado = await conTimeout(message.reply(media, undefined, { caption: r.imagen.caption }), 60000, "imagen");
      // Para /mbot image delete. Con imágenes WhatsApp Web casi nunca devuelve
      // el mensaje enviado: el registro de verdad se hace cuando vuelve por
      // message_create (ver processMessage).
      if (enviado?.id?.id) live.registrarImagenEnviada(enviado, message.fromMe ? message.to : message.from);
    } else if (r.texto) {
      await conTimeout(message.reply(r.texto), REPLY_TIMEOUT, "respuesta de imagen");
    }
  } catch (error) {
    console.error("❌ Error atendiendo /mbot image:", error.message);
  }
}

// /mbot sticker: como /mbot image, sin el timeout de los comandos (bajar el
// archivo y convertirlo tarda). Solo en grupos adoptados.
// Sube un ogg/opus a los servidores de WhatsApp con el mismo camino que usa
// whatsapp-web.js para cualquier media, y devuelve lo que va en stickerAudio.
function subirAudio(base64) {
  return client.pupPage.evaluate(async (data) => {
    const m = await window.WWebJS.processMediaData(
      { mimetype: "audio/ogg; codecs=opus", data, filename: "motibot.ogg" }, {});
    return {
      directPath: m.directPath,
      deprecatedMms3Url: m.deprecatedMms3Url,
      mediaKey: m.mediaKey,
      mediaKeyTimestamp: m.mediaKeyTimestamp,
      filehash: m.filehash,
      encFilehash: m.encFilehash,
      size: m.size,
      mimetype: m.mimetype,
      // Como número: los stickers con sonido de Android lo traen así, y la
      // subida lo devuelve como texto.
      duration: Math.round(Number(m.duration)) || 0,
    };
  }, base64);
}

async function atenderSticker(message) {
  const msgId = message.id?._serialized || message.id?.id;
  if (yaProcesado(msgId)) return;

  try {
    const chat = message.fromMe ? message.to : message.from;
    const grupo = db.getGroup(chat);
    console.log(`\n🖼️ [${horaParaLog()}] Sticker pedido en ${chatParaLog(chat, grupo?.group_name)}`);
    if (!grupo || !grupo.active) {
      console.log("   ↳ grupo no adoptado");
      return conTimeout(message.reply("❌ ¡Todavía no me adoptaron en este equipo!\nAlguien con permisos tiene que usar `/mbot add`."), REPLY_TIMEOUT, "respuesta de sticker");
    }
    const inicio = Date.now();
    const r = await sticker.comandoSticker(message, {
      avisar: (texto) => conTimeout(message.reply(texto), REPLY_TIMEOUT, "aviso de la cola").catch(() => {}),
      // Corre en el turno de la cola (ver sticker.js). Un fallo al mandar se
      // loguea y no se reintenta: un timeout puede haberlo mandado igual.
      enviar: async (r) => {
        // Sticker con sonido: el audio no va adentro del WebP sino como un
        // adjunto aparte del mismo mensaje (campo stickerAudio, igual que los
        // que arma WhatsApp en Android). Se sube primero y se manda el sticker
        // con ese campo. Si falla, sale el sticker mudo.
        let extra;
        if (r.stickerAudio) extra = { stickerAudio: r.stickerAudio };
        else if (r.audio) {
          try {
            extra = { stickerAudio: await conTimeout(subirAudio(r.audio), 60000, "subida del audio") };
          } catch (e) {
            console.error("❌ No pude subir el audio del sticker:", e.message);
          }
        }
        await conTimeout(message.reply(new MessageMedia("image/webp", r.webp, "motibot.webp"), undefined, {
          sendMediaAsSticker: true, stickerName: sticker.NOMBRE, stickerAuthor: sticker.NOMBRE, extra,
        }), 60000, "sticker").catch((e) => console.error("❌ No pude mandar el sticker:", e.message));
      },
    });
    console.log(`   ↳ ${r.webp ? `sticker ${r.animado ? "animado" : "estático"}${r.audio ? " + audio" : ""}${r.stickerAudio ? " + audio original" : ""}` : "sin sticker"}${r.texto ? ` / ${r.texto.split("\n")[0]}` : ""} (${Math.round((Date.now() - inicio) / 1000)} s)`);
    if (r.texto) await conTimeout(message.reply(r.texto), REPLY_TIMEOUT, "respuesta de sticker");
  } catch (error) {
    console.error("❌ Error atendiendo /mbot sticker:", error.message);
  }
}

async function processMessage(message) {
  if (message.timestamp && message.timestamp < ARRANQUE_TS) return;

  // Estados, canales y listas de difusión no son charlas: ni comandos, ni
  // preguntas, ni archivos para el contexto. Un mensaje propio se mira por su
  // destino (lo que uno manda a una lista llega con from = uno mismo).
  const chat = String((message.fromMe ? message.to : message.from) || "");
  if (message.isStatus || /@(broadcast|newsletter)$/.test(chat)) return;

  // Fotos y documentos se anotan (solo la referencia, nada se baja) para
  // sumarlos a la próxima pregunta al LLM de esa persona en ese chat.
  archivos.registrar(message, message.from);

  // Una imagen que mandó el bot vuelve por acá con su id completo: se
  // registra para poder borrarla con /mbot image delete.
  if (message.fromMe && message.type === "image" && live.esRespuestaLLM(live.textoDeMensaje(message))) {
    live.registrarImagenEnviada(message, message.to);
    return;
  }

  // Lo que mandamos con un LLM jamás se procesa: ni como comando ni como
  // pregunta. (Igual no podría: nunca empieza con "/" ni "@", ver
  // src/llm/protocol.js.)
  if (message.fromMe && live.esRespuestaLLM(message.body)) return;

  // Modo live: "@MotiBot <pregunta>" o un reply a una respuesta del LLM. Va
  // antes que comandoDeArroba, que convertiría la pregunta en "/mbot ...".
  const pedidoLive = live.preguntaDelMensaje(message, esIdDelBot);
  if (pedidoLive) return responderLive(message, pedidoLive);

  // Si nos arrobaron, reescribimos el body al comando equivalente y de ahí en
  // más el mensaje viaja como cualquier otro: todo lo de abajo (y commands.js)
  // lo ve como si hubieran tipeado /mbot.
  const porArroba = comandoDeArroba(message);
  if (porArroba) message.body = porArroba;

  // Los comandos oficiales son en inglés (/mbot phrases): por dentro se
  // traducen a los nombres históricos, que también siguen andando.
  if (message.body) message.body = traducirComando(message.body);

  if (live.esPedidoDeImagen(message)) return atenderImagen(message);
  if (sticker.esPedidoDeSticker(message) && String(message.fromMe ? message.to : message.from).endsWith("@g.us")) {
    return atenderSticker(message);
  }

  const body = message.body?.trim() || "";

  // 450 = comando(10) + frase(300) + autor(50) + margen de comillas/guiones.
  if (!body.startsWith("/") || body.length > 450) return;

  const from = message.from;

  try {
    const lowerBody = body.toLowerCase();

    const empiezaCon = (cmd) => lowerBody === cmd || lowerBody.startsWith(cmd + " ");
    const esComando =
      lowerBody.startsWith("/mbot") ||
      lowerBody.startsWith("/new ") ||
      empiezaCon("/add") ||
      empiezaCon("/birthday") ||
      empiezaCon("/idea") ||
      empiezaCon("/ideas") ||
      empiezaCon("/admin");
    if (!esComando) return;

    // Un grupo siempre trae message.author; el privado no. En privado MotiBot
    // solo atiende /mbot phrase (y /mbot stop, que handleCommand filtra por
    // permisos): el resto se descarta acá, sin loguear ni responder. La
    // excepción es el super admin, cuyo privado funciona como un chat más.
    // esSuperAdmin puede pegarle al contacto para resolver un @lid, por eso va
    // último: solo corre para comandos reales fuera de la lista corta.
    const esGrupo = from.endsWith("@g.us") || !!message.author;
    // handleCommand vuelve a filtrar con la lista fina; acá solo evitamos
    // resolver el contacto (que puede pegarle a la página) para los mensajes
    // que seguro no son para nosotros.
    const PRIVADOS_OK = ["/mbot phrase", "/mbot stop", "/mbot help", "/mbot frases", "/mbot llm", "/mbot modelos", "/mbot borrar"];
    const okEnPrivado = PRIVADOS_OK.some((c) => lowerBody === c || lowerBody.startsWith(c + " "));
    if (!esGrupo && !okEnPrivado && !(await esSuperAdmin(message))) return;

    const msgId = message.id?._serialized || message.id?.id;
    if (yaProcesado(msgId)) return;

    // Sin keys: "/mbot llm api add claude sk-ant-..." pasa por acá.
    const sinKeys = taparKeys(body);
    const logBody = sinKeys.length > 100 ? sinKeys.slice(0, 100) + "... (recortado)" : sinKeys;

    console.log(`\n🚀 [${horaParaLog()}] Comando detectado de ${ocultarId(from)}: "${comandoParaLog(logBody)}"`);

    await conTimeout(handleCommand(message, client), REPLY_TIMEOUT, `comando "${comandoParaLog(logBody)}"`);
    timeoutsReplySeguidos = 0; // respondió ok → la página está sana
  } catch (error) {
    console.error("❌ Error en processMessage:", error.message);

    // timeout/target-closed repetido (sin estar re-vinculando) = página colgada.
    const esTimeout = /excedió|timed out|Target closed/i.test(error.message || "");
    if (esTimeout && !necesitaAuth && !cerrando) {
      timeoutsReplySeguidos++;
      if (timeoutsReplySeguidos >= MAX_TIMEOUTS_REPLY) {
        console.error(`🔁 ${timeoutsReplySeguidos} replies seguidos vencidos por timeout: página colgada. Reinicio limpio.`);
        cerrarLimpio(1, "replies en timeout");
      }
    }
  }
}

client.on("message_create", processMessage);

// Admin dado de alta o de baja en un grupo: el caché de isAdmin (2 min) no
// puede dejar actuar a quien ya no es admin.
client.on("group_admin_changed", () => require("./bot/commands").clearAdminCache());

// Votación de ideas: solo nos interesan las reacciones sobre un listado de
// /ideas; el resto ni toca la base (handleReaction corta si no hay poll).
// Llega una por CADA reacción de la cuenta, en cualquier chat. handleReaction
// descarta las ajenas con una consulta a SQLite, sin tocar la página.
client.on("message_reaction", async (reaction) => {
  try {
    await handleReaction(reaction, client);
  } catch (error) {
    console.error("❌ Error en message_reaction:", error.message);
  }
});

// Destruimos el cliente (cierra Chromium, libera el lock) ANTES de salir — si
// no, queda huérfano con SingletonLock y el próximo arranque falla.
let cerrando = false;
async function cerrarLimpio(code, motivo) {
  if (cerrando) return; // evita cierres múltiples en ráfaga
  cerrando = true;
  console.error(`🛑 Cerrando proceso (${motivo}). Liberando Chromium...`);

  // 25s: cubre el destroy() (8s de margen propio) más un envío de mail lento.
  const forzar = setTimeout(() => {
    console.error("⏱️ El cierre tardó demasiado, forzando salida.");
    process.exit(code);
  }, 25000);

  // Si quedó un mail a medio mandar, lo dejamos terminar: es el único aviso que
  // va a recibir la persona de que hay que re-vincular.
  if (alertaEnVuelo) {
    console.log("📧 Espero a que termine de salir el mail de alerta...");
    try { await alertaEnVuelo; } catch (e) { /* ya se logueó */ }
  }

  try {
    await client.destroy();
  } catch (e) {
    console.error("⚠️ Error al destruir el cliente:", e.message);
  } finally {
    clearTimeout(forzar);
    limpiarLocksHuerfanos();
    process.exit(code);
  }
}

// Al límite marca la sesión para borrar en el próximo boot (reiniciar sin
// limpiar solo repite el loop); si no, reinicio normal y que PM2 levante.
function escalarReinicioInestable(motivo) {
  const n = leerContadorInestable() + 1;
  try { fs.writeFileSync(UNSTABLE_COUNTER, String(n)); } catch (e) { /* nada */ }

  if (n >= LIMITE_INESTABLE) {
    console.error(`🧹 ${n} reinicios inestables seguidos: sesión muerta. La borro en el próximo arranque → QR nuevo.`);
    try { fs.writeFileSync(CLEAN_FLAG, new Date().toISOString()); } catch (e) { /* nada */ }
    cerrarLimpio(1, `${motivo} (x${n}: limpiar sesión)`);
  } else {
    console.error(`🔁 Reinicio inestable ${n}/${LIMITE_INESTABLE} (${motivo}). PM2 levanta.`);
    cerrarLimpio(1, motivo);
  }
}

client.on("disconnected", (reason) => {
  const ts = new Date().toISOString();
  console.error(`❌ [${ts}] Bot desconectado. Razón: ${reason}`);

  // Antes esperábamos que la lib se recuperara sola mostrando QR de nuevo, pero
  // esa "auto-recuperación" entra en loop de re-inject porque restauramos la
  // misma sesión muerta. Ahora escalamos: el contador termina borrándola.
  if (String(reason).toUpperCase().includes("LOGOUT")) {
    console.error("🚨 Sesión invalidada (LOGOUT). Reinicio limpio; si insiste, borro la sesión muerta para re-vincular.");
    necesitaAuth = true;
    estuvoReady = false;
    pairingSolicitado = false;
    ultimoPairingCode = null;
    // Esperamos el mail ANTES de reiniciar: si salimos ya, el envío muere a
    // mitad de camino y el episodio queda sin aviso.
    dispararAlertaRevinculacion().finally(() => {
      escalarReinicioInestable("disconnected: LOGOUT");
    });
    return;
  }

  // otros motivos: la lib no se recupera sola → salimos y PM2 reinicia con backoff.
  cerrarLimpio(1, `disconnected: ${reason}`);
});

// El bot puede detectar mensajes con la página en estado != CONNECTED (TIMEOUT,
// OPENING) sin que se dispare 'disconnected' — los replies quedan pending eterno.
// Sondeamos getState(); si no vuelve CONNECTED en 2 chequeos, escalamos reinicio.
const WATCHDOG_INTERVAL = 60 * 1000; // sondeo cada 60s
const WATCHDOG_TOLERANCIA = 2;       // fallos seguidos (~2min) antes de reiniciar
let fallosWatchdog = 0;
let watchdogArmado = false;

function getStateConTimeout(ms = 15000) {
  return conTimeout(client.getState(), ms, "getState");
}

// El watchdog de abajo solo se arma DENTRO de 'ready', así que no cubre el
// caso de quedarse trabado antes de llegar ahí: el bot autentica, no termina de
// cargar, y se queda muerto para siempre sin que nada lo detecte ni avise.
// Pasó en producción. Este vigilante corre desde el arranque y mira justamente
// esa ventana.
//
// La cuenta arranca en 'authenticated', no en el arranque del proceso: mientras
// se espera que alguien escanee el QR no hay nada que reiniciar, y cortar ahí
// obligaría a empezar el escaneo de nuevo.
//
// Segundo caso: tras reiniciar con sesión restaurada, initialize() se cuelga
// esperando AppState y no emite NI 'qr' NI 'authenticated' (log congelado en
// "Gateway encerrado"). Ahí cuenta desde el arranque, salvo que ya esté
// esperando QR (necesitaAuth).
const LIMITE_SIN_READY = 5 * 60 * 1000;
const inicioTs = Date.now();

setInterval(() => {
  if (cerrando || estuvoReady) return;
  const desde = autenticadoTs || (necesitaAuth ? 0 : inicioTs);
  if (!desde || Date.now() - desde < LIMITE_SIN_READY) return;

  const minutos = Math.round((Date.now() - desde) / 60000);
  console.error(
    `🐕 Hace ${minutos} min sin llegar a 'ready' (${autenticadoTs ? "autenticado" : "sin QR ni auth"}): la página quedó trabada cargando.`
  );
  // Escala como cualquier otra inestabilidad: reinicia, y si insiste borra la
  // sesión para forzar un QR nuevo.
  escalarReinicioInestable("autenticado sin llegar a 'ready'");
}, 30 * 1000).unref();

function armarWatchdog() {
  if (watchdogArmado) return; // idempotente: 'ready' puede redisparar
  watchdogArmado = true;
  setInterval(async () => {
    // esperando re-vinculación (UNPAIRED) o cerrando: no cuenta como fallo.
    if (necesitaAuth || cerrando) { fallosWatchdog = 0; return; }

    let estado;
    try {
      estado = await getStateConTimeout();
    } catch (e) {
      estado = `ERROR(${e.message})`; // timeout o evaluate roto → cuenta como fallo
    }

    if (estado === "CONNECTED") {
      fallosWatchdog = 0;
      return;
    }

    fallosWatchdog++;
    console.warn(`🐕 Watchdog: estado="${estado}" (${fallosWatchdog}/${WATCHDOG_TOLERANCIA}).`);

    if (fallosWatchdog >= WATCHDOG_TOLERANCIA) {
      console.error(`🐕 Watchdog: página colgada (estado="${estado}").`);
      escalarReinicioInestable(`watchdog: estado ${estado}`);
    }
  }, WATCHDOG_INTERVAL).unref();
}

process.on("SIGINT", () => cerrarLimpio(0, "SIGINT"));
process.on("SIGTERM", () => cerrarLimpio(0, "SIGTERM"));

// Ocurre al inicializar cuando WhatsApp navega y destruye el contexto de
// Puppeteer; inofensivo si ya está 'ready'. Si pasa durante initialize(), lo
// maneja el catch de startBot().
process.on('unhandledRejection', (reason, promise) => {
    const msg = reason?.message || "";

    if (msg.includes('Execution context was destroyed')) {
        console.warn('⚠️ Contexto de Puppeteer destruido (ignorado si el bot ya está listo).');
        return;
    }

    // Carrera conocida con whatsapp-web.js al cerrar. Su handler de
    // 'framenavigated' emite LOGOUT y DESPUÉS, en la misma función, llama a
    // inject() sobre la página (Client.js:383). Nosotros tomamos ese LOGOUT
    // como "apagá todo" y destruimos el browser, así que su inject() se queda
    // sin frame y tira "detached Frame". Es consecuencia de nuestro propio
    // cierre, no una falla: loguearlo como error no manejado hace pensar que el
    // bot crasheó cuando en realidad estaba saliendo de forma ordenada.
    const esRuidoDeCierre = /detached Frame|Target closed|Session closed|Protocol error/i.test(msg);
    if (esRuidoDeCierre && (cerrando || necesitaAuth)) {
        console.warn(`⚠️ Puppeteer cortado durante el cierre (esperable): ${msg.split("\n")[0]}`);
        return;
    }

    console.error('🚨 Error no manejado detectado:', reason);
});


const express = require("express");
const app = express();
// Todo entra por cloudflared en localhost: confiar solo en ese salto para que
// req.ip sea la IP real del cliente (la que agrega Cloudflare) y no 127.0.0.1.
app.set("trust proxy", "loopback");
app.disable("x-powered-by");
app.use(express.json());

// Puerto propio de MotiBot.
// Si cambia, ajustar también el túnel de Cloudflare en deploy.yml.
const PORT = process.env.PORT || 3001;

// Paneles web de frases e ideas, con su llave (ver panel-web.js).
const { montarPanel, limiteLlave, llaveValida, safeHTML } = require("./bot/panel-web");
montarPanel(app);

// Muestra el código de pairing EN VIVO. El mail manda acá. Token-protegida.
app.get("/pair", limiteLlave, (req, res) => {
  if (!llaveValida(req.query.key, PAIR_TOKEN)) {
    return res.status(401).send("<h1 style='font-family:sans-serif;text-align:center'>🔒 Acceso denegado</h1>");
  }

  if (!necesitaAuth) {
    return res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <meta http-equiv="refresh" content="15"></head>
      <body style="font-family:sans-serif;background:#0b141a;color:#fff;text-align:center;padding-top:60px">
      <h1>✅ Bot conectado</h1><p>No hace falta vincular nada. Esta página se refresca sola.</p>
      </body></html>`);
  }

  // Opt-in: solo pedimos código al abrir esta página (con el token), no en el
  // flujo automático de QR, para no desestabilizar el bot solo.
  if (getBotPhone() && !pairingSolicitado) {
    pairingSolicitado = true;
    pedirPairingCode();
  }

  const codigo = ultimoPairingCode
    ? `<div style="font-size:46px;letter-spacing:8px;font-weight:bold;background:#1f2c34;padding:20px;border-radius:12px;margin:20px 0">${safeHTML(ultimoPairingCode)}</div>`
    : `<p style="color:#ffb300">⏳ Generando código... (refrescá en unos segundos)</p>`;

  const aviso = getBotPhone() ? "" : `<p style="color:#ff6b6b">⚠️ Sin número del bot (ni BOT_PHONE en .env ni sesión previa): no puedo generar código. Vinculá por QR una vez.</p>`;

  res.send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="refresh" content="20"><title>Vincular MotiBot</title></head>
    <body style="font-family:sans-serif;background:#0b141a;color:#fff;text-align:center;padding:30px;max-width:480px;margin:auto">
      <h1>🔗 Re-vincular MotiBot</h1>
      ${aviso}
      <p>En tu teléfono, abrí WhatsApp y andá a:</p>
      <p style="background:#1f2c34;padding:12px;border-radius:8px">⚙️ <b>Dispositivos vinculados</b> → <b>Vincular un dispositivo</b> → <b>Vincular con número de teléfono</b></p>
      <p>Después tipeá este código:</p>
      ${codigo}
      <p style="color:#8696a0;font-size:0.85em">El código se renueva solo cada ~3 min. Si no entra, esperá el refresco y usá el nuevo.</p>
    </body></html>`);
});

// Monitor externo (UptimeRobot/healthchecks) hace ping acá.
// "Sano" es haber llegado a 'ready', no simplemente no estar pidiendo un QR.
// Antes esto miraba solo necesitaAuth, y un bot autenticado pero trabado
// cargando —que no responde nada— devolvía connected:true y 200 OK: un monitor
// externo lo veía perfecto mientras estaba muerto. Justo el estado que un
// health check tiene que delatar.
app.get("/health", (req, res) => {
  const sano = estuvoReady && !necesitaAuth;

  res.status(sano ? 200 : 503).json({
    connected: sano,
    everConnected: estuvoReady,
    // Separa "esperando que alguien escanee" de "arrancando o trabado", que
    // piden cosas distintas: una necesita una persona, la otra no.
    waitingAuth: necesitaAuth,
    ts: new Date().toISOString(),
  });
});

app.listen(PORT, () => console.log(`🌐 Servidor Web activo en puerto ${PORT}`));

// Gateway de los LLMs de la comunidad: proceso aparte y encerrado (ver llm.js).
// No depende de WhatsApp: los agentes se pueden conectar mientras el bot carga.
llm.iniciarGateway();

console.log("🚀 Iniciando MotiBot...");

async function startBot(intentos = 3, demora = 8000) {
  // Si un ciclo previo marcó la sesión como muerta, la borramos ANTES de
  // restaurar — si no, restauraríamos el cadáver y volveríamos al loop.
  if (fs.existsSync(CLEAN_FLAG)) {
    console.warn("🧹 Marca de limpieza presente: borro sesión muerta + backup para arranque limpio.");
    borrarSesionYBackup();
    try { fs.rmSync(CLEAN_FLAG, { force: true }); } catch (e) { /* nada */ }
    resetContadorInestable();
  }

  // Si el perfil vivo perdió la sesión pero hay backup, restauramos antes de
  // inicializar y evitamos el QR.
  restaurarSesionSiHaceFalta();

  for (let i = 1; i <= intentos; i++) {
    limpiarLocksHuerfanos();

    try {
      await client.initialize();
      return;
    } catch (err) {
      const msg = err.message || "";
      const recuperable =
        msg.includes("Execution context was destroyed") ||
        msg.includes("browser is already running") ||
        msg.includes("WS endpoint URL");

      if (recuperable && i < intentos) {
        console.warn(`⚠️ Error recuperable en intento ${i}/${intentos} (${msg.slice(0, 60)}). Reintentando en ${demora / 1000}s...`);
        await new Promise(r => setTimeout(r, demora));
      } else {
        // sin más intentos → dejamos que PM2 reinicie con backoff.
        console.error(`❌ Error fatal en initialize() (intento ${i}/${intentos}):`, msg);
        process.exit(1);
      }
    }
  }
}

startBot();

module.exports = { client };
