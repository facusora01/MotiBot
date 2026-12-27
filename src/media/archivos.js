// Archivos para Claude en el modo live: fotos, PDF y texto que le mandan al
// bot, en grupo o por privado, para que los lea y los use de contexto en las
// preguntas siguientes (como cuando le adjuntás archivos a Claude).
//
// Nada se guarda en la base ni en disco: todo vive en memoria y se pierde si
// el bot reinicia. Solo se bajan los archivos de mensajes que le hablan al
// bot; del resto del chat no se baja nada.

const { pareceKey } = require("../llm/llm-api");

const IMAGENES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const TEXTOS = ["text/plain", "text/csv", "text/markdown", "application/json"];
const TIPOS = ["image", "document"];

// Los tamaños van en BASE64, que es lo que viaja y lo que mide Anthropic: una
// imagen de 4 MB pesa 5,3 MB en base64 y la rechaza.
const LIMITE = {
  imagen: 5 * 1024 * 1024,     // lo que acepta Anthropic por imagen
  pdf: 20 * 1024 * 1024,
  textoBase64: 2 * 1024 * 1024, // se chequea antes de decodificar
  texto: 100000,               // caracteres que se mandan de un texto
  porCharla: 5,                // archivos en contexto por chat
  bytesPorCharla: 20 * 1024 * 1024, // el pedido entero a Anthropic tiene tope de 32 MB
  bytesTotales: 100 * 1024 * 1024,  // entre todos los chats, para no llenar la RAM
  // Desde el último uso. La caché de Anthropic dura 5 min: con más ventana casi
  // siempre se pagaba volver a escribirla.
  ventanaContexto: 10 * 60 * 1000,
  ventanaSueltos: 3 * 60 * 1000,
};

const limpiarMime = (m) => String(m || "").split(";")[0].trim().toLowerCase();

// El tope de cada tipo, o 0 si el tipo no se lee.
function topeDe(mime) {
  if (IMAGENES.includes(mime)) return LIMITE.imagen;
  if (mime === "application/pdf") return LIMITE.pdf;
  if (TEXTOS.includes(mime)) return LIMITE.textoBase64;
  return 0;
}

const MUY_PESADO = {
  imagen: "la imagen es muy pesada (hasta 5 MB)",
  pdf: "el PDF es muy pesado (hasta 20 MB)",
  texto: "el archivo de texto es muy pesado (hasta 2 MB)",
};
const pesado = (mime) => MUY_PESADO[IMAGENES.includes(mime) ? "imagen" : mime === "application/pdf" ? "pdf" : "texto"];
const NO_LEO = "ese tipo no lo leo todavía (sí fotos, PDF y .txt, .csv, .md, .json).";

const esArchivo = (m) => Boolean(m?.hasMedia && TIPOS.includes(m.type));

// ─── SUELTOS ─────────────────────────────────────────────────────────────────
// WhatsApp manda cada archivo como un mensaje aparte, y el texto ("@MotiBot
// mirá estos PDF") va solo en uno. Se anotan los mensajes con archivo de los
// últimos minutos, por chat y autor, para juntarlos con la pregunta. Solo la
// referencia al mensaje: nada se baja hasta que alguien le pregunta al bot.
const sueltos = new Map(); // "chat|autor" -> [{ message, ts }]

function registrar(message, chat) {
  if (message.fromMe || !esArchivo(message)) return;
  const clave = `${chat}|${message.author || message.from}`;
  const lista = (sueltos.get(clave) || []).filter((s) => Date.now() - s.ts < LIMITE.ventanaSueltos);
  lista.push({ message, ts: Date.now() });
  sueltos.set(clave, lista.slice(-LIMITE.porCharla));
}

// Los archivos que esa persona mandó hace poco, y los saca de la lista.
function tomarSueltos(chat, message) {
  const clave = `${chat}|${message.author || message.from}`;
  const lista = (sueltos.get(clave) || []).filter((s) => Date.now() - s.ts < LIMITE.ventanaSueltos);
  sueltos.delete(clave);
  return lista.map((s) => s.message);
}

setInterval(() => {
  for (const [clave, lista] of sueltos) {
    if (lista.every((s) => Date.now() - s.ts >= LIMITE.ventanaSueltos)) sueltos.delete(clave);
  }
  for (const [chat, c] of contexto) {
    if (Date.now() - c.ts >= LIMITE.ventanaContexto) contexto.delete(chat);
  }
}, 10 * 60 * 1000).unref();

// ─── LECTURA ─────────────────────────────────────────────────────────────────
const nombreDe = (filename, mime) =>
  String(filename || (mime.startsWith("image/") ? "imagen" : "archivo")).replace(/[\r\n\]]/g, " ").slice(0, 80);

// Cada intento de bajada tiene tope: el msg.downloadMedia interno de WA puede
// quedar esperando para siempre (upstream PR #201932), y mientras tanto el
// grupo queda "pensando" y contesta "estoy terminando otra respuesta".
const TIEMPO_BAJADA = 30 * 1000;
const conTope = (promesa, que) => Promise.race([promesa, new Promise((_, no) =>
  setTimeout(() => no(new Error(`${que}: más de ${TIEMPO_BAJADA / 1000}s`)), TIEMPO_BAJADA).unref())]);

