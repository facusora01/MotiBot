// Lado del bot de los LLMs de la comunidad: lanza el gateway encerrado, decide
// qué agentes entran (contra la base) y le pasa preguntas y respuestas.
//
// El gateway es el único que toca la red de afuera. Este módulo solo lo lanza
// (un fork de un archivo fijo, con argumentos fijos: nada de lo que llega de
// un agente se usa para armar un comando) y habla con él por IPC.
//
// Las keys de Claude que comparten los usuarios también pasan por acá, con id
// negativo (-llm_keys.id): para live.js son un LLM más, pero se le preguntan a
// la API de Anthropic (llm-api.js) en vez de a una PC por el gateway.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { fork } = require("child_process");
const db = require("../services/database");
const P = require("./protocol");
const llmApi = require("./llm-api");

const GATEWAY_PATH = path.join(__dirname, "gateway.js");
const PROTOCOLO_PATH = path.join(__dirname, "protocol.js");
const AGENTE_PATH = path.join(__dirname, "..", "..", "agent", "motibot-agent.js");
const WS_DIR = path.dirname(require.resolve("ws/package.json"));

const LLM_PORT = Number(process.env.LLM_PORT) || 3002;
const TIMEOUT_JOB = 120 * 1000;

// URL pública del gateway (la de Tailscale Funnel). Puede llevar una ruta
// (https://maquina.tailnet.ts.net/motibot-llm) cuando el 443 lo comparte con
// otros servicios. Sin ella la función queda apagada: el bot anda igual, y
// /mbot live contesta que no hay LLMs.
function urlPublica() {
  const url = String(process.env.LLM_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  return /^https:\/\/[^\s/]+(\/[A-Za-z0-9._-]+)*$/.test(url) ? url : null;
}

// La ruta de la URL pública ("/motibot-llm" o ""), para que el gateway la
// reconozca si Funnel se la pasa sin recortar.
function prefijoRuta() {
  const url = urlPublica();
  return url ? new URL(url).pathname.replace(/\/+$/, "") : "";
}

function urlWebSocket() {
  const url = urlPublica();
  return url ? url.replace(/^https:/, "wss:") + "/agent" : null;
}

let gateway = null;
let reintentos = 0;
let apagado = false;

const conexiones = new Map(); // conn -> { llmId, model, version, jobActual }
const porLlm = new Map();     // llmId -> conn
const jobs = new Map();       // jobId -> { conn, resolve, reject, timer }

// El flag cambió de nombre: experimental en Node 20-22, estable después.
function flagDePermisos() {
  const flags = process.allowedNodeEnvironmentFlags;
  if (flags.has("--permission")) return "--permission";
  if (flags.has("--experimental-permission")) return "--experimental-permission";
  return null;
}

function olvidarConexion(conn) {
  const c = conexiones.get(conn);
  if (!c) return;
  conexiones.delete(conn);
  if (porLlm.get(c.llmId) === conn) porLlm.delete(c.llmId);

  for (const [jobId, j] of jobs) {
    if (j.conn === conn) {
      clearTimeout(j.timer);
      jobs.delete(jobId);
      j.reject(new Error("desconectado"));
    }
  }
}

function enviarAlGateway(msg) {
  if (!gateway || !gateway.connected) return false;
  try { gateway.send(msg); return true; } catch (e) { return false; }
}

// Los tokens rechazados se loguean como mucho una vez por minuto, con la
// cuenta: un ataque no llena los logs de PM2.
let rechazosSinLoguear = 0;
let ultimoLogRechazo = 0;

function manejarAuth({ conn, hash, model, v, caps }) {
  const agente = db.getLlmAgentPorHash(hash);
  if (!agente) {
    rechazosSinLoguear++;
    if (Date.now() - ultimoLogRechazo > 60 * 1000) {
      console.warn(`🔐 [llm] ${rechazosSinLoguear} intento(s) de conexión con token desconocido.`);
      rechazosSinLoguear = 0;
      ultimoLogRechazo = Date.now();
    }
    return enviarAlGateway({ kind: "authResult", conn, ok: false });
  }

  // Un token = una PC. Si el mismo LLM se vuelve a conectar, cae la sesión vieja.
  const anterior = porLlm.get(agente.id);
  if (anterior && anterior !== conn) {
    enviarAlGateway({ kind: "kick", conn: anterior });
    olvidarConexion(anterior);
  }

  conexiones.set(conn, { llmId: agente.id, model, version: v, caps, jobActual: null });
  porLlm.set(agente.id, conn);
  enviarAlGateway({ kind: "authResult", conn, ok: true });
  console.log(`🧠 [llm] Conectado el LLM #${agente.id} (${model}, agente v${v}${caps.includes("image") ? ", con imágenes" : ""}).`);
}

function manejarReply({ conn, job, text, error }) {
  const j = jobs.get(job);
  // Una respuesta a un job que no es de esa conexión no se acepta.
  if (!j || j.conn !== conn) return;

  clearTimeout(j.timer);
  jobs.delete(job);
  const c = conexiones.get(conn);
  if (c && c.jobActual === job) c.jobActual = null;

  if (error) return j.reject(new Error("el agente no pudo responder"));
  // Un texto como respuesta a un pedido de imagen no sirve.
  if (j.tipo !== "chat") return j.reject(new Error("respuesta inválida"));
  j.resolve(P.limpiarRespuesta(text));
}

// La imagen armada por el gateway. Todavía no se usa tal cual: imagen.js la
// re-codifica en un proceso encerrado antes de que llegue a WhatsApp.
function manejarImagen({ conn, job, data }) {
  const j = jobs.get(job);
  if (!j || j.conn !== conn || j.tipo !== "image") return;

  clearTimeout(j.timer);
  jobs.delete(job);
  const c = conexiones.get(conn);
  if (c && c.jobActual === job) c.jobActual = null;
  j.resolve(data);
}

function iniciarGateway() {
  if (apagado || gateway) return;

  if (!urlPublica()) {
    console.log("🧠 [llm] LLM_PUBLIC_URL vacío o inválido: los LLMs de la comunidad quedan apagados.");
    return;
  }

  const flag = flagDePermisos();
  if (!flag) {
    console.error("🛑 [llm] Este Node no tiene modelo de permisos (hace falta Node 20 o más nuevo). " +
      "No levanto el gateway sin sandbox.");
    return;
  }

  let codigoAgente = "";
  try {
    // El que se lo baja ya trae la URL del servidor puesta: un flag menos.
    codigoAgente = fs.readFileSync(AGENTE_PATH, "utf8")
      .replace('"__MOTIBOT_SERVER__"', JSON.stringify(urlWebSocket()));
  } catch (e) {
    console.warn("⚠️ [llm] No encontré agent/motibot-agent.js para servirlo:", e.message);
  }

  gateway = fork(GATEWAY_PATH, [], {
    execArgv: [
      flag,
      `--allow-fs-read=${GATEWAY_PATH}`,
      `--allow-fs-read=${PROTOCOLO_PATH}`,
      `--allow-fs-read=${WS_DIR}`,
      "--max-old-space-size=128", // entran las imágenes en armado
    ],
    // Env mínimo a propósito: el gateway no ve SMTP_PASS, PAIR_TOKEN ni nada
    // del .env.
    env: {
      LLM_PORT: String(LLM_PORT),
      LLM_PREFIJO: prefijoRuta(),
      WS_NO_BUFFER_UTIL: "1",
      WS_NO_UTF_8_VALIDATE: "1",
    },
  });

  gateway.on("message", (raw) => {
    const msg = P.parsearIpcDelGateway(raw);
    if (!msg) return console.warn("⚠️ [llm] Mensaje inválido del gateway, lo ignoro.");

    if (msg.kind === "listening") {
      reintentos = 0;
      console.log(`🧠 [llm] Gateway encerrado escuchando en 127.0.0.1:${msg.port} → ${urlWebSocket()}`);
      if (codigoAgente) enviarAlGateway({ kind: "config", agentSource: codigoAgente });
    } else if (msg.kind === "auth") {
      manejarAuth(msg);
    } else if (msg.kind === "closed") {
      const c = conexiones.get(msg.conn);
      if (c) console.log(`🧠 [llm] Se desconectó el LLM #${c.llmId}.`);
      olvidarConexion(msg.conn);
    } else if (msg.kind === "reply") {
      manejarReply(msg);
    } else if (msg.kind === "image") {
      manejarImagen(msg);
    }
  });

  gateway.on("exit", (code) => {
    gateway = null;
    for (const conn of [...conexiones.keys()]) olvidarConexion(conn);

    if (apagado) return;
    if (code === 78) {
      console.error("🛑 [llm] El gateway se negó a arrancar sin sandbox. Queda apagado.");
      return;
    }
    const espera = Math.min(5000 * 2 ** reintentos, 5 * 60 * 1000);
    reintentos++;
    console.error(`⚠️ [llm] El gateway terminó (código ${code}). Lo relanzo en ${espera / 1000}s.`);
    setTimeout(iniciarGateway, espera).unref();
  });
}

// ─── DESCARGA VERIFICABLE DEL AGENTE ─────────────────────────────────────────
// El agente se baja de este mismo repo público, así la huella SHA-256 que
// mostramos (la del archivo que corre el bot) coincide con la de GitHub. El
// repo sale de LLM_REPO y no de .git/config, que en el servidor puede tener
// credenciales en la URL del remote.
const REPO_AGENTE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(process.env.LLM_REPO || "")
  ? process.env.LLM_REPO
  : "facusora01/MotiBot";

function huellaAgente() {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(AGENTE_PATH)).digest("hex");
  } catch (e) {
    return null;
  }
}

