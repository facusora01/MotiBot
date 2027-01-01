process.env.MOTIBOT_DB ||= require("path").join(require("os").tmpdir(), `motibot-test-${process.pid}.db`);
// Un super admin de prueba (commands.js lee SUPER_ADMINS al cargarse): para el
// test de que las herramientas de gestión son solo suyas. Se suma a los reales.
const ADMIN_TEST = "5491100000555";
process.env.SUPER_ADMINS = [process.env.SUPER_ADMINS, ADMIN_TEST].filter(Boolean).join(",");
// Los tests corren contra una base descartable: nunca tocan la real. Si la
// base la eligió el test, se borra al salir. En Windows un archivo abierto no
// se puede borrar, así que se anotan las conexiones para cerrarlas antes.
const BASE_TEMPORAL = process.env.MOTIBOT_DB.includes(`motibot-test-${process.pid}.db`);
if (BASE_TEMPORAL) {
  const Sqlite = require("better-sqlite3");
  const abiertas = [];
  require.cache[require.resolve("better-sqlite3")].exports = new Proxy(Sqlite, {
    construct(Clase, args) { const d = new Clase(...args); abiertas.push(d); return d; },
  });
  process.on("exit", () => {
    for (const d of abiertas) { try { d.close(); } catch { /* ya cerrada */ } }
    for (const f of ["", "-wal", "-shm", "-journal"]) {
      try { require("fs").unlinkSync(process.env.MOTIBOT_DB + f); } catch { /* no estaba */ }
    }
  });
}

const db = require("./src/services/database");
const { handleCommand, clearAdminCache } = require("./src/bot/commands");

let hasFailed = false;

const mockClient = {
  sendMessage: async (id, msg) => console.log(`[MOCK PRIVADO] a ${id}: ${msg.slice(0, 50)}...`)
};

// The source repeats one quote, then serves others, then its rate limit notice;
// the translator words the same quote differently on every call.
async function testPoolSinRepetir() {
  const fetchReal = global.fetch;
  const ruta = require.resolve("./src/bot/phrases");
  const moduloReal = require.cache[ruta];
  const ninjas = process.env.NINJAS_API_KEY;
  const originales = [..."AAAAABC"];
  let traducciones = 0;
  global.fetch = async (url) => {
    const json = String(url).includes("mymemory")
      ? { responseData: { translatedText: `${new URL(url).searchParams.get("q")}#${++traducciones}` } }
      : originales.length
        ? [{ q: originales.shift(), a: "X" }]
        : [{ q: "Too many requests.", a: "zenquotes.io" }];
    return { ok: true, json: async () => json };
  };
  delete process.env.NINJAS_API_KEY;
  try {
    delete require.cache[ruta];
    const { getPhraseInstant } = require("./src/bot/phrases");
    getPhraseInstant("es"); // empty pool: triggers the refill
    await new Promise((r) => setTimeout(r, 50));
    const remotas = Array.from({ length: 5 }, () => getPhraseInstant("es"))
      .filter((f) => f.autor === "X" || f.autor === "zenquotes.io")
      .map((f) => f.texto.split("#")[0]);
    if (remotas.join() === "A,B,C") console.log("✅ Cada frase remota entra una sola vez");
    else { hasFailed = true; console.error(`❌ Pool con repetidas o avisos: ${remotas.join()}`); }
  } finally {
    global.fetch = fetchReal;
    if (ninjas !== undefined) process.env.NINJAS_API_KEY = ninjas;
    if (moduloReal) require.cache[ruta] = moduloReal; else delete require.cache[ruta];
  }
}

// ─── HELPER MEJORADO ──────────────────────────────────────────────────────────
async function simulate(text, isAdminFlag = false, fromMe = false, expectedInReply = null) {
  let capturedReply = "";

  clearAdminCache();
  
  const msg = {
    body: text,
    from: "123456789@g.us",
    author: "123456789@c.us",
    fromMe: fromMe,
    getChat: async () => ({ 
      isGroup: true, 
      name: "Grupo de Test",
      participants: [{ id: { user: "123456789", _serialized: "123456789@c.us" }, isAdmin: isAdminFlag }] 
    }),
    getContact: async () => ({ pushname: "Sora Tester", number: "123456789" }),
    reply: async (replyText) => {
      capturedReply = replyText;
      console.log(`🤖 RESPUESTA: ${replyText.replace(/\n/g, ' ')}`);
    }
  };

  try {
    await handleCommand(msg, mockClient);
    if (expectedInReply && !capturedReply.toLowerCase().includes(expectedInReply.toLowerCase())) {
      console.error(`❌ FALLÓ ASERCIÓN: Se esperaba "${expectedInReply}"`);
      hasFailed = true;
    }
  } catch (e) {
    console.error(`❌ ERROR CRÍTICO: ${e.message}`);
    hasFailed = true;
  }
  return capturedReply;
}

// ─── LÓGICA DE INTERVALOS (Para el bug de freq) ───────────────────────────────
function shouldSendNow(sendTime, frequency, mockCurrentTime) {
    const [h, m] = sendTime.split(':').map(Number);
    const [nowH, nowM] = mockCurrentTime.split(':').map(Number);
    const nowTotal = nowH * 60 + nowM;
    const baseTotal = h * 60 + m;
    const interval = Math.floor(1440 / frequency);
    
    for (let i = 0; i < frequency; i++) {
        const slot = (baseTotal + (i * interval)) % 1440;
        if (nowTotal === slot) return true;
    }
    return false;
}

// ─── LLMs DE LA COMUNIDAD: SOLO CHAT ──────────────────────────────────────────
// Estos tests son la garantía de que un LLM no puede ejecutar nada en el
// servidor. Si alguno falla, el deploy se frena.
function chequear(condicion, mensaje) {
  if (condicion) console.log(`✅ ${mensaje}`);
  else { console.error(`❌ ${mensaje}`); hasFailed = true; }
}