// Primero baja y desencripta directo con los datos del mensaje, sin pasar por
// el msg.downloadMedia interno de WA (que es el que se cuelga). Es el respaldo
// de upstream PR #201914, con el mimetype que pide WA ahora. Si falla, prueba
// message.downloadMedia() de la librería.
// ponytail: sacar cuando salga una versión en npm que baje bien sola.
async function bajar(message) {
  try {
    const media = await conTope(directo(message), "directo");
    if (media?.data) return media;
  } catch (e) {
    console.warn("⚠️ [archivos] bajada directa falló, pruebo la librería:", String(e?.message || e).slice(0, 120));
  }
  return conTope(message.downloadMedia(), "librería");
}

function directo(message) {
  return message.client.pupPage.evaluate(async (msgId) => {
    const { Msg } = window.require("WAWebCollections");
    const msg = Msg.get(msgId) || (await Msg.getMessagesById([msgId]))?.messages?.[0];
    if (!msg?.directPath) return null;
    const buffer = await window.require("WAWebDownloadManager").downloadManager.downloadAndMaybeDecrypt({
      directPath: msg.directPath,
      encFilehash: msg.encFilehash,
      filehash: msg.filehash,
      mediaKey: msg.mediaKey,
      mediaKeyTimestamp: msg.mediaKeyTimestamp,
      type: msg.type,
      mimetype: msg.mimetype,
      signal: AbortSignal.timeout(25 * 1000),
      downloadQpl: { addAnnotations() { return this; }, addPoint() { return this; } },
    });
    const data = await window.WWebJS.arrayBufferToBase64Async(buffer);
    return { data, mimetype: msg.mimetype, filename: msg.filename };
  }, message.id._serialized);
}

// Un archivo listo para Claude, o { error } con lo que hay que contestar.
async function leer(message) {
  // Antes de bajar nada, lo que WhatsApp ya dice del archivo: un zip o un PDF
  // de 500 MB no se bajan para después tirarlos. `size` son bytes crudos, menos
  // que el base64: si ya se pasa del tope, el base64 también.
  const previo = message._data || {};
  if (previo.mimetype) {
    const mime = limpiarMime(previo.mimetype);
    const nombre = nombreDe(previo.filename, mime);
    const tope = topeDe(mime);
    if (!tope) return { error: `${nombre}: ${NO_LEO}` };
    if (previo.size > tope) return { error: `${nombre}: ${pesado(mime)}.` };
  }

  let media = null;
  try { media = await bajar(message); } catch (e) {
    console.warn("⚠️ [archivos] downloadMedia falló:", String(e?.message || e).slice(0, 120));
  }
  if (!media?.data) return { error: "No pude bajarlo de WhatsApp (si es reenviado, probá mandarlo de nuevo sin reenviar)." };
  const mime = limpiarMime(media.mimetype);
  const nombre = nombreDe(media.filename, mime);
  const tope = topeDe(mime);
  if (!tope) return { error: `${nombre}: ${NO_LEO}` };
  // Con el largo real del base64, que es lo que se manda.
  if (media.data.length > tope) return { error: `${nombre}: ${pesado(mime)}.` };
  const bytes = media.data.length;
  if (IMAGENES.includes(mime)) return { tipo: "image", mime, data: media.data, nombre, bytes };
  if (mime === "application/pdf") return { tipo: "pdf", mime, data: media.data, nombre, bytes };
  const texto = Buffer.from(media.data, "base64").toString("utf8").slice(0, LIMITE.texto);
  // Un .txt con una key pegada no sale para Anthropic ni queda en memoria.
  if (pareceKey(texto)) return { error: `${nombre}: tiene algo que parece una key de API; no lo mando.` };
  return { tipo: "texto", mime, texto, nombre, bytes: texto.length };
}

// ─── CONTEXTO DE LA CHARLA ───────────────────────────────────────────────────
// Los archivos ya leídos de cada chat, para las preguntas que siguen. Duran
// LIMITE.ventanaContexto desde el último uso y son de UN LLM, igual que la
// memoria de la charla. `bytes` es el largo del base64 (o del texto): los
// topes se miden sobre eso.
const contexto = new Map(); // chat -> { llmId, ts, archivos }

const pesoDe = (archivos) => archivos.reduce((t, a) => t + a.bytes, 0);

function delContexto(chat, llmId) {
  const c = contexto.get(chat);
  if (!c || c.llmId !== llmId || Date.now() - c.ts >= LIMITE.ventanaContexto) {
    contexto.delete(chat);
    return [];
  }
  c.ts = Date.now(); // usarlos los mantiene vivos
  return c.archivos;
}

// Suma los nuevos y descarta los más viejos si se pasa de los topes.
function sumarAlContexto(chat, llmId, nuevos) {
  let archivos = [...delContexto(chat, llmId), ...nuevos].slice(-LIMITE.porCharla);
  while (archivos.length > 1 && pesoDe(archivos) > LIMITE.bytesPorCharla) archivos = archivos.slice(1);
  contexto.set(chat, { llmId, ts: Date.now(), archivos });
  // Tope entre todos los chats: se van los que hace más que no se usan. El de
  // recién queda último porque su ts es el más nuevo.
  let total = 0;
  for (const c of contexto.values()) total += pesoDe(c.archivos);
  const porViejo = [...contexto].sort((a, b) => a[1].ts - b[1].ts);
  for (const [otro, c] of porViejo) {
    if (total <= LIMITE.bytesTotales) break;
    if (otro === chat) continue; // con el mismo ts puede no quedar último
    total -= pesoDe(c.archivos);
    contexto.delete(otro);
  }
  return archivos;
}

function olvidar(chat) {
  contexto.delete(chat);
}

module.exports = { esArchivo, registrar, tomarSueltos, leer, bajar, delContexto, sumarAlContexto, olvidar, LIMITE };