// Links y huella para las instrucciones de /mbot llm add.
function descargaAgente() {
  const base = `https://github.com/${REPO_AGENTE}/blob/main`;
  return {
    instalador: `${base}/agent/instalador/instalar-motibot.ps1`,
    codigo: `${base}/agent/motibot-agent.js`,
    explicacion: `${base}/docs/AGENTE.md`,
    huella: huellaAgente(),
  };
}

function detenerGateway() {
  apagado = true;
  if (gateway) try { gateway.kill(); } catch (e) { /* nada */ }
}

// ─── CONSULTAS ───────────────────────────────────────────────────────────────
function habilitado() {
  return Boolean(urlPublica());
}

// LLMs conectados ahora mismo, con los datos de su dueño.
function conectados() {
  const lista = [];
  for (const [llmId, conn] of porLlm) {
    const agente = db.getLlmAgent(llmId);
    const c = conexiones.get(conn);
    if (agente && c) lista.push({ ...agente, model: c.model, version: c.version, caps: c.caps });
  }
  return lista;
}

// ─── KEYS DE CLAUDE ──────────────────────────────────────────────────────────
// Una key con llm_keys.id = k es el LLM -k: así no choca con los agentes de
// Ollama, que tienen ids positivos, y group_live.llm_id guarda cualquiera.
function esKey(llmId) {
  return llmId < 0;
}