async function testsLlm() {
  const fs = require("fs");
  const path = require("path");
  const P = require("./src/llm/protocol");
  const live = require("./src/bot/live");

  console.log("\n--- Test 11: El protocolo solo acepta auth y reply ---");
  const token = P.generarToken();
  chequear(P.parsearMensajeAgente(JSON.stringify({ type: "auth", token, model: "llama3.1" })), "auth válido entra");
  chequear(P.parsearMensajeAgente(JSON.stringify({ type: "reply", id: "0123456789abcdef", text: "hola" })), "reply válido entra");
  const rechazados = [
    "no soy json",
    JSON.stringify([1, 2]),
    JSON.stringify({ type: "exec", cmd: "ls" }),
    JSON.stringify({ type: "shell", cmd: "ls" }),
    JSON.stringify({ type: "file", path: "/etc/passwd" }),
    JSON.stringify({ type: "tool_call", name: "x" }),
    JSON.stringify({ type: "auth", token, model: "x", tools: [] }),
    JSON.stringify({ type: "auth", token, model: "x; rm -rf /" }),
    JSON.stringify({ type: "auth", token: "cualquiera", model: "x" }),
    JSON.stringify({ type: "reply", id: "../../etc", text: "x" }),
    JSON.stringify({ type: "reply", id: "0123456789abcdef", text: { $gt: 1 } }),
    JSON.stringify({ type: "reply", id: "0123456789abcdef", text: "x", run: "ls" }),
    JSON.stringify({ type: "reply", id: "0123456789abcdef", text: "x".repeat(20000) }),
  ];
  chequear(rechazados.every((r) => P.parsearMensajeAgente(r) === null), `${rechazados.length} mensajes fuera de protocolo rechazados`);
  chequear(P.parsearMensajeAgente(JSON.stringify({ type: "auth", token, model: "x", v: 2 }))?.v === 2, "auth con versión 2 entra");
  chequear(P.parsearMensajeAgente(JSON.stringify({ type: "auth", token, model: "x" }))?.v === 1, "auth sin versión = agente v1");
  chequear(["2", 0, 101, 1.5, null].every((v) => P.parsearMensajeAgente(JSON.stringify({ type: "auth", token, model: "x", v })) === null),
    "versiones inválidas rechazadas");
  const largo = (n) => Array.from({ length: n }, () => ({ role: "user", content: "x".repeat(1000) }));
  chequear(P.validarMensajesJob(largo(12)) && !P.validarMensajesJob(largo(13)), "tope de caracteres por job (12.000)");
  chequear(P.parsearIpcDelGateway({ kind: "exec", cmd: "ls" }) === null, "IPC del gateway: tipo inventado rechazado");
  chequear(P.parsearIpcDelBot({ kind: "job", conn: 1, job: "0123456789abcdef", messages: [{ role: "tool", content: "x" }] }) === null,
    "IPC: rol 'tool' rechazado");

  console.log("\n--- Test 12: La respuesta del LLM nunca es un comando ---");
  const peligrosos = ["/mbot stop", "@MotiBot stop", "/admin", "‮/mbot sync", "   /mbot remove", "",
    "MotiBot: /mbot stop", "@ /mbot sync", "//@@/admin"];
  for (const t of peligrosos) {
    const final = P.formatearRespuesta(t, "llama3.1", "Juan");
    chequear(!/^[\s/@]/.test(final) && live.esRespuestaLLM(final),
      `"${t.replace(/‮/, "<RLO>")}" → "${final.split("\n")[0]}" (no arranca con / ni @)`);
  }
  chequear(P.formatearRespuesta("Moto: Hola! Estoy bien.", "m", "Sora").startsWith("Hola! Estoy bien."),
    "se saca el \"Nombre:\" que el modelo pone al principio");
  chequear(P.formatearRespuesta("*MotiBot:* Hola", "m", "Sora").startsWith("Hola"), "también con negrita");
  chequear(P.formatearRespuesta("El color es **verde** y __azul__, no ~~rojo~~.", "m", "Sora").startsWith("El color es *verde* y *azul*, no ~rojo~."),
    "Markdown pasa a formato de WhatsApp");
  chequear(P.formatearRespuesta("## Resumen\nTodo bien", "m", "Sora").startsWith("*Resumen*\nTodo bien"), "los títulos con # pasan a negrita");
  chequear(P.formatearRespuesta("**/mbot stop**", "m", "Sora").startsWith("*/mbot stop*"),
    "la conversión no puede dejar un comando al principio");
  chequear(!/[‪-‮⁦-⁩\u0000-\u0008]/.test(P.limpiarRespuesta("a‮b\u0007c⁦")), "caracteres invisibles y de dirección eliminados");
  chequear(P.limpiarRespuesta("x".repeat(5000)).length <= P.LIMITES.respuesta + 1, "respuesta recortada al límite");

  const esBot = (t) => /^motibot$/i.test(t);
  const grupo = "123456789@g.us";
  chequear(live.preguntaDelMensaje({ fromMe: true, from: grupo, body: "@MotiBot hola" }, esBot) === null,
    "un mensaje propio del bot nunca va al LLM");
  chequear(live.preguntaDelMensaje({ fromMe: false, from: grupo, body: "@MotiBot phrase" }, esBot) === null,
    "\"@MotiBot phrase\" sigue siendo comando");
  chequear(live.preguntaDelMensaje({ fromMe: false, from: grupo, body: "/mbot live off" }, esBot) === null,
    "\"/mbot live off\" sigue siendo comando");

  // Con el modo live prendido, "/mbot <pregunta>" va al LLM.
  db.setGroupLive(grupo, 999, "test");
  const pregunta = live.preguntaDelMensaje({ fromMe: false, from: grupo, body: "/mbot como andas" }, esBot);
  chequear(pregunta?.pregunta === "como andas", "\"/mbot como andas\" con live prendido va al LLM");
  chequear(live.preguntaDelMensaje({ fromMe: false, from: grupo, body: "/mbot help" }, esBot) === null,
    "\"/mbot help\" con live prendido sigue siendo comando");
  db.borrarGroupLive(grupo);
  chequear(live.preguntaDelMensaje({ fromMe: false, from: grupo, body: "/mbot como andas" }, esBot) === null,
    "con live apagado, \"/mbot como andas\" no va al LLM");

  // Por privado no hace falta /mbot ni arrobar: lo que no es comando es pregunta.
  const dm = "5491100000009@c.us";
  chequear(live.preguntaDelMensaje({ fromMe: false, from: dm, body: "hola, como andas" }, esBot)?.pregunta === "hola, como andas",
    "por privado, un mensaje común va al LLM");
  chequear(live.preguntaDelMensaje({ fromMe: false, from: dm, body: "@MotiBot que hora es" }, esBot)?.pregunta === "que hora es",
    "por privado, \"@MotiBot ...\" también");
  chequear(live.preguntaDelMensaje({ fromMe: false, from: dm, body: "/mbot llm api" }, esBot) === null &&
    live.preguntaDelMensaje({ fromMe: false, from: dm, body: "@MotiBot help" }, esBot) === null,
    "por privado, los comandos siguen siendo comandos");
  chequear(live.preguntaDelMensaje({ fromMe: true, to: dm, from: "yo@c.us", body: "hola" }, esBot) === null,
    "por privado, lo que escribe el bot no va al LLM");
  chequear(live.preguntaDelMensaje({ fromMe: false, from: dm, body: "mirá este pdf", hasMedia: true, type: "document" }, esBot)?.archivo === true &&
    live.preguntaDelMensaje({ fromMe: false, from: dm, body: "", hasMedia: true, type: "document" }, esBot) === null &&
    live.preguntaDelMensaje({ fromMe: false, from: dm, body: "jaja", hasMedia: true, type: "sticker" }, esBot) === null,
    "por privado, un archivo con texto es pregunta con archivo; sin texto solo se anota; un sticker no es archivo");
  chequear(["status@broadcast", "123@newsletter", "123@broadcast"].every((from) =>
    live.preguntaDelMensaje({ fromMe: false, from, body: "hola", type: "chat" }, esBot) === null),
    "estados, canales y listas de difusión nunca van al LLM");
  chequear(["vcard", "location"].every((type) =>
    live.preguntaDelMensaje({ fromMe: false, from: dm, body: "BEGIN:VCARD", type }, esBot) === null),
    "por privado, un contacto o una ubicación no son preguntas");
  chequear(live.preguntaDelMensaje({ fromMe: false, from: dm, body: "@MotiBot /mbot phrase", type: "chat" }, esBot) === null,
    "por privado, \"@MotiBot /mbot phrase\" sigue siendo comando");

  console.log("\n--- Test 12b: Memoria del modo live ---");
  const { recuerdos, recordar, olvidar, MEMORIA } = live._memoria;
  const g = "memoria-test@g.us";
  for (let i = 1; i <= 12; i++) recordar(g, 7, `pregunta ${i}`, `respuesta ${i}`);
  const r = recuerdos(g, 7);
  chequear(r.length === MEMORIA.vueltas && r[0].pregunta === "pregunta 3" && r.at(-1).pregunta === "pregunta 12",
    `guarda las últimas ${MEMORIA.vueltas} idas y vueltas`);
  chequear(recuerdos(g, 8).length === 0, "otro LLM no recibe la memoria del anterior");
  recordar(g, 8, "nueva", "charla");
  chequear(recuerdos(g, 8).length === 1 && recuerdos(g, 7).length === 0, "al cambiar de LLM la memoria arranca de cero");
  olvidar(g);
  for (let i = 0; i < 6; i++) recordar(g, 7, "p".repeat(900), "r".repeat(900));
  const total = recuerdos(g, 7).reduce((t, x) => t + x.pregunta.length + x.respuesta.length, 0);
  chequear(total <= MEMORIA.caracteres, `tope de caracteres de memoria (${total} ≤ ${MEMORIA.caracteres})`);
  olvidar(g);
  chequear(recuerdos(g, 7).length === 0, "olvidar borra todo");

  console.log("\n--- Test 13: El código del LLM no puede ejecutar nada ---");
  const PROHIBIDO = [
    // (?<!["'`]): un require real nunca va pegado a una comilla. Así el texto
    // de ayuda que se le muestra al usuario (node -e "require('fs')...") no
    // cuenta, pero cualquier require de código sí, esté donde esté.
    [/(?<!["'`])require\(\s*["'](node:)?(child_process|fs|fs\/promises|vm|worker_threads|cluster|module|v8|inspector)["']\s*\)/, "módulos de ejecución/archivos"],
    [/(?<!["'`])require\(\s*["']better-sqlite3["']\s*\)/, "acceso a la base"],
    [/\beval\s*\(/, "eval"],
    [/new\s+Function\s*\(/, "new Function"],
    [/process\.(binding|dlopen|_linkedBinding)\b/, "bindings nativos"],
    [/\bimport\s*\(/, "import dinámico"],
    [/require\(\s*[^"'\s)]/, "require con ruta variable"],
  ];
  for (const archivo of ["src/llm/gateway.js", "src/llm/protocol.js", "src/bot/live.js", "agent/motibot-agent.js", "src/media/sanitizer.js"]) {
    const codigo = fs.readFileSync(path.join(__dirname, archivo), "utf8");
    const encontrados = PROHIBIDO.filter(([re]) => re.test(codigo)).map(([, nombre]) => nombre);
    chequear(encontrados.length === 0, `${archivo} limpio${encontrados.length ? ` (encontré: ${encontrados.join(", ")})` : ""}`);
  }

  // llm.js es el único que toca child_process: solo para lanzar el gateway
  // (un archivo fijo), nunca exec/spawn.
  const lanzador = fs.readFileSync(path.join(__dirname, "src", "llm", "llm.js"), "utf8");
  chequear(!/\b(exec|execSync|execFile|execFileSync|spawn|spawnSync)\b/.test(lanzador), "llm.js no usa exec ni spawn");
  chequear((lanzador.match(/\bfork\(/g) || []).length === 1 && /fork\(GATEWAY_PATH,/.test(lanzador), "llm.js solo hace fork del gateway");
  chequear(/--allow-fs-read=/.test(lanzador) && !/--allow-(child-process|worker|addons|fs-write)/.test(lanzador),
    "el gateway se lanza sin permisos de procesos, workers, addons ni escritura");

  // imagen.js es el otro que toca child_process: solo para lanzar el
  // saneador (un archivo fijo), nunca exec/spawn, y sin permisos de más.
  const saneadorLanzador = fs.readFileSync(path.join(__dirname, "src", "media", "imagen.js"), "utf8");
  chequear(!/\b(exec|execSync|execFile|execFileSync|spawn|spawnSync)\b/.test(saneadorLanzador) &&
    (saneadorLanzador.match(/\bfork\(/g) || []).length === 1 && /fork\(SANITIZER_PATH,/.test(saneadorLanzador) &&
    !/--allow-(child-process|worker|addons|fs-write)/.test(saneadorLanzador),
    "imagen.js solo lanza el saneador, encerrado");
  const saneador = fs.readFileSync(path.join(__dirname, "src", "media", "sanitizer.js"), "utf8");
  chequear(/process\.permission/.test(saneador) && /process\.exit\(78\)/.test(saneador) && /maxResolutionInMP/.test(saneador),
    "el saneador se niega a correr sin sandbox y limita la resolución");

  const gw = fs.readFileSync(path.join(__dirname, "src", "llm", "gateway.js"), "utf8");
  chequear(/process\.permission/.test(gw) && /process\.exit\(78\)/.test(gw), "el gateway se niega a correr sin sandbox");
  chequear(/listen\(PORT, "127\.0\.0\.1"/.test(gw), "el gateway escucha solo en loopback");

  // Lado del usuario: el agente se encierra solo y no le da tools al modelo.
  const agente = fs.readFileSync(path.join(__dirname, "agent", "motibot-agent.js"), "utf8");
  chequear(/if \(!process\.permission \|\|/.test(agente) && /"fs\.read", "fs\.write"/.test(agente),
    "el agente se niega a correr sin sandbox");
  chequear(!/\btools\s*:/.test(agente) && !/tool_calls/.test(agente), "el agente no le ofrece tools al modelo");
  // Cada fetch del agente va a Ollama (/api/chat, /api/tags) o al generador
  // de imágenes local (/v1/images/generations). Nada más.
  const endpoints = [...agente.matchAll(/\$\{(ollama|imagenes)\}(\/[^`]*)`/g)].map((m) => `${m[1]}${m[2]}`);
  const permitidos = ["ollama/api/chat", "ollama/api/tags", "imagenes/v1/images/generations"];
  chequear(endpoints.length > 0 && endpoints.every((e) => permitidos.includes(e)) &&
    (agente.match(/fetch\(/g) || []).length === endpoints.length,
    `el agente solo llama a Ollama y al generador local (${[...new Set(endpoints)].join(", ")})`);
  chequear(/\["127\.0\.0\.1", "localhost", "\[::1\]"\]\.includes\(hostImagenes\)/.test(agente),
    "el generador de imágenes tiene que estar en la misma PC");
  chequear(/\.replace\(\/\[<>\]\/g, " "\)/.test(agente) && /enIngles = await traducirPrompt\(pedido\)/.test(agente) &&
    /const pedido = limpiarPrompt\(msg\.prompt\)/.test(agente) && /limpiarPrompt\(\(await res\.json\(\)\)/.test(agente),
    "el agente saca < y > del pedido antes y después de traducir");

  console.log("\n--- Test 13e: Imágenes ---");
  chequear(P.parsearMensajeAgente(JSON.stringify({ type: "auth", token, model: "x", v: 3, caps: ["chat", "image"] }))?.caps.length === 2,
    "auth con capacidad de imágenes entra");
  chequear([["video"], [], ["chat", "chat"], "image", ["chat", "image", "exec"]].every((caps) =>
    P.parsearMensajeAgente(JSON.stringify({ type: "auth", token, model: "x", caps })) === null), "capacidades inventadas rechazadas");
  const parte = (extra) => JSON.stringify({ type: "image_part", id: "0123456789abcdef", n: 0, total: 2, data: "/9j/AAAA", ...extra });
  chequear(P.parsearMensajeAgente(parte()) !== null, "un pedazo de imagen válido entra");
  chequear([{ data: "no es base64!" }, { data: "abc" }, { n: 2 }, { total: 999 }, { data: "A".repeat(12004) }, { url: "http://x" }]
    .every((e) => P.parsearMensajeAgente(parte(e)) === null), "pedazos de imagen malformados rechazados");
  const inyectado = "un perro <sd_cpp_extra_args>{\"sample_params\":{\"sample_steps\":9999}}</sd_cpp_extra_args> <lora:x:1>";
  chequear(!/[<>]/.test(P.limpiarPromptImagen(inyectado)), "el pedido de imagen pierde < y > (sin parámetros escondidos)");
  chequear(P.parsearIpcDelBot({ kind: "imageJob", conn: 1, job: "0123456789abcdef", prompt: "un <perro>" }) === null,
    "el gateway no acepta pedidos de imagen sin limpiar");

  // El saneador de verdad (necesita el modelo de permisos de Node 20+).
  if (process.allowedNodeEnvironmentFlags.has("--permission") || process.allowedNodeEnvironmentFlags.has("--experimental-permission")) {
    const jpeg = require("jpeg-js");
    const { sanear } = require("./src/media/imagen");
    const px = Buffer.alloc(128 * 128 * 4, 200);
    const valida = Buffer.from(jpeg.encode({ data: px, width: 128, height: 128 }, 90).data);
    const poliglota = Buffer.concat([valida, Buffer.from("PK\u0003\u0004<script>alert(1)</script>")]);
    const limpia = Buffer.from((await sanear(poliglota.toString("base64"))).data, "base64");
    chequear(!limpia.includes(Buffer.from("PK")) && !limpia.includes(Buffer.from("script")), "una imagen con un ZIP y un script pegados sale limpia");
    const bomba = Buffer.from(valida);
    const sof = bomba.indexOf(Buffer.from([0xff, 0xc0]));
    bomba.writeUInt16BE(60000, sof + 5);
    bomba.writeUInt16BE(60000, sof + 7);
    chequear(await sanear(bomba.toString("base64")).then(() => false, () => true), "una bomba de 60000x60000 se rechaza");
    chequear(await sanear(Buffer.from("89504e470d0a1a0a", "hex").toString("base64")).then(() => false, () => true), "lo que no es JPEG se rechaza");
  } else {
    console.log("⚠️ Este Node no tiene modelo de permisos: salteo la prueba del saneador.");
  }

  console.log("\n--- Test 13b: Descarga verificable del agente ---");
  const d = require("./src/llm/llm").descargaAgente();
  const huella = require("crypto").createHash("sha256").update(fs.readFileSync(path.join(__dirname, "agent", "motibot-agent.js"))).digest("hex");
  chequear(d.huella === huella, "la huella que se muestra es la del archivo");
  chequear(/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/main\/agent\/motibot-agent\.js$/.test(d.codigo),
    `el link es al código en GitHub (${d.codigo})`);
  chequear(!/ghp_|@github\.com|:\/\/[^/]*@/.test(JSON.stringify(d)), "los links no llevan credenciales");

  console.log("\n--- Test 13c: /mbot add no pisa el nombre del grupo ---");
  const gNombre = "999000000000001915@g.us";
  db.addGroup(gNombre, "Los Pibes");
  db.addGroup(gNombre, null);
  chequear(db.getGroup(gNombre).group_name === "Los Pibes", "sin nombre legible, conserva el que tenía");
  db.addGroup(gNombre, "Los Pibes 2.0");
  chequear(db.getGroup(gNombre).group_name === "Los Pibes 2.0", "con nombre legible, lo actualiza");
  db.deleteGroupCompleto(gNombre);
  db.addGroup(gNombre, null);
  chequear(db.getGroup(gNombre).group_name === "Equipo 1915" && db.esNombreDeRelleno(gNombre, "Equipo 1915"),
    "un grupo nuevo sin nombre recibe el de relleno");
  db.deleteGroupCompleto(gNombre);

  console.log("\n--- Test 13d: Comandos en inglés ---");
  const { traducirComando } = require("./src/bot/comandos-en");
  const traducciones = [
    ["/mbot phrases on", "/mbot frases on"], ["/mbot models", "/mbot modelos"], ["/mbot imagen gato", "/mbot image gato"],
    ["/admin groups", "/admin groups"], ["/admin disable 3", "/admin baja 3"], ["/admin enable 3", "/admin alta 3"],
    ["/admin delete disabled confirm", "/admin delete bajas confirmar"],
    ["/admin say 2 phrases\nhola", "/admin say 2 phrases\nhola"], ["/mbot frases", "/mbot frases"],
    // Los comandos de granos se fueron a motibot-granos: ya no se traducen.
    ["/mbot market", "/mbot market"],
    // Cada comando anda en español y en inglés.
    ["/mbot ayuda", "/mbot help"], ["/mbot Estado", "/mbot status"], ["/mbot hora", "/mbot time"],
    ["/mbot frase", "/mbot phrase"], ["/mbot frase apagar", "/mbot phrase off"], ["/mbot phrase prender", "/mbot phrase on"],
    ["/mbot phrase desactivar", "/mbot phrase off"], ["/mbot phrases activar", "/mbot frases on"], ["/mbot frases apagar", "/mbot frases off"],
    ["/mbot agregar", "/mbot add"], ["/mbot quitar", "/mbot remove"], ["/mbot lista", "/mbot list"],
    ["/mbot idioma en", "/mbot lang en"], ["/mbot usar personalizada", "/mbot use custom"], ["/mbot usar clásica", "/mbot use default"],
    ["/mbot use classic", "/mbot use default"], ["/mbot reloj 15", "/mbot clock 15"], ["/mbot frecuencia 3", "/mbot freq 3"],
    ["/mbot key new", "/mbot llave nueva"], ["/mbot delete my data", "/mbot borrar mis datos"],
    ["/mbot delete my data confirm", "/mbot borrar mis datos confirmar"],
    ["/mbot imagen apagar", "/mbot image off"], ["/mbot imagen apagar la luz", "/mbot image apagar la luz"],
    ["/mbot live apagar", "/mbot live off"], ["/mbot llm agregar", "/mbot llm add"], ["/mbot llm quitar", "/mbot llm remove"],
    ["/mbot sticker", "/mbot sticker"], ["/guardar", "/add"], ["/add", "/add"], ['/nueva "x" - y', '/new "x" - y'],
    ["/cumple lista", "/birthday list"], ["/Cumpleaños @a 8/4/2000", "/birthday @a 8/4/2000"], ["/cumpleanos", "/birthday"],
    ["/birthday lista", "/birthday list"], ["/ideas lista", "/ideas list"], ["/idea lista de cosas", "/idea lista de cosas"],
    ["/admin phrase apagar 2", "/admin phrase off 2"], ["/admin frases prender 2", "/admin frases on 2"],
  ];
  const fallan = traducciones.filter(([e, s]) => traducirComando(e) !== s);
  chequear(!fallan.length, `traduce ${traducciones.length} comandos en inglés${fallan.length ? ` (fallan: ${fallan.map((f) => f[0]).join(", ")})` : ""}`);

  // Lo que se le muestra a la gente (entre comillas invertidas) ya no ofrece
  // los nombres viejos en español.
  const RE_VIEJO = /\\?`\/(mbot frases|admin (grupos|borrar|salir|baja|alta|decir|nombre))\b/;
  for (const archivo of ["src/bot/commands.js", "src/bot/panel.js", "src/bot/live.js"]) {
    const codigo = fs.readFileSync(path.join(__dirname, archivo), "utf8");
    const m = codigo.match(RE_VIEJO);
    chequear(!m, `${archivo} muestra los comandos en inglés${m ? ` (quedó: ${m[0]})` : ""}`);
  }
  // Un comando de granos ahora es desconocido, no un pedido al LLM.
  await simulate(traducirComando("/mbot market"), true, false, "no lo tengo en mi memoria");

  // Ningún alias puede pisar el nombre de otro comando: ni como clave ni
  // apuntando a algo que no existe.
  const { MBOT, RAIZ, ADMIN, ARGS } =require("./src/bot/comandos-en");
  const internos = {
    mbot: ["help", "status", "add", "remove", "list", "stop", "time", "lang", "use", "llave", "clock", "freq", "phrase",
      "frases", "modelos", "llm", "live", "borrar", "image", "sticker"],
    raiz: ["new", "add", "birthday", "idea", "ideas", "admin", "mbot"],
    admin: ["groups", "grupos", "info", "rename", "nombre", "alta", "baja", "on", "off", "leave", "salir", "delete", "borrar",
      "say", "decir", "phrase", "frases", "frase", "help", "ayuda"],
    arg: ["on", "off", "custom", "default", "add", "remove", "nueva", "reset", "api", "share", "delete", "borrar", "list", "es", "en"],
  };
  const choques = [];
  const revisar = (nombre, tabla, propios) => {
    for (const [alias, interno] of Object.entries(tabla)) {
      if (propios.includes(alias)) choques.push(`${nombre}: "${alias}" ya es un comando`);
      if (!propios.includes(interno)) choques.push(`${nombre}: "${alias}" apunta a "${interno}", que no existe`);
    }
  };
  revisar("mbot", MBOT, internos.mbot);
  revisar("raiz", RAIZ, internos.raiz);
  revisar("admin", ADMIN, internos.admin);
  for (const [sub, tabla] of Object.entries(ARGS)) revisar(`arg ${sub}`, tabla, internos.arg);
  chequear(!choques.length, `ningún alias pisa a otro comando${choques.length ? ` (${choques.join("; ")})` : ""}`);
  // Con el live prendido, "@MotiBot hora de irnos?" es una pregunta; "@MotiBot hora", un comando.
  const { pareceCharla } = require("./src/bot/comandos-en");
  chequear(pareceCharla("hora de irnos?") && pareceCharla("lista de compras") && pareceCharla("frase motivadora para hoy") &&
    !pareceCharla("hora") && !pareceCharla("frase on") && !pareceCharla("cumple lista") && !pareceCharla("idioma en") &&
    !pareceCharla("frecuencia 3") && !pareceCharla("help me with this"),
    "una palabra en español de todos los días es comando solo sola o con un argumento de comando");
  chequear(require("./src/bot/comandos-en").traducirComando("/mbot borrar mis datos confirm") === "/mbot borrar mis datos confirmar",
    "\"confirm\" también vale con el comando en español");

  // El modo live no manda los alias a la IA: son comandos.
  db.setGroupLive(grupo, 999, "test");
  const sinIA = ["@MotiBot ayuda", "/mbot estado", "@MotiBot frase", "/mbot lista", "@MotiBot cumpleaños lista", "/mbot key new", "/mbot delete my data"]
    .filter((t) => live.preguntaDelMensaje({ fromMe: false, from: grupo, body: t }, esBot) !== null);
  chequear(!sinIA.length, `los alias no van al LLM con live prendido${sinIA.length ? ` (van: ${sinIA.join(", ")})` : ""}`);
  db.borrarGroupLive(grupo);

  // Con las frases apagadas en un grupo, MotiBot solo deja de hablar solo: lo
  // que se le pide responde igual y el menú es el de siempre.
  const apagar = await simulate("/mbot phrase off", true, false, "Si me piden una frase, un sticker");
  chequear(apagar.includes("Frases automáticas apagadas") && apagar.includes("`/mbot phrase on`"), "apagar en un grupo avisa qué se apaga y que lo pedido sigue andando");
  chequear(!db.isPhrasesEnabled(grupo), "las frases del grupo quedaron apagadas");
  await simulate("/mbot phrase", true, false, '_"');
  const ayuda = await simulate("/mbot help", false, false, "Gestión de Frases");
  chequear(ayuda.includes("andan en español o en inglés") && !ayuda.includes("están apagadas"), "el menú es el normal, con la línea de los dos idiomas");
  await simulate("/mbot status", true, false, "Frases automáticas: apagadas");
  await simulate("/birthday list", true, false, "cumpleaños");
  await simulate("/idea", true, false, "Qué mejorarías");
  const prender = await simulate("/mbot phrase on", true, false, "saludar los cumpleaños");
  chequear(prender.includes("Frases automáticas prendidas") && db.isPhrasesEnabled(grupo), "prender en un grupo avisa que vuelven la frase diaria y los cumpleaños");

  console.log("\n--- Test 14: Comandos /mbot live y /mbot llm ---");
  await simulate("/mbot live", false, false, "Solo los admins");
  await simulate("/mbot live", true, false, "No hay ningún LLM disponible");
  await simulate("/mbot live off", true, false, "no estaba prendido");
  await simulate("/mbot llm add", true, false, "por privado");

  console.log("\n--- Test 15: Keys de IA (Claude) ---");
  // El secreto se setea acá: llm-api lo lee en cada llamada, no al cargar.
  process.env.LLM_KEY_SECRET = require("crypto").randomBytes(32).toString("base64");
  const llmApi = require("./src/llm/llm-api");
  const llm = require("./src/llm/llm");
  chequear(llmApi.habilitado(), "con LLM_KEY_SECRET de 32 bytes las keys quedan habilitadas");

  const keyFalsa = "sk-ant-api03-ABCDEFGHIJKLMNOP1234";
  const cifrada = llmApi.cifrar(keyFalsa);
  chequear(llmApi.descifrar(cifrada) === keyFalsa && !cifrada.includes(keyFalsa) && !cifrada.includes("ABCDEFGH"),
    "cifrar/descifrar ida y vuelta, y el texto cifrado no contiene la key");
  const partes = cifrada.split(".");
  const ct = partes[3];
  partes[3] = (ct[0] === "A" ? "B" : "A") + ct.slice(1);
  let tiro = false;
  try { llmApi.descifrar(partes.join(".")); } catch { tiro = true; }
  chequear(tiro, "un cifrado adulterado no se descifra");
  const pista = llmApi.pista(keyFalsa);
  chequear(!pista.includes("ABCDEFGH") && pista.endsWith("1234"), `la pista no muestra la key (${pista})`);

  const pedido = llmApi.armarPedido([
    { role: "system", content: "sos MotiBot" },
    { role: "assistant", content: "hola" },
    { role: "user", content: "che" },
  ]);
  chequear(pedido.system === "sos MotiBot" && pedido.messages.every((m) => m.role !== "system"),
    "armarPedido separa el system");
  chequear(pedido.messages[0].role === "user" && pedido.messages[1].content === "hola",
    "armarPedido antepone un user si la charla arranca con el assistant");

  // La fila de test se borra siempre, aunque falle un chequeo o tire algo: no
  // puede quedar una key de mentira en la base.
  const dueno = "test-owner-llmkey";
  const grupoKey = "123456789@g.us";
  try {
    const fila = db.guardarLlmKey(dueno, null, "Test", "claude", "claude-haiku-5-5", cifrada, pista);
    chequear(fila && fila.id > 0 && !("key_enc" in fila), "guardarLlmKey devuelve la fila sin key_enc");
    db.setLlmKeyLimite(dueno, "claude", 2);
    const usos = [db.consumirUsoLlmKey(fila.id, "2026-01-01"), db.consumirUsoLlmKey(fila.id, "2026-01-01"),
      db.consumirUsoLlmKey(fila.id, "2026-01-01")];
    chequear(usos[0] && usos[1] && !usos[2], "el límite diario corta en la tercera pregunta");
    chequear(db.consumirUsoLlmKey(fila.id, "2026-01-02"), "al día siguiente el contador arranca de cero");

    db.compartirLlmKey(fila.id, grupoKey);
    const deGrupo = llm.keysDeGrupo(grupoKey);
    chequear(deGrupo.some((k) => k.id === -fila.id), "la key compartida aparece en el grupo con id negativo");
    chequear(llm.infoConectado(-fila.id) !== null, "infoConectado encuentra la key");

    db.borrarLlmKey(dueno, "claude");
    chequear(llm.infoConectado(-fila.id) === null, "borrada la key, infoConectado da null");
    chequear(db.getLlmKeysDeGrupo(grupoKey).length === 0, "borrada la key, el grupo ya no la tiene");
  } catch (e) {
    chequear(false, `test de keys en la base: ${e.message}`);
  } finally {
    db.borrarLlmKey(dueno, "claude");
  }

  await simulate("/mbot llm api add claude sk-ant-api03-FAKEFAKEFAKEFAKE", true, false, "rotala");
  chequear(live.esRespuestaLLM(P.formatearRespuesta("Hola", "claude-haiku-5-5", "Sora")),
    "la firma con un modelo de Claude se sigue reconociendo como respuesta del LLM");
  const tapado = llmApi.taparKeys("/mbot llm api add claude sk-ant-api03-SECRETO_123 claude-haiku-5-5");
  chequear(!tapado.includes("SECRETO") && tapado.includes("claude-haiku-5-5"), "taparKeys saca la key de lo que se loguea");

  console.log("\n--- Test 16: Herramientas de Claude ---");
  const tools = require("./src/bot/tools");
  const nombresTools = tools.DEFINICIONES.map((d) => d.name);
  chequear(!nombresTools.some((n) => /pizarra|precio|carry|alerta/.test(n)),
    "no quedan herramientas de granos");
  const inventada = await tools.paraMensaje({}, null, { privado: true }).ejecutar("consultar_pizarra", {});
  chequear(inventada.error, "una herramienta que no existe devuelve error");
  const doc = await tools.paraMensaje({}, null).ejecutar("leer_doc", { tema: "../../.env" });
  chequear(doc.error, "leer_doc no sale de docs/ai");
  chequear(tools.TEMAS.length >= 2, `hay docs para el modelo (${tools.TEMAS.join(", ")})`);

  // El loop de herramientas con la API simulada: no sale nada a la red.
  const K = require("@anthropic-ai/sdk").default || require("@anthropic-ai/sdk");
  const createOriginal = K.Messages.prototype.create;
  const pedidos = [];
  let respuestas = [];
  K.Messages.prototype.create = async function (params) {
    pedidos.push(JSON.parse(JSON.stringify(params)));
    return respuestas.shift() || { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t9", name: "consultar_pizarra", input: {} }] };
  };
  const herramientas = {
    definiciones: tools.paraMensaje({}, null, { privado: false }).definiciones,
    ejecutar: async () => ({ error: false, texto: "Soja $ 335.400 sk-ant-api03-SECRETO_TOOL" }),
  };
  const cfg = { provider: "claude", model: "claude-haiku-4-5", key: "sk-ant-fake" };
  try {
    respuestas = [
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "consultar_pizarra", input: {} }] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "La soja está en $ 335.400." }] },
    ];
    const texto = await llmApi.preguntar(cfg, [{ role: "system", content: "s" }, { role: "user", content: "¿soja?" }], herramientas);
    const resultado = pedidos[1]?.messages.at(-1)?.content?.[0];
    chequear(texto === "La soja está en $ 335.400.", "la respuesta final es el texto después de usar la herramienta");
    chequear(resultado?.type === "tool_result" && resultado.tool_use_id === "t1", "el resultado vuelve como tool_result");
    chequear(!JSON.stringify(pedidos).includes("SECRETO_TOOL"), "una key en el resultado de una herramienta no llega al modelo");
    // Caché del loop: cada vuelta marca su último bloque, sin pasarse de 2
    // marcas (archivos + cola).
    const marcas = (p) => (JSON.stringify(p.messages).match(/"cache_control"/g) || []).length;
    const ultimoBloque = (p) => [].concat(p.messages.at(-1).content).at(-1);
    chequear(pedidos.length === 2 && pedidos.every((p) => ultimoBloque(p)?.cache_control?.type === "ephemeral" && marcas(p) <= 2),
      "en cada vuelta el final de la charla va con caché, como mucho 2 marcas");

    pedidos.length = 0;
    respuestas = [];
    await llmApi.preguntar(cfg, [{ role: "user", content: "loop" }], herramientas);
    chequear(pedidos.length === 5 && pedidos[4].tool_choice?.type === "none", "como mucho 5 vueltas, la última sin herramientas");

    pedidos.length = 0;
    respuestas = [{ stop_reason: "end_turn", content: [{ type: "text", text: "hola" }] }];
    await llmApi.preguntar(cfg, [{ role: "user", content: "sin tools" }]);
    chequear(!pedidos[0].tools, "sin herramientas no se mandan tools");
    chequear(!pedidos[0].output_config && pedidos[0].max_tokens === 1024, "a un modelo que no piensa no se le manda effort");

    pedidos.length = 0;
    respuestas = [{ stop_reason: "max_tokens", content: [{ type: "thinking", thinking: "" }] }];
    let cortada = null;
    try { await llmApi.preguntar({ ...cfg, model: "claude-opus-5-5" }, [{ role: "user", content: "piensa" }]); } catch (e) { cortada = e.message; }
    chequear(pedidos[0].output_config?.effort === "low" && pedidos[0].max_tokens === 4096 && cortada === "error",
      "un 5.x va con effort bajo y lugar para pensar; si se queda sin texto, error en vez de \"…\"");

    pedidos.length = 0;
    respuestas = [
      { stop_reason: "pause_turn", content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "x" } }] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Según la web, sí." }] },
    ];
    const conWeb = await llmApi.preguntar(cfg, [{ role: "user", content: "buscá" }], { ...herramientas, web: true });
    chequear(pedidos[0].tools.some((t) => t.type === "web_search_20250305") && conWeb === "Según la web, sí.",
      "por privado va la búsqueda web y una pausa de la búsqueda se retoma");
    pedidos.length = 0;
    respuestas = [{ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] }];
    await llmApi.preguntar(cfg, [{ role: "user", content: "grupo" }], herramientas);
    chequear(!pedidos[0].tools.some((t) => t.type?.startsWith("web_search")), "en grupos no hay búsqueda web");

    pedidos.length = 0;
    respuestas = [{ stop_reason: "end_turn", content: [{ type: "text", text: "Es un recibo." }] }];
    await llmApi.preguntar(cfg, [{ role: "user", content: "¿qué es esto?" }], null, [
      { tipo: "pdf", mime: "application/pdf", data: "JVBERi0=", nombre: "recibo.pdf" },
      { tipo: "pdf", mime: "application/pdf", data: "JVBERi0=", nombre: "factura.pdf" },
    ]);
    const primerTurno = pedidos[0].messages[0].content;
    // El último turno puede ir como string o como bloque de texto con caché.
    const ultimoTurno = pedidos[0].messages.at(-1).content;
    chequear(primerTurno.filter((b) => b.type === "document").length === 2 && primerTurno[1].cache_control?.type === "ephemeral" &&
      (typeof ultimoTurno === "string" ? ultimoTurno : ultimoTurno.at(-1)?.text) === "¿qué es esto?",
      "varios PDF le llegan a Claude como documentos de la charla, con caché");

    // Un 400 con búsqueda web: puede estar apagada en la organización, así
    // que se reintenta una vez sin ella.
    pedidos.length = 0;
    let fallo400 = true;
    K.Messages.prototype.create = async function (params) {
      pedidos.push(JSON.parse(JSON.stringify(params)));
      if (fallo400) { fallo400 = false; throw new K.BadRequestError(400, {}, "x", new Headers()); }
      return { stop_reason: "end_turn", content: [{ type: "text", text: "Sin web, pero contesto." }] };
    };
    const sinWeb = await llmApi.preguntar(cfg, [{ role: "user", content: "buscá" }], { ...herramientas, web: true });
    chequear(sinWeb === "Sin web, pero contesto." && pedidos.length === 2 &&
      pedidos[0].tools.some((t) => t.type?.startsWith("web_search")) && !pedidos[1].tools?.some((t) => t.type?.startsWith("web_search")),
      "un 400 con búsqueda web se reintenta sin ella");
  } finally {
    K.Messages.prototype.create = createOriginal;
  }

  console.log("\n--- Test 17: Recordatorios y memoria ---");
  const ahora = Date.now();
  // "YYYY-MM-DDTHH:MM" en hora de Argentina (UTC-3 fijo).
  const enArg = (ts) => new Date(ts - 3 * 3600000).toISOString().slice(0, 16);
  const DIA = 86400000;
  chequear(typeof tools.parsearCuando(enArg(ahora + 2 * DIA), ahora) === "number", "parsearCuando: fecha futura válida");
  chequear(tools.parsearCuando("2020-01-01T10:00", ahora) === null, "parsearCuando: fecha pasada → null");
  chequear(tools.parsearCuando("mañana", ahora) === null, "parsearCuando: texto libre → null");
  chequear(tools.parsearCuando(enArg(ahora + 400 * DIA), ahora) === null, "parsearCuando: más de un año → null");
  chequear(tools.parsearCuando("2026-02-30T10:00", ahora) === null, "parsearCuando: fecha inexistente → null");

  // Todo lo de prueba se borra en el finally, pase lo que pase.
  const chatT = "test-fase3@g.us";
  // privado: true porque "yo" solo se usa por privado (abajo, la versión de grupo).
  const ctx1 = { groupId: chatT, clave: "test-yo-1", wid: "5491100000001@c.us", privado: true };
  const ctx2 = { groupId: chatT, clave: "test-yo-2", wid: "5491100000002@c.us", privado: true };
  const t1 = tools.paraMensaje({}, null, ctx1);
  const t2 = tools.paraMensaje({}, null, ctx2);
  const gHist = "test-fase3-hist@g.us";
  const ctxGrupo = { ...ctx1, privado: false };
  const ctxDm = { groupId: "5491100000001@c.us", clave: ctx1.clave, wid: ctx1.wid, privado: true };
  try {
    // En grupos, "yo" no existe: un miembro podría inyectarle al modelo que
    // vuelque o borre la memoria personal de otro en el grupo.
    const tg = tools.paraMensaje({}, null, ctxGrupo);
    const alcances = tg.definiciones.map((d) => d.input_schema?.properties?.alcance?.enum).filter(Boolean);
    chequear(alcances.length > 0 && alcances.every((e) => !e.includes("yo")), "en grupos las herramientas no ofrecen \"yo\"");
    chequear((await tg.ejecutar("memoria_leer", { alcance: "yo", coleccion: "notas" })).error,
      "en grupos, memoria_leer con \"yo\" da error");
    const conLink = { texto: "mirá https://ejemplo.com", cuando: enArg(ahora + DIA), repetir: "no" };
    chequear((await tg.ejecutar("crear_recordatorio", conLink)).error && db.getRecordatoriosDe(chatT, ctx1.clave).length === 0,
      "en grupos, un recordatorio con link se rechaza");
    chequear(!(await tools.paraMensaje({}, null, ctxDm).ejecutar("crear_recordatorio", conLink)).error &&
      db.getRecordatoriosDe(ctxDm.groupId, ctxDm.clave).length === 1,
      "por privado, el mismo recordatorio con link se acepta");

    const creado = await t1.ejecutar("crear_recordatorio", { texto: "regar las plantas", cuando: enArg(ahora + DIA), repetir: "no" });
    const propios = db.getRecordatoriosDe(chatT, ctx1.clave);
    chequear(!creado.error && propios.length === 1, "crear_recordatorio lo crea");
    const id = propios[0]?.id;
    chequear((await t1.ejecutar("listar_recordatorios", {})).texto.includes("regar las plantas"), "listar_recordatorios lo muestra");
    chequear(!(await t2.ejecutar("listar_recordatorios", {})).texto.includes("regar las plantas"), "otra persona no lo lista");
    await t2.ejecutar("borrar_recordatorio", { id });
    chequear(db.getRecordatoriosDe(chatT, ctx1.clave).length === 1, "otra persona no lo puede borrar");
    await t1.ejecutar("borrar_recordatorio", { id });
    chequear(db.getRecordatoriosDe(chatT, ctx1.clave).length === 0, "el dueño lo borra");

    await t1.ejecutar("memoria_guardar", { alcance: "yo", coleccion: "notas", clave: "color", valor: "verde-secreto" });
    chequear(!(await t2.ejecutar("memoria_leer", { alcance: "yo", coleccion: "notas" })).texto.includes("verde-secreto"),
      "lo guardado con \"yo\" no lo ve otra persona");
    chequear((await t1.ejecutar("memoria_leer", { alcance: "yo", coleccion: "notas" })).texto.includes("verde-secreto"),
      "lo guardado con \"yo\" lo ve su dueño");
    await t1.ejecutar("memoria_guardar", { alcance: "grupo", coleccion: "compras", clave: "pan", valor: "dos kilos" });
    chequear((await t1.ejecutar("memoria_leer", { alcance: "grupo", coleccion: "compras" })).texto.includes("dos kilos") &&
      (await t2.ejecutar("memoria_leer", { alcance: "grupo", coleccion: "compras" })).texto.includes("dos kilos"),
      "lo del grupo lo ven las dos personas");
    const malas = await Promise.all(["../x", "a;DROP"].map((coleccion) =>
      t1.ejecutar("memoria_guardar", { alcance: "grupo", coleccion, clave: "k", valor: "v" })));
    chequear(malas.every((m) => m.error), "colecciones con caracteres raros se rechazan");
    // 2100 "ñ" son 4200 bytes: pasa el tope de caracteres pero no el de bytes.
    chequear((await t1.ejecutar("memoria_guardar", { alcance: "grupo", coleccion: "compras", clave: "largo", valor: "ñ".repeat(2100) })).error,
      "un valor de más de 4096 bytes se rechaza");

    const enviados = [];
    const mockClient = { sendMessage: async (chatId, texto, opciones) => { enviados.push({ chatId, texto, opciones }); } };
    db.crearRecordatorio(chatT, ctx1.clave, ctx1.wid, "tomar agua", ahora - 60000, null);
    db.crearRecordatorio(chatT, ctx2.clave, ctx2.wid, "sacar la basura", ahora - 60000, "diaria");
    // Solo los de prueba: si la base local tiene recordatorios reales vencidos,
    // el test no los "manda" al mock ni los borra.
    const vencidosOriginal = db.getRecordatoriosVencidos;
    db.getRecordatoriosVencidos = (ts) => vencidosOriginal(ts).filter((r) => r.chat_id === chatT);
    try { await live.enviarRecordatorios(mockClient); } finally { db.getRecordatoriosVencidos = vencidosOriginal; }
    const aviso = enviados.find((e) => e.chatId === chatT && e.texto.includes("tomar agua"));
    chequear(aviso && aviso.texto.includes("@5491100000001") && aviso.opciones?.mentions?.includes(ctx1.wid),
      "el recordatorio vencido llega con @ y mentions");
    chequear(db.getRecordatoriosDe(chatT, ctx1.clave).length === 0, "uno sin repetición se borra después de avisar");
    const diario = db.getRecordatoriosDe(chatT, ctx2.clave);
    chequear(diario.length === 1 && diario[0].proxima_ts > Date.now(), "uno diario queda reprogramado en el futuro");

    // El historial vive en la DB: sobrevive a recargar el módulo.
    live._memoria.recordar(gHist, 7, "¿quedó guardado?", "sí");
    delete require.cache[require.resolve("./src/bot/live")];
    const liveRecargado = require("./src/bot/live");
    chequear(liveRecargado._memoria.recuerdos(gHist, 7).length === 1, "el historial sobrevive a recargar live.js");
  } catch (e) {
    chequear(false, `test de recordatorios y memoria: ${e.message}`);
  } finally {
    for (const r of db.getRecordatoriosDe(ctxDm.groupId, ctxDm.clave)) db.borrarRecordatorioPorId(r.id);
    for (const c of [ctx1, ctx2]) {
      for (const r of db.getRecordatoriosDe(chatT, c.clave)) db.borrarRecordatorioPorId(r.id);
      for (const { coleccion } of db.getColecciones("user", c.clave)) db.borrarMemoria("user", c.clave, coleccion, null);
    }
    for (const { coleccion } of db.getColecciones("group", chatT)) db.borrarMemoria("group", chatT, coleccion, null);
    db.borrarCharla(gHist);
  }

  console.log("\n--- Test 18: Live en un grupo con key, de punta a punta ---");
  // Del mensaje de WhatsApp a la respuesta, con la API de Anthropic simulada:
  // key compartida, live prendido y un PDF adjunto.
  const K18 = require("@anthropic-ai/sdk").default || require("@anthropic-ai/sdk");
  const create18 = K18.Messages.prototype.create;
  const pedidos18 = [];
  let falla18 = false;
  K18.Messages.prototype.create = async function (params) {
    pedidos18.push(params);
    if (falla18) throw new K18.BadRequestError(400, {}, "x", new Headers());
    return { stop_reason: "end_turn", content: [{ type: "text", text: "Hola desde Claude." }] };
  };
  const archivos = require("./src/media/archivos");
  const g18 = "e2e-test@g.us";
  const dueno18 = "5491100000077";
  let fila18 = null;
  try {
    fila18 = db.guardarLlmKey(dueno18, null, "Dueño", "claude", "claude-haiku-5-5", llmApi.cifrar("sk-ant-fake"), "sk-ant-…fake");
    db.compartirLlmKey(fila18.id, g18);
    db.setGroupLive(g18, -fila18.id, "test");
    const msg18 = {
      from: g18, author: `${dueno18}@c.us`, fromMe: false, body: "@MotiBot mirá este pdf",
      hasMedia: true, type: "document", hasQuotedMsg: false, id: { _serialized: "e2e-1" }, _data: { notifyName: "Tester" },
      downloadMedia: async () => ({ mimetype: "application/pdf", data: "JVBERi0=", filename: "doc.pdf" }),
      getContact: async () => ({ pushname: "Tester", number: dueno18 }),
    };
    const client18 = { getContactLidAndPhone: async () => [{ pn: `${dueno18}@c.us` }], pupPage: { evaluate: async () => null } };
    const pedido18 = live.preguntaDelMensaje(msg18, esBot);
    const r18 = pedido18 && await live.responder(msg18, client18, pedido18);
    chequear(typeof r18 === "string" && r18.startsWith("Hola desde Claude.") && live.esRespuestaLLM(r18),
      `el live de un grupo contesta con la key compartida (${String(r18).split("\n")[0]})`);
    chequear(pedidos18[0]?.messages[0]?.content?.some?.((b) => b.type === "document"), "y Claude recibe el PDF");
    chequear(pedidos18[0] && !pedidos18[0].tools?.some((t) => t.type?.startsWith("web_search")), "en grupo no va la búsqueda web");

    // Otro autor en cada pregunta, para no chocar con la espera entre preguntas.
    const texto18 = (n, body) => ({
      from: g18, author: `54911000000${n}@c.us`, fromMe: false, body, type: "chat",
      hasMedia: false, hasQuotedMsg: false, id: { _serialized: `e2e-${n}` }, _data: { notifyName: "Otro" },
      getContact: async () => ({ pushname: "Otro", number: `54911000000${n}` }),
    });

    // Anthropic rechaza el pedido (archivo muy grande, demasiadas páginas):
    // se avisa y los archivos salen de la charla, para no fallar siempre.
    falla18 = true;
    const malo = texto18(81, "@MotiBot y ahora?");
    const rMalo = await live.responder(malo, client18, live.preguntaDelMensaje(malo, esBot));
    falla18 = false;
    chequear(String(rMalo).includes("No pude procesar algún archivo") && archivos.delContexto(g18, -fila18.id).length === 0,
      `un "pedido inválido" avisa y vacía los archivos de la charla (${String(rMalo).split("\n")[0]})`);

    // El dueño de la key se fue del grupo: se deja de usar su key.
    const sinDueno = { ...client18, pupPage: { evaluate: async () => [
      { id: { _serialized: "5491100000082@c.us", user: "5491100000082" }, lid: null, pn: "5491100000082@c.us" },
    ] } };
    const ido = texto18(82, "@MotiBot hola");
    const rIdo = await live.responder(ido, sinDueno, live.preguntaDelMensaje(ido, esBot));
    chequear(String(rIdo).includes("ya no está en el grupo") && db.getLlmKeysDeGrupo(g18).length === 0,
      "si el dueño ya no está en el grupo, su key deja de compartirse");
  } catch (e) {
    chequear(false, `live en grupo: ${e.message}`);
  } finally {
    K18.Messages.prototype.create = create18;
    db.borrarGroupLive(g18);
    if (fila18) db.borrarLlmKey(dueno18, "claude");
    live._memoria.olvidar(g18);
  }

  console.log("\n--- Test 19: Archivos ---");
  // El tipo y el tamaño se miran antes de bajar: un ZIP o un PDF gigante no
  // llegan a ocupar memoria.
  let bajadas = 0;
  const spy = async () => { bajadas++; return { mimetype: "application/zip", data: "UEsDBA==" }; };
  const zip = await archivos.leer({ _data: { mimetype: "application/zip", size: 10 }, downloadMedia: spy });
  const pdfGigante = await archivos.leer({ _data: { mimetype: "application/pdf", size: 500 * 1024 * 1024 }, downloadMedia: spy });
  chequear(zip.error && pdfGigante.error && bajadas === 0, "un tipo no soportado o un archivo enorme se rechazan sin bajarlos");

  const g19 = "archivos-test@g.us";
  try {
    const grande = (nombre) => ({ tipo: "texto", mime: "text/plain", texto: "x", nombre, bytes: Math.floor(archivos.LIMITE.bytesPorCharla * 0.6) });
    archivos.sumarAlContexto(g19, -1, [grande("viejo")]);
    const quedan = archivos.sumarAlContexto(g19, -1, [grande("nuevo")]);
    chequear(quedan.length === 1 && quedan[0].nombre === "nuevo", "pasado el tope de bytes por charla, se descarta el más viejo");
  } finally {
    archivos.olvidar(g19);
  }

  // Un grupo con Ollama: los archivos sueltos y citados se ignoran (solo los
  // lee Claude), así que un texto común después de un PDF suelto se contesta.
  console.log("\n--- Test 19b: Ollama en grupo ignora archivos sueltos ---");
  const g19b = "ollama-test@g.us";
  const autor19b = "5491100000090@c.us";
  const infoOriginal = llm.infoConectado;
  const preguntarOriginal = llm.preguntar;
  let preguntoOllama = false;
  try {
    llm.infoConectado = (id) => (id === 4242 ? { id: 4242, kind: "agent", model: "llama3.1", owner_name: "Pepe", version: 1 } : infoOriginal(id));
    llm.preguntar = async () => { preguntoOllama = true; return "hola desde Ollama"; };
    db.setGroupLive(g19b, 4242, "test");
    archivos.registrar({ from: g19b, author: autor19b, fromMe: false, hasMedia: true, type: "document", id: { _serialized: "suelto-1" } }, g19b);
    const msg19b = {
      from: g19b, author: autor19b, fromMe: false, body: "@MotiBot hola", type: "chat", hasMedia: false, hasQuotedMsg: false,
      id: { _serialized: "ollama-1" }, _data: { notifyName: "Tester" }, getContact: async () => ({ pushname: "Tester", number: "5491100000090" }),
    };
    const p19b = live.preguntaDelMensaje(msg19b, esBot);
    chequear(p19b?.archivo === false, "un texto común no es pregunta con archivo");
    const r19b = p19b && await live.responder(msg19b, { getContactLidAndPhone: async () => [], pupPage: { evaluate: async () => null } }, p19b);
    chequear(preguntoOllama && String(r19b).startsWith("hola desde Ollama"), `no se rechaza por un archivo suelto previo (${String(r19b).split("\n")[0]})`);
  } catch (e) {
    chequear(false, `ollama en grupo: ${e.message}`);
  } finally {
    llm.infoConectado = infoOriginal;
    llm.preguntar = preguntarOriginal;
    db.borrarGroupLive(g19b);
    live._memoria.olvidar(g19b);
  }

  console.log("\n--- Test 26: Gestión solo para el super admin, por privado ---");
  const tools26 = require("./src/bot/tools");
  const nombresAdmin = tools26.DEFINICIONES_ADMIN.map((d) => d.name);
  const tieneAdmin = (defs) => defs.some((d) => nombresAdmin.includes(d.name));
  chequear(!tools26.TEMAS.some((t) => tools26.TEMAS_ADMIN.includes(t)), "los docs de gestión no están entre los públicos");
  const ctxBase = { groupId: "g26@g.us", clave: "x26", wid: "x26@c.us" };
  chequear(tieneAdmin(tools26.paraMensaje({}, null, { ...ctxBase, privado: true, admin: true }).definiciones),
    "el super admin por privado ve las herramientas de gestión");
  chequear(!tieneAdmin(tools26.paraMensaje({}, null, { ...ctxBase, privado: true, admin: false }).definiciones) &&
    !tieneAdmin(tools26.paraMensaje({}, null, { ...ctxBase, privado: false, admin: true }).definiciones) &&
    !tieneAdmin(tools26.paraMensaje({}, null, { ...ctxBase, privado: true }).definiciones),
    "ni otra persona por privado, ni el super admin en un grupo, ven las herramientas de gestión");
  // Aunque el modelo pida una herramienta que no se le ofreció, no se ejecuta.
  const intruso = tools26.paraMensaje({}, null, { ...ctxBase, privado: true, admin: false });
  const rFin = await intruso.ejecutar("admin_grupos", {});
  const rDoc = await intruso.ejecutar("leer_doc_admin", { tema: tools26.TEMAS_ADMIN[0] });
  const rPub = await intruso.ejecutar("leer_doc", { tema: tools26.TEMAS_ADMIN[0] });
  chequear(rFin.error && rDoc.error && rPub.error, "sin ser admin, las herramientas y los docs de gestión se rechazan");
  const duenoTools = tools26.paraMensaje({}, null, { ...ctxBase, privado: true, admin: true });
  const rTraversal = await duenoTools.ejecutar("leer_doc_admin", { tema: "../../.env" });
  chequear(rTraversal.error, "leer_doc_admin no sale de docs/ai-admin");

  // Acciones de gestión: corren el comando real de /admin, con huecos validados.
  const ca = tools26.comandoAdmin;
  chequear(ca("admin_grupos") === "/admin groups" &&
    ca("admin_decir", { grupo: 2, texto: "Hola a todos" }) === "/admin say 2 Hola a todos",
    "las acciones de gestión arman el comando de /admin que escribiría el dueño");
  chequear(ca("admin_decir", { grupo: 0, texto: "hola" }) === null && ca("admin_decir", { grupo: 1000, texto: "hola" }) === null &&
    ca("admin_decir", { grupo: "1; /admin leave 1", texto: "hola" }) === null && ca("admin_decir", { grupo: 1, texto: "/mbot stop" }) === null &&
    ca("admin_decir", { grupo: 1, texto: "@MotiBot stop" }) === null && ca("admin_decir", { grupo: 1, texto: "x".repeat(501) }) === null &&
    ca("admin_decir", { grupo: 1, texto: "mirá sk-ant-api03-ABCDEFGHIJKLMNOP" }) === null && ca("admin_leave", { grupo: 1 }) === null,
    "el modelo no puede colar otro comando, un texto que sea comando ni una key");
  chequear(ca("admin_decir", { grupo: 1, texto: "entren a https://ejemplo.com" }) === null &&
    ca("admin_decir", { grupo: 1, texto: "miren www.ejemplo.com" }) === null, "admin_decir no acepta links");

  // Turno con contenido de afuera (archivos o web): admin_decir no va.
  const ofrece = (h, n) => h.definiciones.some((d) => d.name === n);
  const conArch = tools26.paraMensaje({}, null, { ...ctxBase, privado: true, admin: true, conAdjuntos: true });
  chequear(!ofrece(conArch, "admin_decir") && ofrece(conArch, "admin_grupos") && ofrece(conArch, "leer_doc_admin") &&
    (await conArch.ejecutar("admin_decir", { grupo: 1, texto: "hola" })).error,
    "con archivos en el turno no se ofrece ni se ejecuta admin_decir (las de lectura sí)");
  const trasWeb = tools26.paraMensaje({}, null, { ...ctxBase, privado: true, admin: true });
  const listaWeb = trasWeb.trasWeb([...trasWeb.definiciones, { type: "web_search_20250305", name: "web_search" }]);
  chequear(ofrece(trasWeb, "admin_decir") && !listaWeb.some((t) => t.name === "admin_decir") && listaWeb.some((t) => t.name === "web_search") &&
    (await trasWeb.ejecutar("admin_decir", { grupo: 1, texto: "hola" })).error,
    "después de buscar en la web, admin_decir sale de la lista y se rechaza");
  chequear(tools26.paraMensaje({}, null, { ...ctxBase, privado: true }).web === true &&
    tools26.paraMensaje({}, null, { ...ctxBase, privado: false }).web === false, "búsqueda web solo por privado");

  // Archivo de un mensaje citado: en grupos, solo el de quien pregunta.
  const yo = { phone: "5491100000001", lid: "111" };
  chequear(!tools26.aceptaArchivoCitado(false, yo, { phone: "5491100000002", lid: "222" }) &&
    !tools26.aceptaArchivoCitado(false, yo, { phone: null, lid: null }) &&
    tools26.aceptaArchivoCitado(false, yo, { phone: null, lid: "111" }) &&
    tools26.aceptaArchivoCitado(false, { phone: "5491100000001", lid: null }, { phone: "5491100000001", lid: "111" }),
    "en grupos, el archivo citado de otra persona no entra; el propio sí (por teléfono o por lid)");
  chequear(tools26.aceptaArchivoCitado(true, yo, { phone: "5491100000002", lid: null }), "por privado, cualquier archivo citado entra");
  const mandados26 = [];
  const cliente26 = { sendMessage: async (id, t) => { mandados26.push({ id, t }); } };
  const gDecir = `decir-test-${Date.now()}@g.us`;
  db.addGroup(gDecir, "Grupo para decir");
  const nDecir = db.getAllGroups().findIndex((g) => g.group_id === gDecir) + 1;
  const respuestas26 = [];
  const msgAdmin26 = { from: `${ADMIN_TEST}@c.us`, fromMe: false, body: "x", type: "chat", id: { _serialized: "t26-say" },
    getContact: async () => ({ pushname: "T", number: ADMIN_TEST }), reply: async (t) => { respuestas26.push(t); } };
  const rIntruso = await tools26.paraMensaje(msgAdmin26, cliente26, { ...ctxBase, privado: true, admin: false })
    .ejecutar("admin_decir", { grupo: nDecir, texto: "no debería salir" });
  chequear(rIntruso.error && mandados26.length === 0, "sin ser admin, admin_decir no manda nada");
  const rDecir = await tools26.paraMensaje(msgAdmin26, cliente26, { ...ctxBase, privado: true, admin: true })
    .ejecutar("admin_decir", { grupo: nDecir, texto: "Buen día familia" });
  chequear(!rDecir.error && mandados26.length === 1 && mandados26[0].id === gDecir && mandados26[0].t === "Buen día familia" &&
    /Enviado/.test(rDecir.texto), "admin_decir manda el texto al grupo por el comando /admin say");
  // El comando vuelve a chequear el permiso: otro número por privado no puede, aunque la herramienta se ejecute.
  const msgOtro26 = { ...msgAdmin26, from: "5491100000556@c.us", getContact: async () => ({ pushname: "O", number: "5491100000556" }) };
  mandados26.length = 0;
  await tools26.paraMensaje(msgOtro26, cliente26, { ...ctxBase, privado: true, admin: true })
    .ejecutar("admin_decir", { grupo: nDecir, texto: "tampoco" });
  chequear(mandados26.length === 0, "aunque la herramienta se ejecutara, /admin say rechaza a quien no es super admin");
  // Un /admin say que empieza con "/" volvería por message_create como comando del bot.
  mandados26.length = 0; respuestas26.length = 0;
  await require("./src/bot/commands").handleCommand({ ...msgAdmin26, body: `/admin say ${nDecir} /mbot stop`, client: cliente26 }, cliente26);
  chequear(mandados26.length === 0 && respuestas26.some((r) => /no puede empezar/.test(r)),
    "/admin say no manda textos que empiezan con / (el bot los ejecutaría)");

  // En el loop: el modelo busca en la web y después pide admin_decir.
  const KWeb = require("@anthropic-ai/sdk").default || require("@anthropic-ai/sdk");
  const createWeb = KWeb.Messages.prototype.create;
  const pedidosWeb = [];
  const respWeb = [
    { stop_reason: "pause_turn", content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "x" } }] },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "admin_decir", input: { grupo: nDecir, texto: "lo de la web" } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "listo" }] },
  ];
  KWeb.Messages.prototype.create = async function (params) {
    pedidosWeb.push(JSON.parse(JSON.stringify(params)));
    return respWeb.shift();
  };
  mandados26.length = 0;
  try {
    const hWeb = tools26.paraMensaje(msgAdmin26, cliente26, { ...ctxBase, privado: true, admin: true });
    await llmApi.preguntar({ provider: "claude", model: "claude-haiku-4-5", key: "sk-ant-fake" }, [{ role: "user", content: "buscá y mandá" }], hWeb);
    const decirEn = (p) => (p?.tools || []).some((t) => t.name === "admin_decir");
    const resultadoWeb = pedidosWeb[2]?.messages.at(-1)?.content?.[0];
    chequear(decirEn(pedidosWeb[0]) && !decirEn(pedidosWeb[1]) && !decirEn(pedidosWeb[2]) && resultadoWeb?.is_error === true &&
      mandados26.length === 0, "en el loop, tras web_search admin_decir sale de la lista y no manda nada");
  } finally {
    KWeb.Messages.prototype.create = createWeb;
  }
  db.deleteGroupCompleto(gDecir);

  // De punta a punta por privado: el prompt y las herramientas de gestión solo van al super admin.
  const K26 = require("@anthropic-ai/sdk").default || require("@anthropic-ai/sdk");
  const create26 = K26.Messages.prototype.create;
  const pedidos26 = [];
  K26.Messages.prototype.create = async function (params) {
    pedidos26.push(params);
    return { stop_reason: "end_turn", content: [{ type: "text", text: "Hola." }], usage: { input_tokens: 100, output_tokens: 10 } };
  };
  const otro26 = "5491100000556";
  try {
    for (const n of [ADMIN_TEST, otro26]) db.guardarLlmKey(n, null, "T", "claude", "claude-haiku-5-5", llmApi.cifrar("sk-ant-fake"), "sk-ant-…fake");
    const preguntarDM = async (n) => {
      const m = { from: `${n}@c.us`, fromMe: false, body: "hola", type: "chat", hasMedia: false, hasQuotedMsg: false,
        id: { _serialized: `t26-${n}` }, _data: { notifyName: "T" }, getContact: async () => ({ pushname: "T", number: n }) };
      const cl = { getContactLidAndPhone: async () => [] };
      return live.responder(m, cl, live.preguntaDelMensaje(m, esBot));
    };
    await preguntarDM(ADMIN_TEST);
    await preguntarDM(otro26);
    const pAdmin = pedidos26[0], pOtro = pedidos26[1];
    chequear(pAdmin && String(pAdmin.system).includes("dueño y operador") && tieneAdmin(pAdmin.tools || []),
      "al super admin por privado le llega el prompt y las herramientas de gestión");
    chequear(pOtro && !String(pOtro.system).includes("dueño y operador") && !tieneAdmin(pOtro.tools || []),
      "a cualquier otra persona por privado no le llega nada de gestión");
  } finally {
    K26.Messages.prototype.create = create26;
    for (const n of [ADMIN_TEST, otro26]) { try { db.borrarLlmKey(n, "claude"); } catch { /* sigue */ } live._memoria.olvidar(`${n}@c.us`); }
  }

  // El super admin se reconoce aunque getContact() no traiga el número de su @lid.
  const cmd26 = require("./src/bot/commands");
  const lidAdmin = { from: "888000111222333@lid", fromMe: false, getContact: async () => { throw new Error("sin contacto"); },
    client: { getContactLidAndPhone: async () => [{ pn: `${ADMIN_TEST}@c.us` }] } };
  const lidOtro = { from: "888000111222444@lid", fromMe: false, getContact: async () => ({ number: undefined }),
    client: { getContactLidAndPhone: async () => [{ pn: "5491100000556@c.us" }] } };
  const lidSinNada = { from: "888000111222555@lid", fromMe: false, getContact: async () => { throw new Error("x"); }, client: {} };
  chequear(await cmd26.esSuperAdmin(lidAdmin) === true, "el super admin se reconoce por su @lid aunque getContact() falle");
  // "/mbot use custom" usaba el id crudo: desde un @lid, el super admin no
  // tenía la activación inmediata.
  const usarCustom = async (m) => {
    db.addGroup(m.from, "Chat de prueba");
    const r = [];
    await cmd26.handleCommand({ ...m, to: "x@c.us", body: "/mbot use custom", type: "chat", id: { _serialized: `custom-${m.from}` },
      reply: async (t) => { r.push(String(t)); } }, m.client);
    return r.join(" | ");
  };
  chequear(/Activación inmediata/.test(await usarCustom(lidAdmin)) && !/Activación inmediata/.test(await usarCustom(lidOtro)),
    "el super admin escrito desde un @lid activa la librería custom al instante; otro no");
  chequear(await cmd26.esSuperAdmin(lidOtro) === false && await cmd26.esSuperAdmin(lidSinNada) === false,
    "otro número, o un @lid que no se puede resolver, no es super admin");
  // WhatsApp nuevo: getContact().number trae los dígitos del lid, no el teléfono.
  const lidDigitos = { from: "888000111222666@lid", fromMe: false, getContact: async () => ({ number: "888000111222666" }),
    client: { getContactLidAndPhone: async () => [{ pn: `${ADMIN_TEST}@c.us` }] } };
  chequear(await cmd26.esSuperAdmin(lidDigitos) === true,
    "el super admin se reconoce aunque getContact().number devuelva los dígitos del lid");

  console.log("\n--- Test 29: Reacciones solo al listado ---");
  const sufijo29 = Date.now();
  const grupo29 = `${sufijo29}@g.us`;
  const idPoll29 = `true_${grupo29}_3EB0POLL${sufijo29}`;
  db.saveIdeaPoll(idPoll29, grupo29, {});
  let evaluaciones29 = 0;
  const cliente29 = { pupPage: { evaluate: async () => { evaluaciones29++; return []; } } };
  const reaccion29 = (msgId) => ({ msgId: { fromMe: true, remote: grupo29, id: msgId, _serialized: `true_${grupo29}_${msgId}` } });
  await require("./src/bot/commands").handleReaction(reaccion29(`3EB0OTRO${sufijo29}`), cliente29);
  chequear(evaluaciones29 === 0, "una reacción a un mensaje que no es el listado se ignora");
  await require("./src/bot/commands").handleReaction(reaccion29(`3EB0POLL${sufijo29}`), cliente29);
  chequear(evaluaciones29 > 0, "una reacción al listado sí sincroniza");
  db.deleteGroupCompleto(grupo29);
  console.log("\n--- Test 30: /mbot modelos y esfuerzo ---");
  chequear(llmApi.esfuerzoDe("claude-haiku-4-5", "high") === null && llmApi.esfuerzoDe("claude-opus-5-5", null) === "low" &&
    llmApi.esfuerzoDe("claude-haiku-5-5", null) === "low" && llmApi.esfuerzoDe("claude-sonnet-5-5", "medium") === "medium",
    "esfuerzoDe: Haiku 4.5 no lleva, sin elegir queda el de siempre, lo elegido se respeta");
  chequear(llmApi.maxTokens("claude-opus-5-5", "high") === 16000 && llmApi.maxTokens("claude-haiku-5-5", null) === 4096 &&
    llmApi.maxTokens("claude-haiku-4-5", "high") === 1024, "el tope de salida sube con el esfuerzo, y Haiku 4.5 no cambia");
  chequear(traducirComando("/mbot models 2 bajo") === "/mbot modelos 2 bajo", "/mbot models se traduce a /mbot modelos");

  const K30 = require("@anthropic-ai/sdk").default || require("@anthropic-ai/sdk");
  const create30 = K30.Messages.prototype.create;
  const retrieve30 = K30.Models.prototype.retrieve;
  const pedidos30 = [];
  K30.Messages.prototype.create = async function (params) {
    pedidos30.push(params);
    return { stop_reason: "end_turn", content: [{ type: "text", text: "Hola con esfuerzo." }], usage: { input_tokens: 100, output_tokens: 10 } };
  };
  K30.Models.prototype.retrieve = async function (id) { return { id }; };
  const privado30 = "5491100000777";
  const msgPrivado30 = () => {
    const m = { from: `${privado30}@c.us`, fromMe: false, respuesta: "" };
    m.reply = async (t) => { m.respuesta = t; };
    return m;
  };
  const cliente30 = { getContactLidAndPhone: async () => [] };
  let key30 = null;
  try {
    // El modelo es el de la key propia: en un grupo manda al privado.
    await simulate("/mbot modelos", true, false, "por privado");
    let m = msgPrivado30();
    await live.comandoModelos(m, cliente30, "");
    chequear(m.respuesta.includes("No tenés ninguna key"), "sin key, /mbot modelos dice cómo cargarla");

    key30 = db.guardarLlmKey(privado30, null, "Test", "claude", "claude-haiku-5-5", llmApi.cifrar("sk-ant-fake30"), "sk-ant-…ke30");
    for (const [arg, esperado] of [["9", "Elegí un número"], ["2 turbo", "bajo, medio o alto"], ["4", "Elegí un número"]]) {
      m = msgPrivado30();
      await live.comandoModelos(m, cliente30, arg);
      chequear(m.respuesta.includes(esperado), `/mbot modelos ${arg} se rechaza`);
    }
    chequear(db.getLlmKeyPorDueno(privado30, "claude").model === "claude-haiku-5-5", "con número, esfuerzo o modelo inválido no cambia nada");

    m = msgPrivado30();
    await live.comandoModelos(m, cliente30, "2 bajo");
    const k = db.getLlmKeyPorDueno(privado30, "claude");
    chequear(k.model === "claude-sonnet-5-5" && k.esfuerzo === "low" && m.respuesta.includes("tu key") && m.respuesta.includes("grupos"),
      "con key cambia la key y avisa que vale en sus grupos");
    m = msgPrivado30();
    await live.comandoModelos(m, cliente30, "");
    chequear(m.respuesta.includes("en uso* · esfuerzo: bajo") && !/US\$/.test(m.respuesta), "la lista marca el modelo en uso, sin precios");
    m = msgPrivado30();
    await live.comandoModelos(m, cliente30, "1 medio");
    chequear(db.getLlmKeyPorDueno(privado30, "claude").model === "claude-haiku-5-5" && db.getLlmKeyPorDueno(privado30, "claude").esfuerzo === "medium",
      "Haiku 5.5 acepta esfuerzo");
    db.setLlmKeyModelo(privado30, "claude", "claude-opus-5-5");
    chequear(db.getLlmKeyPorDueno(privado30, "claude").esfuerzo === "medium", "/mbot llm api modelo cambia el modelo y conserva el esfuerzo");

    pedidos30.length = 0;
    await llm.preguntar(-key30.id, [{ role: "user", content: "hola" }]);
    chequear(pedidos30[0]?.model === "claude-opus-5-5" && pedidos30[0]?.output_config?.effort === "medium" && pedidos30[0]?.max_tokens === 8192,
      "la key pregunta con su modelo y su esfuerzo");
  } catch (e) {
    chequear(false, `modelos: ${e.message}`);
  } finally {
    K30.Messages.prototype.create = create30;
    K30.Models.prototype.retrieve = retrieve30;
    if (key30) db.borrarLlmKey(privado30, "claude");
  }
}

// ─── MOTOR DE TESTS ───────────────────────────────────────────────────────────
async function runTests() {
  console.log("🧪 INICIANDO MASTER TEST SUITE (MODO CI/CD)...\n");

  try {
    db.addGroup("123456789@g.us", "Grupo de Test");

    console.log("--- Test 1: Intento de Inyección ---");
    await simulate('/new "<script>alert(1)</script>" - Hacker');

    console.log("\n--- Test 2: Frase demasiado larga ---");
    await simulate(`/new "${"A".repeat(350)}" - Autor`, false, false, "testamento");

    console.log("\n--- Test 3: Formato de hora (Reloj 24hs) ---");
    await simulate("/mbot clock 15", true, false, "ajustado");

    console.log("\n--- Test 4: Permisos de Admin ---");
    await simulate("/mbot clock 12:00", false, false, "Solo los administradores");

    console.log("\n--- Test 5: Cooldown de frase ---");
    await simulate("/mbot phrase", false);

    console.log("\n--- Test 6: Borrado vía Web API (Check Health) ---");
    const response = await fetch(`http://localhost:${process.env.PORT || 3001}/health`).catch(() => null);
    if (!response) console.log("⚠️ Servidor web no detectado localmente. Saltando...");

    console.log("\n--- Test 7: Muestreo Multi-API ---");
    const { getPhrase } = require("./src/bot/phrases");
    const p = await getPhrase("es");
    console.log(`✅ API Response: ${p.texto.slice(0, 30)}...`);

    console.log("\n--- Test 7b: El pool de frases no repite ---");
    await testPoolSinRepetir();

    console.log("\n--- Test 8: Comando Freq (Límites y DB) ---");
    await simulate("/mbot freq 7", true, false, "1 al 6");
    await simulate("/mbot freq 6", true, false, "Turbinas activadas");
    
    const settings = db.getGroupSettings("123456789@g.us");
    if (settings.frequency !== 6) { hasFailed = true; console.error("❌ Error DB: Freq no guardada."); }

    console.log("\n--- Test 9: Lógica Matemática de Frecuencia ---");
    const base = "09:00";
    const ok1 = shouldSendNow(base, 6, "09:00");
    const ok2 = shouldSendNow(base, 6, "13:00");
    const fail = shouldSendNow(base, 6, "10:00");

    console.log("\n--- Test 10: Enviar en cada intervalo exitosamente (Freq=6, Intervalo=240min) ---");
    const base10 = "09:00";
    const frequency10 = 6;
    const expectedTimes = ["09:00", "13:00", "17:00", "21:00", "01:00", "05:00"];
    
    let test10Passed = true;
    expectedTimes.forEach(time => {
      const result = shouldSendNow(base10, frequency10, time);
      if (!result) {
        console.error(`❌ Falló: debería disparar en ${time}`);
        test10Passed = false;
      } else {
        console.log(`✅ Disparo exitoso en ${time}`);
      }
    });
    
    const shouldNotFire = ["10:00", "12:00", "14:00", "16:00"];
    shouldNotFire.forEach(time => {
      const result = shouldSendNow(base10, frequency10, time);
      if (result) {
        console.error(`❌ Falló: NO debería disparar en ${time}`);
        test10Passed = false;
      } else {
        console.log(`✅ No dispara en ${time} (correcto)`);
      }
    });

    if (!test10Passed) hasFailed = true;

    console.log("\n--- Test 10b: Validar intervalos para Freq=4 (360min) ---");
    const base10b = "06:00";
    const frequency10b = 4;
    const expectedTimes10b = ["06:00", "12:00", "18:00", "00:00"];
    
    let test10bPassed = true;
    expectedTimes10b.forEach(time => {
      const result = shouldSendNow(base10b, frequency10b, time);
      if (!result) {
        console.error(`❌ Falló: debería disparar en ${time}`);
        test10bPassed = false;
      } else {
        console.log(`✅ Disparo exitoso en ${time}`);
      }
    });

    if (!test10bPassed) hasFailed = true;

    console.log("\n--- Test 10c: Validar intervalos para Freq=2 (720min) ---");
    const base10c = "08:00";
    const frequency10c = 2;
    const expectedTimes10c = ["08:00", "20:00"];
    
    let test10cPassed = true;
    expectedTimes10c.forEach(time => {
      const result = shouldSendNow(base10c, frequency10c, time);
      if (!result) {
        console.error(`❌ Falló: debería disparar en ${time}`);
        test10cPassed = false;
      } else {
        console.log(`✅ Disparo exitoso en ${time}`);
      }
    });

    if (!test10cPassed) hasFailed = true;
    
    if (ok1 && ok2 && !fail) console.log("✅ Intervalos calculados correctamente.");
    else { hasFailed = true; console.error("❌ Fallo en cálculo de intervalos."); }

    await testsLlm();
    await testsSticker();
    await testsPanelWeb();
    testsLogPrivado();
    await testsRetencion();

  } catch (err) {
    console.error("\n❌ FALLO GLOBAL:", err.message);
    hasFailed = true;
  }

  db.removeGroup("123456789@g.us");
  console.log("\n✅ PRUEBAS FINALIZADAS.");

  if (hasFailed) {
    console.error("⛔ CI/CD RECHAZADO: Hay errores en la lógica.");
    process.exit(1); 
  } else {
    console.log("🌟 CI/CD APROBADO: El código es estable.");
    process.exit(0);
  }
}

// Arma los tres tipos con archivos que genera el mismo ffmpeg: foto, video
// mudo y video con audio. Revisa que salgan WebP, del tamaño de WhatsApp y
// con el audio cuando corresponde.
async function testsSticker() {
  console.log("\n--- Test: stickers ---");
  const fs = require("fs");
  const path = require("path");
  const { execFileSync } = require("child_process");
  const os = require("os");
  const sticker = require("./src/media/sticker");
  const ffmpeg = process.env.FFMPEG_PATH || require("ffmpeg-static");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "motibot-test-sticker-"));
  const generar = (nombre, args) => {
    const f = path.join(dir, nombre);
    execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args, f]);
    return fs.readFileSync(f).toString("base64");
  };
  try {
    const png = generar("a.png", ["-f", "lavfi", "-i", "testsrc=size=800x400", "-frames:v", "1"]);
    const mudo = generar("b.mp4", ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-t", "3", "-pix_fmt", "yuv420p"]);
    const conAudio = generar("c.mp4", ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-f", "lavfi", "-i", "sine=f=440",
      "-t", "12", "-pix_fmt", "yuv420p", "-shortest"]);
    const esWebp = (b64) => { const b = Buffer.from(b64, "base64"); return b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP"; };
    const animada = (b64) => Buffer.from(b64, "base64").includes("ANIM");

    const e = await sticker.armarSticker({ mimetype: "image/png", data: png });
    chequear(esWebp(e.webp) && !animada(e.webp) && Buffer.from(e.webp, "base64").length <= 100 * 1024, "foto → sticker estático");
    const a = await sticker.armarSticker({ mimetype: "video/mp4", data: mudo }, { sonido: true });
    chequear(esWebp(a.webp) && animada(a.webp) && !a.audio, "video mudo → animado, sin audio");
    const callado = generar("d.mp4", ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-f", "lavfi", "-i", "anullsrc=r=48000",
      "-t", "3", "-pix_fmt", "yuv420p", "-shortest"]);
    const c = await sticker.armarSticker({ mimetype: "video/mp4", data: callado }, { sonido: true });
    chequear(animada(c.webp) && !c.audio, "video con pista de audio en silencio → animado, sin audio");
    const s = await sticker.armarSticker({ mimetype: "video/mp4", data: conAudio }, { sonido: true });
    // Un video de 12 s se corta en 10 s, el tope de WhatsApp: ni más, ni menos.
    const ogg = Buffer.from(s.audio || "", "base64");
    const ultima = ogg.lastIndexOf("OggS");
    const segundos = ultima >= 0 ? (Number(ogg.readBigUInt64LE(ultima + 6)) - ogg.readUInt16LE(ogg.indexOf("OpusHead") + 10)) / 48000 : 99;
    chequear(esWebp(s.webp) && ogg.toString("ascii", 0, 4) === "OggS" && segundos > 9.9 && segundos < 10.1,
      `video con audio → animado + audio ogg/opus de 10 s (${segundos.toFixed(2)} s)`);
    // La animación dura lo mismo que el audio: si no, se desfasan en cada
    // vuelta. Suma de las duraciones de los cuadros (ANMF, 24 bits en ms).
    const w = Buffer.from(s.webp, "base64");
    let animMs = 0;
    for (let i = 12; i + 8 <= w.length; ) {
      const n = w.readUInt32LE(i + 4);
      if (w.toString("ascii", i, i + 4) === "ANMF") animMs += w.readUIntLE(i + 8 + 12, 3);
      i += 8 + n + (n % 2);
    }
    chequear(Math.abs(animMs / 1000 - segundos) < 0.1, `animación y audio duran lo mismo (${(animMs / 1000).toFixed(2)} s y ${segundos.toFixed(2)} s)`);
    const live = require("./src/bot/live");
    chequear(live.preguntaDelMensaje({ fromMe: false, from: "1@g.us", author: "2@c.us", body: "@motibot sticker", type: "video", hasMedia: true }, (t) => /motibot/i.test(t)) === null,
      "\"@MotiBot sticker\" es comando, no pregunta para el LLM");
    // index.js parchea el envío de media de whatsapp-web.js (__x_id): si la
    // librería cambia, o trae el arreglo o el parche tiene que seguir entrando.
    const inyectado = require("whatsapp-web.js/src/util/Injected/Utils.js").LoadUtils.toString();
    chequear(inyectado.includes("delete message.__x_id") || inyectado.includes("// Bot's won't reply if canonicalUrl is set (linking)"),
      "el parche de envío de media de whatsapp-web.js sigue entrando");
    // La cola: de a uno, en orden, y al que espera se le dice su posición.
    const orden = [], avisos = [];
    const tarea = (n) => () => new Promise((r) => setTimeout(() => { orden.push(n); r({ n }); }, 30));
    const hechos = await Promise.all([1, 2, 3].map((n) => sticker.ponerEnCola(tarea(n), (pos, ms) => avisos.push([n, pos, ms > 0]))));
    chequear(orden.join() === "1,2,3" && hechos.map((h) => h.n).join() === "1,2,3" &&
      JSON.stringify(avisos) === JSON.stringify([[2, 1, true], [3, 2, true]]),
      "cola de stickers: de a uno, en orden, y avisa la posición al que espera");
    // El tiempo prometido suma según el tipo de cada uno: un video adelante
    // pesa mucho más que una foto.
    const esperas = [];
    await Promise.all([true, false, true].map((animado) =>
      sticker.ponerEnCola(tarea(0), (pos, ms) => esperas.push(ms), animado)));
    chequear(esperas.length === 2 && esperas[0] > 40000 && esperas[0] < 60000 && esperas[1] - esperas[0] > 40000,
      "cola de stickers: estima el tiempo por tipo (foto o video)");
    let rechazado = false;
    try { await sticker.armarSticker({ mimetype: "application/x-mpegurl", data: png }); } catch { rechazado = true; }
    chequear(rechazado, "formato fuera de la lista no llega a ffmpeg");
    // En el server ffmpeg corre en bwrap: sin red ni entorno, y la única
    // carpeta escribible es la del sticker.
    const [prog, argv] = sticker.comandoFfmpeg(["-i", "/x/in"], "/x", true);
    const binds = argv.flatMap((a, i) => a === "--bind" ? [argv[i + 1]] : []);
    chequear(prog === "/usr/bin/bwrap" && ["--unshare-all", "--clearenv", "--die-with-parent"].every((f) => argv.includes(f)) &&
      JSON.stringify(binds) === '["/x"]' && argv.slice(argv.indexOf("--") + 2).join() === "-i,/x/in",
      "ffmpeg en sandbox: sin red ni entorno, solo ve la carpeta del sticker");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Panel web sobre HTTP de verdad: express en un puerto libre, misma base
// descartable que el resto de los tests.
async function testsPanelWeb() {
  console.log("\n--- Test: panel web (llave por cookie) ---");
  const express = require("express");
  const { montarPanel } = require("./src/bot/panel-web");
  const app = express();
  app.use(express.json());
  montarPanel(app);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const pedir = (ruta, opciones = {}) => fetch(base + ruta, { redirect: "manual", ...opciones });
  const cookieDe = (res) => (res.headers.getSetCookie()[0] || "").split(";")[0];
  const borrarCon = (ruta, cookie, body) => pedir(ruta, {
    method: "DELETE", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body),
  });

  const g = "120363000000777@g.us";
  const nombre = "Panel Secreto";
  try {
    db.addGroup(g, nombre);
    const llave = db.getGroupToken(g);
    chequear(/^[0-9a-f]{32}$/.test(llave), "llave nueva de 128 bits");

    const r1 = await pedir(`/frases/${g}`);
    const r2 = await pedir("/frases/999999999999@g.us");
    const b1 = await r1.text(), b2 = await r2.text();
    chequear(r1.status === 200 && r2.status === 200 && b1 === b2 && !b1.includes(nombre),
      "sin llave: misma pantalla para un chat que existe y uno que no, sin el nombre");
    chequear(r1.headers.get("x-frame-options") === "DENY" && r1.headers.get("content-security-policy") === "frame-ancestors 'none'" &&
      r1.headers.get("referrer-policy") === "no-referrer" && r1.headers.get("cache-control") === "no-store" &&
      r1.headers.get("x-content-type-options") === "nosniff", "cabeceras de seguridad en el panel");

    const mala = await pedir(`/frases/${g}?key=${"0".repeat(32)}`);
    chequear((await mala.text()).includes("Llave inválida") && mala.headers.getSetCookie().length === 0, "llave inválida: login con error y sin cookie");

    const canje = await pedir(`/frases/${g}?key=${llave}`);
    const sc = canje.headers.getSetCookie();
    chequear(canje.status === 303 && canje.headers.get("location") === `/frases/${g}` && sc.length === 2 &&
      sc.every((c) => /HttpOnly/i.test(c) && /SameSite=Lax/i.test(c) && /Secure/i.test(c)) &&
      sc.some((c) => c.includes(`Path=/frases/${g}`)) && sc.some((c) => c.includes(`Path=/ideas/${g}`)),
      "llave válida: 303 a la URL limpia + cookie HttpOnly/Secure/Lax para los dos paneles");
    const cookie = cookieDe(canje);

    const panel = await pedir(`/frases/${g}`, { headers: { Cookie: cookie } });
    const ideas = await pedir(`/ideas/${g}`, { headers: { Cookie: cookie } });
    const htmlPanel = await panel.text();
    chequear(htmlPanel.includes(nombre) && !htmlPanel.includes(llave) && (await ideas.text()).includes(nombre),
      "con la cookie se abren los dos paneles (y la llave no va en la página)");

    chequear((await borrarCon(`/frases/${g}`, null, { phraseIds: [1] })).status === 401, "DELETE sin cookie → 401");
    const ajeno = await borrarCon("/frases/999999999999@g.us", cookie, { phraseIds: [1] });
    chequear(ajeno.status === 401, "DELETE en un chat que no existe → 401");
    const malos = await Promise.all([{ phraseIds: "1" }, { phraseIds: ["1a"] }, { phraseIds: [1.5] }, { phraseIds: Array(501).fill(1) }, {}]
      .map((b) => borrarCon(`/frases/${g}`, cookie, b)));
    chequear(malos.every((r) => r.status === 400), "DELETE con ids raros o más de 500 → 400");

    db.addCustomPhrase(g, "Frase a borrar", "Autor", "test");
    const idFrase = db.getCustomPhrasesList(g)[0].id;
    const idIdea = db.addIdea(g, "Idea a borrar", "Autor", "1@c.us");
    const okF = await borrarCon(`/frases/${g}`, cookie, { phraseIds: [String(idFrase)] });
    const okI = await borrarCon(`/ideas/${g}`, cookie, { ideaIds: [Number(idIdea)] });
    chequear(okF.status === 200 && okI.status === 200 && db.getCustomPhrasesList(g).length === 0 && db.countIdeas(g) === 0,
      "DELETE con cookie borra frases e ideas");

    const salir = await pedir(`/frases/${g}/salir`, { method: "POST", headers: { Cookie: cookie } });
    const sb = salir.headers.getSetCookie();
    chequear(salir.status === 303 && sb.length === 2 && sb.every((c) => /^mbot_llave=;/.test(c) && /Expires=Thu, 01 Jan 1970/.test(c)),
      "cerrar sesión borra las dos cookies");

    const nueva = db.rotateGroupToken(g);
    const vieja = await pedir(`/frases/${g}`, { headers: { Cookie: cookie } });
    chequear(nueva !== llave && /^[0-9a-f]{32}$/.test(nueva) && (await vieja.text()) === b1, "llave renovada: la cookie vieja ya no abre");

    db.removeGroup(g);
    const trasBaja = db.getGroupToken(g);
    chequear(trasBaja !== nueva, "dar de baja el chat renueva la llave");
    const inactivo = await pedir(`/frases/${g}?key=${trasBaja}`);
    chequear(inactivo.status === 200 && !inactivo.headers.get("location") && !(await inactivo.text()).includes(nombre),
      "chat dado de baja: ni con su llave abre el panel");

    // /mbot llave nueva: renueva y la llave no aparece en el chat.
    process.env.TUNNEL_URL ||= "https://test.example";
    const gt = "123456789@g.us";
    const antes = db.getGroupToken(gt);
    let respuesta = "";
    const privados = [];
    await handleCommand({
      body: "/mbot llave nueva", from: gt, author: "123456789@c.us", fromMe: false,
      getChat: async () => ({ isGroup: true, name: "Grupo de Test", participants: [{ id: { user: "123456789", _serialized: "123456789@c.us" }, isAdmin: true }] }),
      getContact: async () => ({ pushname: "Sora Tester", number: "123456789" }),
      reply: async (t) => { respuesta = t; },
    }, { sendMessage: async (id, t) => { privados.push(t); } });
    const despues = db.getGroupToken(gt);
    chequear(despues !== antes && respuesta.includes("renovada") && !respuesta.includes(despues) &&
      privados.some((t) => t.includes(`?key=${despues}`)) && privados.includes(despues),
      "/mbot llave nueva: renueva, avisa en el chat sin la llave y la manda por privado");
  } catch (e) {
    chequear(false, `panel web: ${e.message}`);
  } finally {
    server.close();
  }
}

runTests();

// Los logs de PM2 no guardan teléfonos, nombres de personas ni texto de los
// comandos (ISO 27701): solo los últimos 4 dígitos para seguir un caso.
function testsLogPrivado() {
  console.log("--- Test: logs sin datos personales ---");
  const l = require("./src/services/log-privado");
  chequear(l.ocultarId("5491122334455@c.us") === "…4455@c.us" && l.ocultarId("98765432101234@lid") === "…1234@lid" &&
    l.ocultarId("120363@g.us") === "120363@g.us", "ids de persona tapados, grupos enteros");
  chequear(l.ocultarIds("remitente [5491122334455, 98765432101234@lid]") === "remitente […4455, …1234@lid]",
    "ids sueltos dentro de un texto, tapados");
  chequear(l.chatParaLog("5491122334455@c.us", "Juan Pérez") === "…4455@c.us" && l.chatParaLog("1203@g.us", "Amigos") === "Amigos (1203@g.us)",
    "un chat privado va sin el nombre de la persona");
  // Los grupos viejos llevan el teléfono de quien los creó: 549...-1600000000@g.us.
  chequear(l.ocultarId("5491122334455-1600000000@g.us") === "…4455-1600000000@g.us" &&
    l.chatParaLog("5491122334455-1600000000@g.us", "Familia") === "Familia (…4455-1600000000@g.us)" &&
    l.ocultarIds("isAdmin=false en 5491122334455-1600000000@g.us y 120363000000000001@g.us") ===
      "isAdmin=false en …4455-1600000000@g.us y 120363000000000001@g.us",
    "en un grupo viejo se tapa el teléfono del creador; los nuevos van enteros");
  const t = new Date("2026-12-02T21:16:02Z");
  chequear(l.horaParaLog(t) === "18:16:02" && l.horaParaLog(t, { conFecha: true }) === "2/12/2026, 18:16:02",
    "la hora del log va en Argentina y en 24 h, aunque el server esté en UTC");
  chequear(l.comandoParaLog("/mbot new La frase de alguien") === "/mbot new …" && l.comandoParaLog("/mbot list") === "/mbot list",
    "de un comando solo se loguean las dos primeras palabras");
}

// Retención de chats dados de baja y /mbot borrar mis datos (ISO 27701).
async function testsRetencion() {
  console.log("\n--- Test: retención de bajas y borrado de datos personales ---");
  const raw = new (require("better-sqlite3"))(process.env.MOTIBOT_DB);
  const DIA = 24 * 60 * 60 * 1000;
  const s = Date.now();
  const [viejo, reciente, activo] = [`${s}1@g.us`, `${s}2@g.us`, `${s}3@g.us`];
  for (const g of [viejo, reciente, activo]) db.addGroup(g, "Retención");
  db.removeGroup(viejo);
  db.removeGroup(reciente);
  chequear(db.getGroup(viejo).inactive_since > 0, "dar de baja anota inactive_since");
  raw.prepare(`UPDATE groups SET inactive_since = ? WHERE group_id = ?`).run(s - 91 * DIA, viejo);
  raw.prepare(`UPDATE groups SET inactive_since = ? WHERE group_id = ?`).run(s - 10 * DIA, reciente);
  db.setBirthday(viejo, "1@c.us", "X", 1, 1, null, "Y");
  chequear(db.purgarBajasViejas(s) >= 1 && !db.getGroup(viejo) && db.getBirthdaysList(viejo).length === 0 &&
    db.getGroup(reciente) && db.getGroup(activo)?.active === 1,
    "la purga borra solo las bajas de más de 90 días (la de hace 10 días y la activa quedan)");
  db.addGroup(reciente, null);
  chequear(db.getGroup(reciente).active === 1 && db.getGroup(reciente).inactive_since === null, "volver con /mbot add limpia inactive_since");

  // Una persona con datos en todos lados, y otra que no se tiene que tocar.
  const tel = `54911${String(s).slice(-8)}`, lid = `77${String(s).slice(-10)}`, otro = `54922${String(s).slice(-8)}`;
  const g = activo;
  const sembrar = () => {
    db.setBirthday(g, `${tel}@c.us`, "Yo", 2, 3, null, "Yo");
    db.setBirthday(reciente, `${lid}@lid`, "Yo", 2, 3, null, "Yo");
    db.setBirthday(g, `${otro}@c.us`, "Otro", 4, 5, null, "Otro");
    const mia = db.addIdea(g, "Una idea mía de prueba", "Yo", `${tel}@c.us`);
    const ajena = db.addIdea(g, "Una idea ajena de prueba", "Otro", `${otro}@c.us`);
    db.aplicarVotosDePoll(g, "poll-ret", [{ ideaId: ajena, voterId: `${lid}@lid` }, { ideaId: mia, voterId: `${otro}@c.us` }]);
    db.crearRecordatorio(g, tel, `${tel}@c.us`, "acordate", s + DIA, null);
    db.crearRecordatorio(g, otro, `${otro}@c.us`, "acordate", s + DIA, null);
    db.guardarMemoria("user", `lid:${lid}`, "gustos", "cafe", "sin azúcar");
    db.guardarMemoria("user", otro, "gustos", "cafe", "con azúcar");
    const k = db.guardarLlmKey(tel, lid, "Yo", "claude", "claude-haiku-5-5", "enc", "sk-…");
    db.compartirLlmKey(k.id, g);
    db.setGroupLive(g, -k.id, "Yo");
    db.guardarLlmAgent(`lid:${lid}`, lid, "Yo", `hash-${s}`);
    db.guardarLlmKey(otro, null, "Otro", "claude", "claude-haiku-5-5", "enc", "sk-…");
    db.registrarChatPrivado(`${tel}@c.us`, "Yo");
    return { mia, ajena };
  };
  const { mia } = sembrar();
  const yo = { phone: tel, lid };

  chequear(JSON.stringify(db.borrarDatosDePersona({ phone: "", lid: null })) === JSON.stringify(db.borrarDatosDePersona({})) &&
    db.datosDePersona({ phone: "", lid: "" }).cumples === 0 && db.datosDePersona(yo).cumples === 2,
    "con ids vacíos no se borra ni se cuenta nada");
  const antes = db.datosDePersona(yo);
  chequear(antes.cumples === 2 && antes.votos === 1 && antes.ideas === 1 && antes.recordatorios === 1 && antes.memoria === 1 &&
    antes.keys === 1 && antes.llms === 1 && antes.chatPrivado === 1, "datosDePersona cuenta todo lo de la persona, por teléfono y por lid");

  // Comando: en un grupo no hace nada; sin pedido, "confirmar" no borra.
  const cliente = { getContactLidAndPhone: async () => [{ pn: `${tel}@c.us`, lid: `${lid}@lid` }] };
  const privado = (body) => {
    const m = { body, from: `${tel}@c.us`, fromMe: false, respuesta: "", getContact: async () => ({ number: tel }) };
    m.reply = async (t) => { m.respuesta = String(t); };
    return m;
  };
  const enGrupo = privado("/mbot borrar mis datos");
  Object.assign(enGrupo, { from: g, author: `${tel}@c.us`, getChat: async () => ({ isGroup: true, participants: [] }) });
  await handleCommand(enGrupo, cliente);
  chequear(enGrupo.respuesta.includes("privado") && db.datosDePersona(yo).cumples === 2, "en un grupo solo contesta que va por privado");
  let m = privado("/mbot borrar mis datos confirmar");
  await handleCommand(m, cliente);
  chequear(m.respuesta.includes("No tengo ningún pedido") && db.datosDePersona(yo).cumples === 2, "sin pedido previo, confirmar no borra nada");
  m = privado("/mbot borrar mis datos");
  await handleCommand(m, cliente);
  chequear(m.respuesta.includes("confirmar") && m.respuesta.includes("2 cumpleaños") && db.datosDePersona(yo).cumples === 2,
    "el pedido muestra el resumen y todavía no borra");
  m = privado("/mbot borrar mis datos confirmar");
  await handleCommand(m, cliente);
  const despues = db.datosDePersona(yo);
  const idea = db.getIdeasList(g).find((i) => i.id === Number(mia));
  chequear(m.respuesta.includes("Listo") && Object.values(despues).every((n) => n === 0),
    "con la confirmación se borra todo lo de la persona");
  chequear(idea && idea.author === "Anónimo" && idea.author_id === null && idea.votes === 1, "su idea queda anónima, con los votos de otros");
  chequear(!db.getGroupLive(g) && db.getLlmKeysDeGrupo(g).length === 0 && !db.getLlmAgentPorDueno(`lid:${lid}`) && !db.getGroup(`${tel}@c.us`),
    "sus keys salen de los grupos, el live se apaga y su chat privado se borra");
  const deOtro = db.datosDePersona({ phone: otro });
  chequear(deOtro.cumples === 1 && deOtro.votos === 1 && deOtro.ideas === 1 && deOtro.recordatorios === 1 && deOtro.memoria === 1 && deOtro.keys === 1,
    "los datos de otra persona quedan intactos");
  m = privado("/mbot borrar mis datos confirmar");
  await handleCommand(m, cliente);
  chequear(m.respuesta.includes("No tengo ningún pedido"), "la confirmación no se puede reusar");

  db.borrarDatosDePersona({ phone: otro });
  for (const x of [g, reciente]) db.deleteGroupCompleto(x);
  raw.close();
}