// Misma forma que un agente conectado, sin key_enc: lo que sale de acá llega a
// live.js y no tiene por qué ver la key cifrada.
function infoKey(fila) {
  return {
    id: -fila.id,
    kind: "api",
    provider: fila.provider,
    owner_phone: fila.owner_phone,
    owner_lid: fila.owner_lid,
    owner_name: fila.owner_name,
    model: fila.model,
    version: P.VERSION_MEMORIA, // la API se banca el historial completo
    caps: ["chat"],
  };
}

// Las keys compartidas con el grupo. Sin LLM_KEY_SECRET no se pueden
// descifrar, así que es como si no hubiera ninguna.
function keysDeGrupo(groupId) {
  if (!llmApi.habilitado()) return [];
  return db.getLlmKeysDeGrupo(groupId).map(infoKey);
}

// Fecha de hoy en Argentina (YYYY-MM-DD): el límite diario se resetea a la
// medianoche de acá, no a la del servidor.
function hoyArgentina() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
}

async function preguntarAKey(llmId, mensajes, herramientas, adjuntos) {
  const fila = db.getLlmKey(-llmId);
  if (!fila) throw new Error("desconectado");
  // Se cuenta antes de preguntar: un pedido que falla igual pudo gastar plata.
  if (!db.consumirUsoLlmKey(fila.id, hoyArgentina())) throw new Error("limite");

  let key;
  try {
    key = llmApi.descifrar(fila.key_enc);
  } catch (e) {
    // Sin el detalle: no hace falta y así nada de la key termina en un log.
    throw new Error("key inválida");
  }
  const texto = await llmApi.preguntar({ provider: fila.provider, model: fila.model, key, esfuerzo: fila.esfuerzo }, mensajes, herramientas, adjuntos);
  return P.limpiarRespuesta(texto);
}

function infoConectado(llmId) {
  if (esKey(llmId)) {
    if (!llmApi.habilitado()) return null;
    const fila = db.getLlmKey(-llmId);
    return fila ? infoKey(fila) : null;
  }
  const conn = porLlm.get(llmId);
  const c = conn && conexiones.get(conn);
  if (!c) return null;
  const agente = db.getLlmAgent(llmId);
  return agente ? { ...agente, model: c.model, version: c.version, caps: c.caps } : null;
}

function ocupado(llmId) {
  // La API aguanta pedidos en paralelo; el límite por grupo lo pone live.js.
  if (esKey(llmId)) return false;
  const c = conexiones.get(porLlm.get(llmId));
  return Boolean(c?.jobActual);
}

// Un pedido al agente. Uno por LLM a la vez: una PC de escritorio no da para
// más, y así nadie la satura.
function encargar(llmId, tipo, armarPedido, timeout) {
  return new Promise((resolve, reject) => {
    const conn = porLlm.get(llmId);
    const c = conn && conexiones.get(conn);
    if (!c) return reject(new Error("desconectado"));
    if (c.jobActual) return reject(new Error("ocupado"));

    const job = P.nuevoIdJob();
    const timer = setTimeout(() => {
      jobs.delete(job);
      if (c.jobActual === job) c.jobActual = null;
      reject(new Error("timeout"));
    }, timeout);

    jobs.set(job, { conn, tipo, resolve, reject, timer });
    c.jobActual = job;

    if (!enviarAlGateway(armarPedido(conn, job))) {
      clearTimeout(timer);
      jobs.delete(job);
      c.jobActual = null;
      reject(new Error("desconectado"));
    }
  });
}

// Manda una conversación al LLM y devuelve su respuesta ya limpia. Las
// herramientas (tools.js) solo se usan con keys: a la PC de un agente nunca
// le llega nada más que texto.
function preguntar(llmId, mensajes, herramientas = null, adjuntos = []) {
  if (!P.validarMensajesJob(mensajes)) return Promise.reject(new Error("mensajes inválidos"));
  if (esKey(llmId)) return preguntarAKey(llmId, mensajes, herramientas, adjuntos);
  return encargar(llmId, "chat", (conn, job) => ({ kind: "job", conn, job, messages: mensajes }), TIMEOUT_JOB);
}

// Le pide una imagen al LLM (tiene que haberse anunciado con "image").
// Devuelve el JPEG en base64 tal como lo mandó el agente: SIN sanear todavía.
const TIMEOUT_IMAGEN = 240 * 1000; // traducir + dibujar, con margen para PCs lentas
function pedirImagen(llmId, prompt) {
  const info = infoConectado(llmId);
  if (!info) return Promise.reject(new Error("desconectado"));
  if (!info.caps?.includes("image")) return Promise.reject(new Error("sin imágenes"));
  const limpio = P.limpiarPromptImagen(prompt);
  if (!limpio) return Promise.reject(new Error("pedido vacío"));
  return encargar(llmId, "image", (conn, job) => ({ kind: "imageJob", conn, job, prompt: limpio }), TIMEOUT_IMAGEN);
}

// Corta la sesión de un LLM (cuando su dueño lo da de baja o rota el token).
function expulsar(llmId) {
  if (esKey(llmId)) return; // una key no tiene sesión que cortar
  const conn = porLlm.get(llmId);
  if (!conn) return;
  enviarAlGateway({ kind: "kick", conn });
  olvidarConexion(conn);
}

module.exports = {
  iniciarGateway,
  detenerGateway,
  habilitado,
  urlPublica,
  urlWebSocket,
  descargaAgente,
  conectados,
  infoConectado,
  ocupado,
  preguntar,
  pedirImagen,
  expulsar,
  esKey,
  keysDeGrupo,
};
