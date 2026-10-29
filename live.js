// /mbot live y /mbot llm: la parte de WhatsApp de los LLMs de la comunidad.
//
// Cualquiera puede sumar su propio LLM (Ollama en su PC) con /mbot llm add por
// privado. En un grupo, un admin prende /mbot live y MotiBot pasa a contestar
// con el LLM de alguien que esté en ese grupo cuando lo arroban o le responden
// una de sus respuestas.
//
// También se puede cargar una key de Claude (Anthropic) con /mbot llm api add
// por privado y compartirla en un grupo con /mbot llm api share: ahí el live
// contesta con la API de Anthropic. Sus ids son negativos (ver llm.js).
//
// Lo que devuelve el LLM es texto y termina SOLO en un reply al grupo, siempre
// sin poder empezar con "/" ni "@" y con la firma del modelo al final (ver
// llm-protocol.js).
const db = require("./database");
const llm = require("./llm");
const llmApi = require("./llm-api");
const P = require("./llm-protocol");

// commands.js también requiere este módulo: sus helpers se piden al usarlos.
const cmd = () => require("./commands");

const soloUser = (id) => String(id?._serialized || id || "").split("@")[0].split(":")[0];

// En un mensaje propio (escrito desde el teléfono del bot) "from" es nuestro
// número y el chat viene en "to".
const chatDe = (message) => String((message.fromMe ? message.to : message.from) || "");

// Solo para probar en local vinculando tu propio WhatsApp: deja que tus
// mensajes le pregunten al LLM. En producción (PM2 pone NODE_ENV=production)
// se ignora siempre.
const RESPONDER_PROPIOS =
  process.env.LIVE_RESPONDER_PROPIOS === "1" && process.env.NODE_ENV !== "production";
if (RESPONDER_PROPIOS) console.warn("🧪 [live] LIVE_RESPONDER_PROPIOS activo: mis propios mensajes le preguntan al LLM.");

const COOLDOWN_USUARIO = 15 * 1000;
const ultimoUso = new Map(); // "grupo|autor" -> timestamp
const gruposPensando = new Set();

setInterval(() => {
  const limite = Date.now() - COOLDOWN_USUARIO;
  for (const [clave, ts] of ultimoUso) {
    if (ts < limite) ultimoUso.delete(clave);
  }
}, 10 * 60 * 1000).unref();

// Después de "@MotiBot", estas palabras siguen siendo comandos aunque el modo
// live esté prendido: "@MotiBot phrase" pide una frase, no le pregunta al LLM.
const PALABRAS_COMANDO = new Set([
  "help", "status", "time", "add", "remove", "lang", "use", "clock", "freq",
  "list", "sync", "stop", "phrase", "frases", "mercado", "granos", "grano",
  "precio", "carry", "alerta", "alertas", "live", "llm", "modelos",
  "new", "birthday", "idea", "ideas", "admin", "image", "imagen",
  // Los mismos en inglés (ver comandos-en.js).
  ...require("./comandos-en").PALABRAS_EN,
]);

// Instrucciones para el modelo. Los modelos chicos las toman al pie de la
// letra: "buena onda" los llenaba de emojis y "explicá que solo podés
// chatear" lo repetían en cada respuesta. Por eso piden tono natural y no
// mencionar limitaciones. Lo que el modelo puede hacer no depende de esto: el
// sistema solo le deja devolver texto, diga lo que diga.
const SISTEMA = [
  "Sos MotiBot y charlás por WhatsApp, en un grupo o por privado.",
  "Respondé como una persona del grupo: natural, directo y breve (unas pocas oraciones), en el mismo idioma y tono en que te escriben.",
  "Usá emojis solo de vez en cuando, como mucho uno por mensaje.",
  "Si no sabés algo, decilo en vez de inventar.",
  "No hables de tus limitaciones ni de cómo funcionás, salvo que te pidan algo que no podés hacer: ahí decí simplemente que no podés.",
  "Formato de WhatsApp: *negrita* con un asterisco, _cursiva_. Sin títulos con #, sin tablas.",
  "No pongas tu nombre ni \"MotiBot:\" al principio.",
].join(" ");

// Solo para las keys de API, que tienen herramientas (tools.js). Los temas de
// docs van en el enum de leer_doc y el contenido se pide con la herramienta:
// mandarlo entero en cada pregunta saldría caro.
const tools = require("./tools");
const archivos = require("./archivos");
const SISTEMA_TOOLS = [
  "Contestá sobre cualquier tema que te pregunten (programación, ciencia, estudio, la vida, lo que sea): no sos solo un bot de granos.",
  "Para los datos del bot (granos, alertas, recordatorios, memoria) y para explicar cómo funciona, usá sus herramientas.",
  "Antes de dar un precio de granos, consultalo con una herramienta: nunca lo inventes ni lo recuerdes de memoria.",
  "Sobre granos das información de referencia, nunca una recomendación: no digas si conviene vender, guardar o comprar, ni pronostiques precios; mostrá los números y ayudá a entenderlos.",
  // Haiku se negaba ("no puedo decirte si conviene") y ofrecía un menú en vez
  // de buscar los datos. El resto va en las descripciones de tools.js: el
  // sistema entero tiene que entrar en contenidoPorMensaje (2000).
  "Si preguntan qué conviene con un grano, no ofrezcas opciones: consultá sus herramientas y mostrá los números.",
  // Ante "a ver ahora" Haiku consultaba la pizarra por la charla anterior.
  "Usá herramientas solo si el último mensaje lo pide; ante algo vago (\"a ver\", \"hola\") no las uses.",
  "Creá una alerta solo si la persona te dio el grano y el precio.",
  "Si te preguntan algo de MotiBot (comandos, límites, cómo se usa), leé primero el doc con leer_doc: no digas que no tenés el dato ni mandes a /mbot help sin haberlo leído.",
].join(" ");

// Solo cuando el CÓDIGO confirma que habla el dueño de la plataforma (super
// admin, por privado). Va aparte de SISTEMA_TOOLS: a nadie más se le manda.
const SISTEMA_ADMIN = [
  "Hablás con el dueño y operador de MotiBot, por privado.",
  "Tenés herramientas admin_* (solo lectura) y leer_doc_admin: usalas para explicarle el estado y la operación, y ayudarlo a decidir.",
  "Podés mandar la pizarra o un texto a un grupo (admin_mercado_ahora, admin_decir; el número sale de admin_grupos). Lo demás no lo podés cambiar: decile el comando exacto. Nunca muestres claves ni secretos.",
].join(" ");

const RE_FIRMA = /\n\n_— [^\n]+ · LLM de [^\n]+_$/;

// ¿Es una respuesta que mandó MotiBot con un LLM? La delata la firma.
function esRespuestaLLM(body) {
  return RE_FIRMA.test(String(body || ""));
}

// El texto de una respuesta nuestra sin la firma, para dárselo al LLM como
// contexto cuando alguien le contesta.
function textoDeRespuesta(body) {
  return String(body || "").replace(RE_FIRMA, "").trim();
}

function estaActivo(groupId) {
  return Boolean(db.getGroupLive(groupId));
}

// ─── MEMORIA DE LA CHARLA ────────────────────────────────────────────────────
// Por grupo, las últimas idas y vueltas del modo live: solo lo que le
// preguntaron al bot y lo que contestó, nunca el resto del chat. Vive en la DB
// (sobrevive a un reinicio; la DB guarda como mucho 24 h) y es de UN LLM: si
// cambia, arranca de cero, para que la PC nueva no reciba lo que se habló con
// la anterior.
const MEMORIA = {
  vueltas: 10,
  ventanaMs: 60 * 60 * 1000,
  caracteres: 8000,
};

// `tope` (opcional) achica el presupuesto de caracteres: con keys, el pedido
// entero tiene que pasar la validación de validarMensajesJob.
function recuerdos(groupId, llmId, tope = Infinity) {
  const lista = db.getCharla(groupId, llmId, Date.now() - MEMORIA.ventanaMs).slice(-MEMORIA.vueltas);
  const maximo = Math.min(MEMORIA.caracteres, tope);

  // De la más nueva a la más vieja, mientras entren en el tope de caracteres.
  const out = [];
  let total = 0;
  for (let i = lista.length - 1; i >= 0; i--) {
    const largo = lista[i].pregunta.length + lista[i].respuesta.length;
    if (total + largo > maximo) break;
    total += largo;
    out.unshift(lista[i]);
  }
  return out;
}

function recordar(groupId, llmId, pregunta, respuesta) {
  db.guardarCharla(groupId, llmId, pregunta, respuesta, Date.now());
}

function olvidar(groupId) {
  db.borrarCharla(groupId);
  archivos.olvidar(groupId);
}

// Si el mensaje es para el LLM, devuelve { pregunta, citado }; si no, null.
// esIdDelBot(user) viene de index.js, que sabe con qué ids nos arroban.
function preguntaDelMensaje(message, esIdDelBot) {
  // Lo que escribe la cuenta del bot nunca va al LLM: así una respuesta del
  // LLM no puede disparar otra. (En modo prueba sí, salvo las respuestas del
  // LLM, que index.js descarta antes de llegar acá.)
  if (message.fromMe && !RESPONDER_PROPIOS) return null;
  if (esRespuestaLLM(message.body)) return null;
  const groupId = chatDe(message);
  const privado = /@(c\.us|lid)$/.test(groupId);
  // Estados (status@broadcast), canales (@newsletter) y listas de difusión no
  // son charlas: nada de ahí va al LLM.
  if (!privado && !groupId.endsWith("@g.us")) return null;
  // Una foto o un documento con texto ("@MotiBot mirá este PDF") es una
  // pregunta con archivo. Sin texto solo se anota (archivos.registrar, desde
  // index.js) y se suma a la próxima pregunta de esa persona: así se pueden
  // mandar varios archivos y después preguntar.
  const archivo = archivos.esArchivo(message);
  const body = String(message.body || "").trim();
  if (!body) return null;

  // Por privado todo lo que no es un comando es para MotiBot: no hace falta
  // arrobarlo ni escribir /mbot. Si la persona no tiene un LLM propio,
  // responder() no contesta nada, como siempre pasó en privado.
  if (privado) {
    // Contactos, ubicaciones y encuestas traen body pero no son preguntas.
    if (message.type && message.type !== "chat" && !archivo) return null;
    if (body.startsWith("/")) return null;
    const arroba = body.match(/^@(\S+)\s*([\s\S]*)$/);
    const resto = (arroba && esIdDelBot(arroba[1]) ? arroba[2] : body).trim();
    // "@MotiBot help" o "@MotiBot /algo" por privado siguen siendo comandos.
    if (!resto || resto.startsWith("/")) return null;
    if (arroba && PALABRAS_COMANDO.has(resto.split(/\s+/)[0].toLowerCase())) return null;
    const q = message.hasQuotedMsg ? message._data?.quotedMsg : null;
    const citado = q && (!q.type || q.type === "chat") && esRespuestaLLM(q.body) ? textoDeRespuesta(q.body) : null;
    return { pregunta: resto, citado, archivo };
  }

  // Lo que sigue a "@MotiBot" o a "/mbot" es una pregunta, salvo que sea un
  // comando: esos tienen prioridad aunque el modo live esté prendido.
  const pedido = (resto) => {
    resto = (resto || "").trim();
    // "@MotiBot" solo, con un archivo, es "mirá esto".
    if (!resto && archivo) resto = "(Mirá este archivo.)";
    if (!resto || resto.startsWith("/")) return null;
    if (PALABRAS_COMANDO.has(resto.split(/\s+/)[0].toLowerCase())) return null;
    return estaActivo(groupId) ? { pregunta: resto, citado: null, archivo } : null;
  };

  // "/mbot <pregunta>"
  const barra = body.match(/^\/mbot\s+([\s\S]+)$/i);
  if (barra) return pedido(barra[1]);
  if (body.startsWith("/")) return null;

  // "@MotiBot <pregunta>"
  const m = body.match(/^@(\S+)\s*([\s\S]*)$/);
  if (m && esIdDelBot(m[1])) return pedido(m[2]);

  // Reply a una respuesta del LLM (de texto: responderle a una imagen no es
  // seguir la charla).
  const citado = message.hasQuotedMsg ? message._data?.quotedMsg : null;
  if (!citado || (citado.type && citado.type !== "chat") || !esRespuestaLLM(citado.body)) return null;
  const part = message._data?.quotedParticipant;
  if (!esIdDelBot(soloUser(part))) return null;
  return estaActivo(groupId) ? { pregunta: body, citado: textoDeRespuesta(citado.body) } : null;
}

// Devuelve el texto a contestar en el grupo (o null si no hay que contestar).
async function responder(message, client, { pregunta, citado, archivo = false }) {
  const groupId = chatDe(message);
  const privado = !groupId.endsWith("@g.us");

  // Primero el LLM: los archivos solo se buscan si es una key (Ollama solo
  // lee texto). Con un archivo o una cita, por privado se prefiere la key.
  let llmId;
  if (privado) {
    const propio = await llmPrivado(client, message, archivo || message.hasQuotedMsg);
    if (!propio) return null;
    llmId = propio.id;
  } else {
    const live = db.getGroupLive(groupId);
    if (!live) return null;
    llmId = live.llm_id;
  }

  const info = llm.infoConectado(llmId);
  if (!info && privado) return null;
  if (!info) {
    db.borrarGroupLive(groupId);
    olvidar(groupId);
    return "🔌 El LLM que estaba usando se desconectó, así que apagué el modo live.\n\n" +
      "_Un admin lo puede volver a prender con_ `/mbot live`.";
  }

  // Solo rechaza si el archivo viene en el mensaje mismo: los citados y los
  // sueltos se ignoran con Ollama, para no trabar las preguntas de texto.
  if (archivo && info.kind !== "api") {
    return privado
      ? "📎 Para leer archivos necesito tu key de Claude: cargala con `/mbot llm api add claude <key>`. Tu LLM local solo lee texto."
      : "📎 El LLM de este grupo corre en la PC de alguien y solo lee texto. Para archivos hace falta una key de Claude compartida (`/mbot llm api share`).";
  }

  if (pregunta.length > P.LIMITES.pregunta) {
    return `✂️ Es muy largo para mí: resumilo en menos de ${P.LIMITES.pregunta} caracteres.`;
  }

  // Una key pegada por error en una pregunta no se le manda a nadie: ni a la
  // PC de otro miembro ni a Anthropic.
  if (llmApi.pareceKey(pregunta)) {
    if (privado) {
      // Del lado del bot se borra, como en /mbot llm api add: si no, queda en
      // claro en la sesión de WhatsApp y en sus respaldos.
      try { await message.delete?.(false); } catch (e) { /* no es grave */ }
      return "🔑 Eso parece una key de API: no se la paso al modelo. Para cargarla usá `/mbot llm api add claude <key>`.";
    }
    try { await message.delete?.(true); } catch (e) { /* puede que no tenga permiso */ }
    return "🚨 Eso parece una key de API: no se la paso al modelo. Rotala YA en console.anthropic.com. " +
      "Las keys se cargan solo por privado con `/mbot llm api add`.";
  }

  // Una key compartida solo se usa mientras su dueño siga en el grupo: si se
  // fue, deja de pagar las preguntas de un grupo del que ya no es parte. Si
  // no se pueden leer los participantes, seguimos.
  if (info.kind === "api" && !privado) {
    const miembros = await miembrosDelGrupo(client, groupId);
    if (miembros && !esMiembro(info, miembros)) {
      db.dejarDeCompartirLlmKey(-info.id, groupId);
      olvidar(groupId);
      return `🔌 Apagué el modo live: ${info.owner_name || "el dueño de la key"} ya no está en el grupo, así que dejé de usar su key de Claude.\n\n` +
        "_Un admin lo puede volver a prender con_ `/mbot live`.";
    }
  }

  // El super admin no tiene espera entre preguntas.
  const clave = `${groupId}|${message.author || message.from}`;
  if (Date.now() - (ultimoUso.get(clave) || 0) < COOLDOWN_USUARIO && !(await cmd().esSuperAdmin(message))) {
    return "⏳ Dame unos segundos entre pregunta y pregunta.";
  }
  // El chequeo de ocupado y el add van juntos, sin ningún await en el medio:
  // si no, dos preguntas podrían pasar las dos a la vez.
  if (gruposPensando.has(groupId) || llm.ocupado(llmId)) {
    return "⏳ Estoy terminando otra respuesta, probá en un ratito.";
  }
  ultimoUso.set(clave, Date.now());
  gruposPensando.add(groupId);
  try {
    const conTools = info.kind === "api";

    // Los archivos de esta pregunta (solo con keys): el del mensaje, el del
    // mensaje que cita y los que la misma persona mandó recién por separado.
    // WhatsApp manda varios archivos como mensajes sueltos: si la pregunta
    // trae uno, se espera un toque a que lleguen los demás.
    const conArchivos = [];
    if (conTools) {
      if (archivo) {
        conArchivos.push(message);
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (message.hasQuotedMsg) {
        try {
          const q = await message.getQuotedMessage();
          if (archivos.esArchivo(q)) conArchivos.push(q);
        } catch (e) { /* sin cita legible, sigue */ }
      }
      const idDe = (m) => m.id?._serialized || m.id?.id;
      for (const m of archivos.tomarSueltos(groupId, message)) {
        if (!conArchivos.some((x) => idDe(x) === idDe(m))) conArchivos.push(m);
      }
    }

    const nombre = P.limpiarRespuesta(await cmd().nombreDeMensaje(client, message)).replace(/\s+/g, " ").slice(0, 60);
    // La hora va solo con keys (para calcular recordatorios): a Ollama le
    // llega el mismo turno de siempre.
    const ahora = conTools ? ` · ahora: ${tools.fechaLegible(Date.now())}` : "";
    // Los archivos nuevos se leen y se suman a los de la charla, que van en
    // cada pregunta mientras se sigan usando (como los adjuntos en Claude).
    const leidos = [];
    const fallas = [];
    for (const m of conArchivos.slice(0, archivos.LIMITE.porCharla)) {
      const a = await archivos.leer(m);
      if (a.error) fallas.push(a.error); else leidos.push(a);
    }
    // Sin nombres ni contenido: solo cuántos y de qué tipo, para diagnosticar.
    if (conTools && (archivo || conArchivos.length)) {
      console.log(`📎 [live] archivos: mensaje=${archivo ? message.type : "no"} encontrados=${conArchivos.length} ` +
        `leídos=${leidos.length} (${leidos.map((a) => a.tipo).join(",") || "-"}) fallas=${fallas.length}`);
    }
    // Si mandaron archivos y no se pudo leer ninguno, se dice por qué en vez de
    // dejar que el modelo adivine (y sin gastar una pregunta de la key).
    if (conArchivos.length && !leidos.length && fallas.length) {
      return `📎 No pude leer ${fallas.length === 1 ? "el archivo" : "los archivos"}: ${fallas.join(" ")}`;
    }
    const adjuntos = conTools ? archivos.sumarAlContexto(groupId, llmId, leidos) : [];
    const nota = (leidos.length ? `\n[Adjuntó: ${leidos.map((a) => a.nombre).join(", ")}]` : "") +
      (fallas.length ? `\n[No se pudo leer: ${fallas.join(" ")}]` : "");
    const turno = `(Te escribe ${nombre || "alguien del grupo"}${ahora})${nota}\n${pregunta}`;
    // Dueño de la plataforma por privado: lo decide el código, nunca el modelo.
    const admin = conTools && privado && (await cmd().esSuperAdmin(message));
    const mensajes = [{ role: "system", content: conTools ? `${SISTEMA} ${SISTEMA_TOOLS}${admin ? ` ${SISTEMA_ADMIN}` : ""}` : SISTEMA }];

    // La memoria solo va a agentes que la soportan: los viejos rechazan jobs
    // de más de 4 mensajes.
    const conMemoria = (info.version || 1) >= P.VERSION_MEMORIA;
    const recortado = citado ? citado.slice(0, P.LIMITES.contenidoPorMensaje) : null;
    if (conMemoria) {
      // Con keys, el sistema es más largo: la memoria se achica para que el
      // pedido entero entre en el tope por job. Ollama no cambia.
      const tope = conTools
        ? P.LIMITES.contenidoPorJob - mensajes[0].content.length - turno.length - (recortado?.length || 0) - 200
        : Infinity;
      for (const r of recuerdos(groupId, llmId, tope)) {
        mensajes.push({ role: "user", content: r.pregunta }, { role: "assistant", content: r.respuesta });
      }
    }
    // La respuesta citada, si no está ya en la memoria.
    if (recortado && !mensajes.some((m) => m.role === "assistant" && m.content === recortado)) {
      mensajes.push({ role: "assistant", content: recortado });
    }
    mensajes.push({ role: "user", content: turno });

    // El scope de recordatorios y memoria lo fija el código, nunca el modelo.
    let herramientas = null;
    if (conTools) {
      const ids = await identidadesDe(client, message);
      const ctx = {
        groupId,
        clave: ids.phone || (ids.lid ? `lid:${ids.lid}` : null),
        wid: message.author || message.from,
        privado,
        admin,
      };
      // Por privado, además, búsqueda web: la paga el mismo que pregunta.
      herramientas = { ...tools.paraMensaje(message, client, ctx), web: privado };
    }
    const texto = await llm.preguntar(llmId, mensajes, herramientas, adjuntos);
    // El comando ya mandó su mensaje real y el modelo no agrega nada.
    if (herramientas?.mostrado() && /^\W*listo\W*$/i.test(String(texto).trim())) return null;
    const final = P.formatearRespuesta(texto, info.model, info.owner_name);
    if (conMemoria) recordar(groupId, llmId, turno, textoDeRespuesta(final));
    return final;
  } catch (e) {
    console.warn(`⚠️ [live] El LLM #${llmId} no respondió en ${groupId}:`, e.message);
    if (e.message === "desconectado" && privado) return "🔌 Tu LLM se desconectó mientras pensaba. Probá de nuevo en un rato.";
    if (e.message === "desconectado") {
      db.borrarGroupLive(groupId);
      olvidar(groupId);
      return "🔌 El LLM se desconectó mientras pensaba, así que apagué el modo live.";
    }
    if (e.message === "timeout") return "⌛ El LLM tardó demasiado en contestar. Probá de nuevo en un rato.";
    if (e.message === "ocupado") return "⏳ Estoy terminando otra respuesta, probá en un ratito.";
    const dueno = info.owner_name || "alguien del grupo";
    if (e.message === "limite") return `🛑 La key de ${dueno} llegó a su límite de preguntas por hoy. Mañana sigo.`;
    if (e.message === "key inválida" && privado) {
      return "🔑 Tu key de Claude dejó de funcionar. Volvé a cargarla con `/mbot llm api add claude <key>`.";
    }
    if (e.message === "key inválida") {
      db.borrarGroupLive(groupId);
      olvidar(groupId);
      return `🔑 La key de Claude de ${dueno} dejó de funcionar, así que apagué el modo live.\n\n` +
        `_${dueno} la tiene que volver a cargar con_ \`/mbot llm api add\` _por privado._`;
    }
    if (e.message === "saturado") return "⏳ Claude está saturado, probá en un rato.";
    if (e.message === "rechazo") return "🙅 Esa no la puedo contestar.";
    // Casi siempre es un archivo que Anthropic no acepta: si sigue en la
    // charla, falla cada pregunta. Se saca y se avisa.
    if (e.message === "pedido inválido") {
      archivos.olvidar(groupId);
      return "⚠️ No pude procesar algún archivo (muy grande o con demasiadas páginas), así que lo saqué de la charla. Probá de nuevo.";
    }
    return "⚠️ El LLM no pudo responder esta vez. Probá de nuevo en un rato.";
  } finally {
    gruposPensando.delete(groupId);
  }
}

// Teléfono y lid de quien manda el mensaje. En grupos nuevos WhatsApp manda
// @lid y el teléfono hay que pedirlo aparte.
async function identidadesDe(client, message) {
  const raw = message.author || message.from;
  const ids = { phone: null, lid: null };
  try {
    const [r] = await client.getContactLidAndPhone([raw]);
    if (r?.pn) ids.phone = soloUser(r.pn);
    if (r?.lid) ids.lid = soloUser(r.lid);
  } catch (e) { /* seguimos con lo que venga en el id */ }

  if (String(raw).endsWith("@lid")) ids.lid = ids.lid || soloUser(raw);
  else ids.phone = ids.phone || soloUser(raw);

  if (!ids.phone) {
    const n = await cmd().resolverNumero(message);
    if (n && n !== ids.lid) ids.phone = n;
  }
  return ids;
}

function esDe(agente, ids) {
  return [agente.owner_phone, agente.owner_lid].some((x) => x && (x === ids.phone || x === ids.lid));
}

// Teléfonos y lids de los miembros del grupo, o null si no se pueden leer.
async function miembrosDelGrupo(client, groupId) {
  const participantes = await cmd().participantesDelGrupo(client, groupId);
  if (!participantes) return null;
  const miembros = new Set();
  for (const p of participantes) {
    for (const id of [p.id?._serialized, p.lid, p.pn, p.phoneNumber]) {
      const u = soloUser(id);
      if (u) miembros.add(u);
    }
  }
  return miembros;
}

function esMiembro(agente, miembros) {
  return [agente.owner_phone, agente.owner_lid].some((x) => x && miembros.has(x));
}

// Por privado solo se usa lo propio, con el mismo orden que en los grupos:
// el Ollama de la persona y, si no está conectado, su key de Claude. Nunca el
// LLM de otro: el privado de alguien no tiene por qué llegar a la PC o a la
// cuenta de otra persona.
// Con un archivo se prefiere la key: el Ollama local solo lee texto.
async function llmPrivado(client, message, preferirKey = false) {
  // Sin agentes ni keys habilitados no hay nada que buscar (ni contactos que
  // leer).
  if (!llm.habilitado() && !llmApi.habilitado()) return null;
  const ids = await identidadesDe(client, message);
  const agente = llm.habilitado() ? llm.conectados().find((a) => esDe(a, ids)) : null;
  if (agente && !preferirKey) return agente;
  const clave = ids.phone || (ids.lid ? `lid:${ids.lid}` : null);
  const fila = clave && db.getLlmKeyPorDueno(clave, PROVIDER);
  const key = fila && llm.infoConectado(-fila.id);
  return key || agente || null;
}

// Elige un LLM que cumpla `sirve`, en este orden: el preferido, el Ollama de
// quien lo pide, el de otro miembro, y recién si no hay ninguno local, la key
// de Claude de quien lo pide o la de otro miembro: lo local es gratis y no
// saca nada del grupo; la API la paga alguien. Las keys solo cuentan si se
// compartieron con este grupo. Si no se
// pueden leer los participantes, solo lo propio: nunca se le manda nada del
// grupo a la PC o a la key de alguien que no está en él.
async function elegirLlm(client, message, groupId, ids, sirve, preferido = null) {
  const keys = llm.keysDeGrupo(groupId).filter(sirve);
  const agentes = llm.habilitado() ? llm.conectados().filter(sirve) : [];
  if (!keys.length && !agentes.length) return null;

  if (preferido) {
    const p = [...keys, ...agentes].find((a) => a.id === preferido);
    if (p) return p;
  }

  // Los participantes se leen una sola vez, y solo si hacen falta.
  let lectura = null;
  const deMiembro = async (lista) => {
    if (!lista.length) return null;
    const miembros = await (lectura ||= miembrosDelGrupo(client, groupId));
    return (miembros && lista.find((a) => esMiembro(a, miembros))) || null;
  };
  const propio = (lista) => lista.find((a) => esDe(a, ids));

  return propio(agentes) || (await deMiembro(agentes)) || propio(keys) || (await deMiembro(keys));
}

// ─── /mbot llm (por privado) ─────────────────────────────────────────────────
const USO_LLM =
  "🧠 *Tu LLM en MotiBot*\n\n" +
  "▸ `/mbot llm` — Ver si está conectado\n" +
  "▸ `/mbot llm add` — Sumarlo (o generar un token nuevo)\n" +
  "▸ `/mbot llm remove` — Darlo de baja\n\n" +
  "🔑 *Tu key de Claude*\n\n" +
  "▸ `/mbot llm api` — Ver tus keys\n" +
  "▸ `/mbot llm api add claude <key> [modelo]` — Cargarla (por privado)\n" +
  "▸ `/mbot llm api share` / `unshare` — Compartirla o no en un grupo (en el grupo)\n" +
  "▸ `/mbot llm api modelo <modelo>` — Cambiar el modelo\n" +
  "▸ `/mbot modelos` — Elegir modelo y esfuerzo de una lista\n" +
  "▸ `/mbot llm api limite <n>` — Preguntas por día (1 a 500)\n" +
  "▸ `/mbot llm api remove` — Borrarla";

async function comandoLlm(message, client, arg, crudo = "") {
  // Las keys van antes de todo: en un grupo hay que atender share/unshare (y
  // una key pegada por error), y andan sin los agentes de Ollama habilitados.
  if (arg === "api") return comandoLlmApi(message, client, crudo);

  const esPrivado = !chatDe(message).endsWith("@g.us");
  if (!esPrivado) {
    return message.reply("🔒 Tu LLM se maneja por privado: escribime `/mbot llm add` al privado.");
  }
  if (!llm.habilitado()) {
    return message.reply("🧠 Los LLMs de la comunidad no están habilitados en este servidor.");
  }

  const ids = await identidadesDe(client, message);
  const clave = ids.phone || (ids.lid ? `lid:${ids.lid}` : null);
  if (!clave) return message.reply("⚠️ No pude identificar tu número. Probá de nuevo en un rato.");

  if (!arg) {
    const agente = db.getLlmAgentPorDueno(clave);
    if (!agente) return message.reply(`${USO_LLM}\n\n_Todavía no sumaste ninguno._`);
    const info = llm.infoConectado(agente.id);
    return message.reply(
      info
        ? `🟢 Tu LLM está conectado con *${info.model}*.\n\n${USO_LLM}`
        : `⚪ Tu LLM está registrado pero desconectado. Prendé el agente en tu PC.\n\n${USO_LLM}`
    );
  }

  if (arg === "remove") {
    const agente = db.borrarLlmAgent(clave);
    if (!agente) return message.reply("🤷 No tenías ningún LLM registrado.");
    llm.expulsar(agente.id);
    return message.reply("🗑️ Listo, di de baja tu LLM y lo saqué de todos los grupos. El token viejo ya no sirve.");
  }

  if (arg !== "add") return message.reply(USO_LLM);

  const nombre = await cmd().nombreDeMensaje(client, message);
  const token = P.generarToken();
  const anterior = db.getLlmAgentPorDueno(clave);
  const agente = db.guardarLlmAgent(clave, ids.lid, nombre || null, P.hashToken(token));
  // Si ya tenía uno, la sesión con el token viejo se corta ahora.
  if (anterior) llm.expulsar(anterior.id);

  // Links a GitHub (código a la vista) y huella del agente que corre el bot.
  const gh = llm.descargaAgente();
  const chat = chatDe(message);

  await message.reply(
    `🧠 *Sumá tu LLM a MotiBot*\n\n` +
    `Necesitás *Ollama* (ollama.com) y *Node 22+* (nodejs.org).\n\n` +
    `*Windows:* bajá el instalador (botón ⬇️ de GitHub), clic derecho → *Ejecutar con PowerShell*. ` +
    `Te pide el token de abajo, te ofrece sumar generación de imágenes y te deja el acceso directo *MotiBot LLM* en el escritorio:\n${gh.instalador}\n\n` +
    `*Mac/Linux:* bajá el agente (${gh.codigo}) y correlo:\n` +
    `\`node --permission motibot-agent.js --server ${llm.urlWebSocket()} --model qwen3.5:9b --token <token>\`\n\n` +
    `Qué hace, explicado: ${gh.explicacion}\n\n` +
    `⚠️ El token es una contraseña: no lo compartas.` +
    (anterior ? `\n_Generé uno nuevo: el anterior dejó de servir._` : "")
  );

  await client.sendMessage(chat,
    `🛡️ *¿Es seguro? No hace falta que me creas*\n\n` +
    `*Te protege Node, no MotiBot.* Con \`--permission\`, Node (el programa oficial que ya tenés instalado) ` +
    `encierra al agente: no lo deja leer ni escribir tus archivos ni abrir programas. ` +
    `Aunque el archivo fuera malo, no podría tocar tu PC. Probalo vos:\n` +
    `\`node --permission -e "require('fs').readdirSync('.')"\`\n` +
    `Node tiene que contestar *ERR_ACCESS_DENIED*: ni siquiera deja ver qué archivos hay.\n\n` +
    (gh.huella
      ? `🔍 *Comprobá que es el original.* Esta es su huella; si le cambiaran una sola letra, sería otra:\n` +
        `\`${gh.huella}\`\n` +
        `Windows: \`certutil -hashfile motibot-agent.js SHA256\`\n` +
        `Mac/Linux: \`shasum -a 256 motibot-agent.js\`\n\n`
      : "") +
    `_Lo único que Node no encierra es la red: el agente solo se conecta a MotiBot y a tu Ollama, y no le da herramientas al modelo. Tu PC no abre ningún puerto._`
  );

  // Solo y sin formato, para copiarlo con un toque.
  await client.sendMessage(chat, token);
  console.log(`🧠 [llm] Token ${anterior ? "rotado" : "nuevo"} para el LLM #${agente.id} (${nombre || clave}).`);
}

// Manda un mensaje al privado de quien escribió en el grupo. Si WhatsApp no
// deja (lid sin resolver, privacidad), se loguea y listo: lo del grupo sigue.
async function porPrivado(client, message, texto) {
  try {
    await client.sendMessage(message.author || message.from, texto);
  } catch (e) {
    console.warn("⚠️ [live] No pude mandar el detalle por privado:", String(e?.message || e).slice(0, 120));
  }
}

// ─── /mbot llm api (keys de Claude) ──────────────────────────────────────────
// La key en claro solo pasa por acá para validarla y cifrarla: nunca se
// loguea, nunca se muestra (solo la pista) y nunca va en un mensaje.
const PROVIDER = "claude";

async function comandoLlmApi(message, client, crudo) {
  const chat = chatDe(message);
  const enGrupo = chat.endsWith("@g.us");
  const partes = String(crudo || "").trim().split(/\s+/); // partes[0] es "api"
  const sub = (partes[1] || "").toLowerCase();

  // Una key pegada en un grupo se avisa siempre, aunque las keys estén
  // apagadas: el que la pegó tiene que rotarla igual.
  if (enGrupo && llmApi.pareceKey(crudo)) {
    try { await message.delete?.(true); } catch (e) { /* puede que no tenga permiso */ }
    const aviso = "🚨 ¡Pegaste una key en el grupo! Intenté borrar el mensaje, pero rotala YA en console.anthropic.com. " +
      "Las keys se cargan solo por privado.";
    // Si el mensaje ya se borró, el reply puede fallar: va suelto.
    try { return await message.reply(aviso); } catch (e) { return client.sendMessage(chat, aviso); }
  }

  // Por privado, cualquier mensaje con una key se borra del lado del bot,
  // aunque el comando esté mal escrito o las keys estén apagadas: si no, la
  // key queda en claro en la sesión de WhatsApp y en sus respaldos.
  if (!enGrupo && llmApi.pareceKey(crudo)) {
    try { await message.delete?.(false); } catch (e) {
      console.warn("⚠️ [live] No pude borrar del lado del bot un mensaje con una key.");
    }
  }

  if (!llmApi.habilitado()) return message.reply("🔑 Las keys de IA no están habilitadas en este servidor.");

  if (enGrupo && ((sub !== "share" && sub !== "unshare") || partes.length > 2)) {
    return message.reply("🔒 Eso va por privado: escribime `/mbot llm api` al privado.");
  }
  if (enGrupo) {
    const group = db.getGroup(chat);
    if (!group || !group.active) {
      return message.reply("❌ ¡Todavía no me adoptaron en este equipo!\nAlguien con permisos tiene que usar `/mbot add`.");
    }
  }

  const ids = await identidadesDe(client, message);
  const clave = ids.phone || (ids.lid ? `lid:${ids.lid}` : null);
  if (!clave) return message.reply("⚠️ No pude identificar tu número. Probá de nuevo en un rato.");
  const mia = db.getLlmKeyPorDueno(clave, PROVIDER);
  const sinKey = "🤷 No tenés ninguna key de Claude cargada. Cargala por privado con `/mbot llm api add claude <key>`.";

  if (sub === "share") {
    if (!mia) return message.reply(sinKey);
    const nueva = db.compartirLlmKey(mia.id, chat);
    // Al grupo, corto. Los detalles de uso y costo son del dueño: van por privado.
    await porPrivado(client, message,
      (nueva ? "🔑 Compartí tu key de Claude con un grupo." : "🔑 Tu key de Claude ya estaba compartida con ese grupo.") +
      `\n\n_Para usarla, un admin prende_ \`/mbot live\` _en el grupo. Lo que me pregunten ahí va a Anthropic con tu key, hasta ${mia.limite_dia} preguntas por día._\n` +
      "📎 Si mandan archivos, se reenvían en cada pregunta mientras dure la charla: pesan en tu cuenta de Anthropic.\n" +
      "_Para dejar de compartirla:_ `/mbot llm api unshare` _en el grupo._"
    );
    return message.reply("✅ ¡Ya estoy conectado al grupo! Para usarme, prendé `/mbot live`.");
  }

  if (sub === "unshare") {
    if (!mia) return message.reply(sinKey);
    const enUso = db.getGroupLive(chat)?.llm_id === -mia.id;
    if (!db.dejarDeCompartirLlmKey(mia.id, chat)) return message.reply("🤷 Tu key no estaba compartida con este grupo.");
    if (enUso) olvidar(chat);
    return message.reply(`⚪ Listo, dejé de compartir tu key con este grupo.${enUso ? " Como la estaba usando, apagué el modo live." : ""}`);
  }

  // De acá en adelante, solo por privado.
  if (!sub || sub === "list") {
    const filas = db.getLlmKeysPorDueno(clave);
    if (!filas.length) return message.reply(`${USO_LLM}\n\n_Todavía no cargaste ninguna key._`);
    const hoy = hoyArgentina();
    const lineas = filas.map((f) =>
      `🔑 *${llmApi.PROVIDERS[f.provider]?.nombre || f.provider}* · \`${f.key_hint}\`\n` +
      `▸ Modelo: *${f.model}*\n` +
      `▸ Hoy: ${f.dia === hoy ? f.usados_hoy : 0} de ${f.limite_dia} preguntas\n` +
      `▸ Compartida en ${f.grupos} ${f.grupos === 1 ? "grupo" : "grupos"}`
    );
    return message.reply(`${lineas.join("\n\n")}\n\n${USO_LLM}`);
  }

  if (sub === "add") {
    const [, , provider, key, modelo] = partes;
    if ((provider || "").toLowerCase() !== PROVIDER || !key || partes.length > 5) {
      return message.reply("❓ Usá `/mbot llm api add claude <key> [modelo]`.");
    }
    if (!key.startsWith(llmApi.PROVIDERS[PROVIDER].prefijoKey)) {
      return message.reply("❌ Eso no parece una key de Claude: empiezan con `sk-ant-`.");
    }
    // Del lado del bot el mensaje con la key se borra: si no, queda en claro en
    // la sesión de WhatsApp y en sus respaldos (session-backup.js).
    try { await message.delete?.(false); } catch (e) { /* no es grave */ }
    try {
      await llmApi.validarKey(PROVIDER, key);
      if (modelo) await llmApi.validarModelo(PROVIDER, key, modelo);
    } catch (e) {
      if (e.message === "key inválida") return message.reply("❌ Anthropic rechazó esa key. Fijate que esté bien copiada y activa.");
      if (e.message === "modelo inválido") return message.reply("❌ Ese modelo no existe. Probá sin modelo y uso el de siempre.");
      return message.reply("⚠️ No pude validar la key con Anthropic. Probá de nuevo en un rato.");
    }

    const nombre = await cmd().nombreDeMensaje(client, message);
    const fila = db.guardarLlmKey(clave, ids.lid, nombre || null, PROVIDER,
      modelo || llmApi.PROVIDERS[PROVIDER].modeloDefault, llmApi.cifrar(key), llmApi.pista(key));
    console.log(`🔑 [live] Key de Claude #${fila.id} guardada para ${nombre || clave}.`);
    return message.reply(
      `🔑 *Key de Claude guardada* (\`${fila.key_hint}\`)\n\n` +
      `🧠 Modelo: *${fila.model}*\n\n` +
      `🧹 Borrá tu mensaje con la key: yo no puedo borrarlo de tu lado.\n` +
      `🔐 Queda guardada cifrada en el server de MotiBot; nunca la muestro ni se la paso al modelo.\n` +
      `💡 Mejor creá una key solo para esto, con límite de gasto mensual, en console.anthropic.com.\n\n` +
      `*Cómo usarla:* por acá, escribime directo (sin /mbot). En un grupo, escribí \`/mbot llm api share\` y después un admin prende \`/mbot live\`.\n\n` +
      `_Contesto hasta ${fila.limite_dia} preguntas por día con tu key (cambialo con_ \`/mbot llm api limite <n>\`_). ` +
      `Si no se usa en 60 días, la borro sola._`
    );
  }

  if (sub === "remove") {
    const borrada = db.borrarLlmKey(clave, PROVIDER);
    if (!borrada) return message.reply("🤷 No tenías ninguna key de Claude cargada.");
    console.log(`🔑 [live] Key de Claude #${borrada.id} borrada por su dueño.`);
    return message.reply(`🗑️ Listo, borré tu key de Claude (\`${borrada.key_hint}\`) y la saqué de todos los grupos.`);
  }

  if (sub === "modelo" || sub === "model") {
    const modelo = partes[2];
    if (!modelo || partes.length > 3) return message.reply("❓ Usá `/mbot llm api modelo <modelo>`.");
    if (!mia) return message.reply(sinKey);
    try {
      await llmApi.validarModelo(PROVIDER, llmApi.descifrar(db.getLlmKey(mia.id).key_enc), modelo);
    } catch (e) {
      if (e.message === "modelo inválido") return message.reply("❌ Ese modelo no existe.");
      return message.reply("⚠️ No pude validar el modelo con Anthropic. Probá de nuevo en un rato.");
    }
    db.setLlmKeyModelo(clave, PROVIDER, modelo);
    return message.reply(`🧠 Listo, ahora tu key usa *${modelo}*.`);
  }

  if (sub === "limite") {
    const n = Number(partes[2]);
    if (!Number.isInteger(n) || n < 1 || n > 500 || partes.length > 3) {
      return message.reply("❓ Usá `/mbot llm api limite <n>`, con un número de 1 a 500.");
    }
    if (!mia) return message.reply(sinKey);
    db.setLlmKeyLimite(clave, PROVIDER, n);
    return message.reply(`🛑 Listo: con tu key contesto hasta ${n} preguntas por día.`);
  }

  return message.reply(USO_LLM);
}

// El privado del dueño de una key (owner_phone es el teléfono o "lid:<lid>").
const dmDeDueno = (owner) => (owner.startsWith("lid:") ? `${owner.slice(4)}@lid` : `${owner}@c.us`);

// Una vez por día (desde index.js): avisa a los 53 días sin uso y borra a los
// 60. Una key olvidada es un riesgo que no hace falta tener guardado.
async function limpiarKeysInactivas(client) {
  const avisar = async (k, texto) => {
    try { await client.sendMessage(dmDeDueno(k.owner_phone), texto); } catch (e) {
      console.warn(`⚠️ [live] No pude avisarle al dueño de la key #${k.id}:`, e.message);
    }
  };

  for (const k of db.getLlmKeysInactivas(60)) {
    db.borrarLlmKeyPorId(k.id);
    console.log(`🗑️ [live] Key de Claude #${k.id} borrada por 60 días sin uso.`);
    await avisar(k, `🗑️ Borré tu key de Claude (\`${k.key_hint}\`) porque no se usó en 60 días.`);
  }

  for (const k of db.getLlmKeysInactivas(53)) {
    if (k.aviso_inactividad) continue;
    await avisar(k,
      `⏰ Tu key de Claude (\`${k.key_hint}\`) no se usa hace casi 2 meses: si no se usa en una semana, la borro sola.\n\n` +
      "_Para conservarla, usala en algún grupo con_ `/mbot live`."
    );
    db.marcarAvisoLlmKey(k.id);
  }
}

// Cada minuto (desde index.js): avisa los recordatorios vencidos mencionando a
// su dueño. Si el envío falla igual se avanza o se borra, para no reintentar
// (y spamear) cada minuto. El texto del recordatorio nunca va al log.
const DIA_MS = 24 * 60 * 60 * 1000;

async function enviarRecordatorios(client) {
  const ahora = Date.now();
  for (const r of db.getRecordatoriosVencidos(ahora)) {
    // Primero se reprograma o se borra y después se manda: si el envío tarda
    // más que un tick del cron, el tick siguiente no lo vuelve a mandar.
    const paso = r.recurrencia === "diaria" ? DIA_MS : r.recurrencia === "semanal" ? 7 * DIA_MS : 0;
    if (paso) {
      let proxima = r.proxima_ts;
      while (proxima <= ahora) proxima += paso;
      db.reprogramarRecordatorio(r.id, proxima);
    } else {
      db.borrarRecordatorioPorId(r.id);
    }
    try {
      // El "@número" tiene que estar en el texto para que WhatsApp muestre la
      // mención (igual que los cumpleaños en index.js). Con tope de tiempo: un
      // envío colgado no puede frenar el resto del cron.
      await Promise.race([
        client.sendMessage(r.chat_id, `⏰ @${r.owner_wid.split("@")[0]} ${r.texto}`, { mentions: [r.owner_wid], linkPreview: false }),
        new Promise((_, rechazar) => setTimeout(() => rechazar(new Error("timeout")), 30 * 1000).unref()),
      ]);
    } catch (e) {
      console.warn(`⚠️ [live] No pude mandar el recordatorio #${r.id}:`, e.message);
    }
  }
}

// ─── /mbot live (en un grupo) ────────────────────────────────────────────────
async function comandoLive(message, client, arg) {
  const groupId = chatDe(message);
  if (!groupId.endsWith("@g.us")) {
    return message.reply("🧠 El modo live es para grupos. Tu propio LLM lo manejás con `/mbot llm`.");
  }

  const group = db.getGroup(groupId);
  if (!group || !group.active) {
    return message.reply("❌ ¡Todavía no me adoptaron en este equipo!\nAlguien con permisos tiene que usar `/mbot add`.");
  }
  if (arg && arg !== "off" && arg !== "reset") {
    return message.reply("❓ Usá `/mbot live` para prenderlo, `/mbot live off` para apagarlo o `/mbot live reset` para que me olvide de la charla.");
  }

  if (!(await cmd().isAdmin(message, client))) {
    return message.reply("🔒 Solo los admins pueden manejar el modo live.");
  }

  if (arg === "off") {
    olvidar(groupId);
    return message.reply(
      db.borrarGroupLive(groupId) ? "⚪ Modo live apagado. Vuelvo a ser el MotiBot de siempre." : "⚪ El modo live no estaba prendido."
    );
  }

  if (arg === "reset") {
    olvidar(groupId);
    return message.reply("🧹 Listo, me olvidé de todo lo que charlamos. Arrancamos de cero.");
  }

  const actual = db.getGroupLive(groupId);
  const infoActual = actual && llm.infoConectado(actual.llm_id);
  if (infoActual) {
    return message.reply(
      `🟢 El modo live ya está prendido con *${infoActual.model}* (LLM de ${infoActual.owner_name || "alguien del grupo"}).\n\n` +
      "_Para apagarlo:_ `/mbot live off`"
    );
  }

  const sinLlm =
    "🔌 No hay ningún LLM disponible ahora.\n\n" +
    "_Solo uso LLMs de gente que está en el grupo. Cualquiera puede sumar el suyo con_ `/mbot llm add` _por privado, " +
    "o compartir su key de Claude con_ `/mbot llm api share` _en el grupo._";

  const ids = await identidadesDe(client, message);
  const elegido = await elegirLlm(client, message, groupId, ids, () => true);
  if (!elegido) return message.reply(sinLlm);

  db.setGroupLive(groupId, elegido.id, ids.phone || ids.lid);
  olvidar(groupId);
  const dueno = elegido.owner_name || "alguien del grupo";
  const memoria = (elegido.version || 1) >= P.VERSION_MEMORIA
    ? `🧩 Me acuerdo de las últimas ${MEMORIA.vueltas} preguntas y respuestas de la última hora. ` +
      `\`/mbot live reset\` para que me olvide.\n`
    : `🧩 Sin memoria: cada pregunta va sola (el agente de ${dueno} es una versión vieja).\n`;
  // Al grupo, solo cómo usarlo. Modelo, memoria y a dónde van los mensajes,
  // por privado a quien lo prendió.
  await porPrivado(client, message,
    `🟢 *Modo live activado*\n\n` +
    `🧠 Modelo: *${elegido.model}* (LLM de ${dueno})\n\n` +
    memoria +
    (elegido.kind === "api"
      ? `👀 Lo que le escriban al bot en el grupo (y lo que recuerda) se envía a Anthropic (Claude) con la key de ${dueno}.\n`
      : `👀 Lo que le escriban al bot en el grupo (y lo que recuerda) se procesa en la PC de ${dueno}.\n`) +
    `_Para apagarlo:_ \`/mbot live off\` _en el grupo._`
  );
  return message.reply(
    `🟢 *Modo live activado*\n\n` +
    `Escribime \`@MotiBot tu pregunta\` o \`/mbot tu pregunta\`, o respondé a una de mis respuestas, y te contesto.`
  );
}

// ─── /mbot modelos ───────────────────────────────────────────────────────────
// El modelo y el esfuerzo de tu key de Claude, de una lista corta. El número
// de la lista es lo único que se acepta.
const MODELOS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
const ESFUERZO_TEXTO = { low: "bajo", medium: "medio", high: "alto" };
const ESFUERZO_PALABRA = { bajo: "low", medio: "medium", alto: "high", low: "low", medium: "medium", high: "high" };
const USO_MODELOS = "Para cambiarlo: `/mbot modelos <n> [bajo|medio|alto]`";

async function comandoModelos(message, client, crudo) {
  if (chatDe(message).endsWith("@g.us")) {
    return message.reply("🔒 El modelo es el de tu key de Claude: elegilo por privado con `/mbot modelos`.");
  }
  if (!llmApi.habilitado()) return message.reply("🔑 Las keys de IA no están habilitadas en este servidor.");
  const ids = await identidadesDe(client, message);
  const clave = ids.phone || (ids.lid ? `lid:${ids.lid}` : null);
  if (!clave) return message.reply("⚠️ No pude identificar tu número. Probá de nuevo en un rato.");
  const key = db.getLlmKeyPorDueno(clave, PROVIDER);
  if (!key) return message.reply("🤷 No tenés ninguna key de Claude cargada. Cargala por privado con `/mbot llm api add claude <key>`.");
  const textoEsfuerzo = (modelo, guardado) => ESFUERZO_TEXTO[llmApi.esfuerzoDe(modelo, guardado)] || "—";

  const partes = String(crudo || "").trim().split(/\s+/).filter(Boolean);
  if (!partes.length) {
    const lineas = MODELOS.map((m, i) =>
      `${i + 1}. \`${m}\`${m === key.model ? ` 👈 *en uso* · esfuerzo: ${textoEsfuerzo(m, key.esfuerzo)}` : ""}`);
    return message.reply(
      "🧠 *Modelos de Claude* (para tu key)\n\n" +
      `${lineas.join("\n")}\n\n` +
      (MODELOS.includes(key.model) ? "" : `Ahora usa *${key.model}*, que no está en la lista.\n\n`) +
      `${USO_MODELOS}\n` +
      "_Más esfuerzo piensa más y gasta más de tu key._"
    );
  }

  const n = Number(partes[0]);
  if (!Number.isInteger(n) || n < 1 || n > MODELOS.length || partes.length > 2) {
    return message.reply(`❓ Elegí un número de 1 a ${MODELOS.length} de \`/mbot modelos\`.\n${USO_MODELOS}`);
  }
  const modelo = MODELOS[n - 1];
  // Sin esfuerzo se queda el que estaba; si el modelo nuevo no lo acepta,
  // esfuerzoDe usa el de siempre para ese modelo.
  let esfuerzo = key.esfuerzo;
  if (partes[1]) {
    esfuerzo = ESFUERZO_PALABRA[partes[1].toLowerCase()];
    if (!esfuerzo) return message.reply(`❓ El esfuerzo es bajo, medio o alto.\n${USO_MODELOS}`);
    if (!llmApi.aceptaEsfuerzo(modelo)) {
      return message.reply(`🤷 *${modelo}* no usa esfuerzo. Elegilo sin esfuerzo: \`/mbot modelos ${n}\`.`);
    }
  }

  try {
    await llmApi.validarModelo(PROVIDER, llmApi.descifrar(db.getLlmKey(key.id).key_enc), modelo);
  } catch (e) {
    if (e.message === "modelo inválido") return message.reply(`❌ Tu key no tiene acceso a *${modelo}*.`);
    return message.reply("⚠️ No pude validar el modelo con Anthropic. Probá de nuevo en un rato.");
  }
  db.setLlmKeyModelo(clave, PROVIDER, modelo, esfuerzo);
  return message.reply(
    `🧠 Listo: tu key de Claude ahora usa *${modelo}* (esfuerzo: ${textoEsfuerzo(modelo, esfuerzo)}).\n\n` +
    "_Vale para tus preguntas por acá y para todos los grupos donde la compartiste._"
  );
}

// ─── /mbot image (en un grupo) ───────────────────────────────────────────────
// Imágenes con el LLM de alguien del grupo que tenga la generación prendida.
// La imagen que devuelve el agente nunca llega tal cual a WhatsApp: imagen.js
// la re-codifica desde los píxeles en un proceso encerrado.
const imagen = require("./imagen");

const LIMITE_IMAGEN = {
  esperaUsuario: 2 * 60 * 1000, // una imagen cada 2 minutos por persona
  porDiaUsuario: 10,
  porDiaGrupo: 30,
};
const ultimaImagen = new Map();   // "grupo|autor" -> timestamp
const imagenesDelDia = new Map(); // "fecha|grupo" y "fecha|grupo|autor" -> cantidad
const gruposDibujando = new Set();

const hoyArgentina = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());

setInterval(() => {
  const hoy = hoyArgentina();
  for (const clave of imagenesDelDia.keys()) if (!clave.startsWith(hoy)) imagenesDelDia.delete(clave);
  const limite = Date.now() - LIMITE_IMAGEN.esperaUsuario;
  for (const [clave, ts] of ultimaImagen) if (ts < limite) ultimaImagen.delete(clave);
}, 10 * 60 * 1000).unref();

const USO_IMAGEN =
  "🎨 *Imágenes*\n\n" +
  "▸ `/mbot image <descripción>` — Pedir una imagen\n" +
  "▸ `/mbot image on|off` — Prenderlas o apagarlas en el grupo (admins)\n" +
  "▸ `/mbot image delete` — Borrar una imagen, respondiéndola (admins)\n\n" +
  "_Se dibujan con el LLM de alguien del grupo que tenga la generación de imágenes prendida._";

// ¿Es un /mbot image de un grupo? index.js lo atiende aparte de los demás
// comandos: una imagen tarda más que el tiempo que se le da a un comando.
function esPedidoDeImagen(message) {
  const body = String(message.body || "").trim();
  return /^\/mbot\s+image(\s|$)/i.test(body) && chatDe(message).endsWith("@g.us");
}

// Devuelve lo que hay que contestar: { texto } o { imagen: { data, caption } }
// (data = JPEG ya saneado, en base64). null si no hay que contestar nada.
async function comandoImagen(message, client) {
  const groupId = chatDe(message);
  const resto = String(message.body || "").trim().replace(/^\/mbot\s+image/i, "").trim();
  const arg = (resto.split(/\s+/)[0] || "").toLowerCase();

  const group = db.getGroup(groupId);
  if (!group || !group.active) {
    return { texto: "❌ ¡Todavía no me adoptaron en este equipo!\nAlguien con permisos tiene que usar `/mbot add`." };
  }
  if (!resto) {
    return { texto: `${USO_IMAGEN}\n\n${db.isImagesEnabled(groupId) ? "🟢 Prendidas en este grupo." : "⚪ Apagadas en este grupo."}` };
  }

  // Lo que solo pueden hacer los admins.
  if (["on", "off", "delete", "borrar"].includes(arg) && resto.split(/\s+/).length === 1) {
    if (!(await cmd().isAdmin(message, client))) {
      return { texto: "🔒 Solo los admins pueden prender, apagar o borrar imágenes." };
    }
    if (arg === "on" || arg === "off") {
      db.setImagesEnabled(groupId, arg === "on");
      return {
        texto: arg === "on"
          ? "🎨 Imágenes prendidas. Pidan una con `/mbot image <descripción>`.\n\n" +
            "_Se dibujan con el LLM de alguien del grupo. Un admin puede borrar cualquiera respondiéndola con_ `/mbot image delete`."
          : "⚪ Imágenes apagadas en este grupo.",
      };
    }
    return borrarImagen(message, client);
  }

  if (!db.isImagesEnabled(groupId)) {
    return { texto: "⚪ Las imágenes están apagadas en este grupo.\n\n_Un admin las prende con_ `/mbot image on`." };
  }

  const prompt = P.limpiarPromptImagen(resto);
  if (!prompt) return { texto: USO_IMAGEN };
  if (resto.length > P.LIMITES.promptImagen) {
    return { texto: `✂️ Describila en menos de ${P.LIMITES.promptImagen} caracteres.` };
  }

  // Límites de uso. El super admin no tiene ninguno (ni suma al cupo del grupo).
  const autor = message.author || message.from;
  const hoy = hoyArgentina();
  const claveUsuario = `${groupId}|${autor}`;
  const sinLimites = await cmd().esSuperAdmin(message);
  if (!sinLimites) {
    const espera = LIMITE_IMAGEN.esperaUsuario - (Date.now() - (ultimaImagen.get(claveUsuario) || 0));
    if (espera > 0) return { texto: `⏳ Podés pedir otra imagen en ${Math.ceil(espera / 1000)} s.` };
    if ((imagenesDelDia.get(`${hoy}|${claveUsuario}`) || 0) >= LIMITE_IMAGEN.porDiaUsuario) {
      return { texto: `🛑 Ya pediste ${LIMITE_IMAGEN.porDiaUsuario} imágenes hoy. Mañana podés pedir más.` };
    }
    if ((imagenesDelDia.get(`${hoy}|${groupId}`) || 0) >= LIMITE_IMAGEN.porDiaGrupo) {
      return { texto: `🛑 Este grupo ya pidió ${LIMITE_IMAGEN.porDiaGrupo} imágenes hoy. Mañana hay más.` };
    }
  }

  const ids = await identidadesDe(client, message);
  const live = db.getGroupLive(groupId);
  const elegido = await elegirLlm(client, message, groupId, ids,
    (a) => a.caps?.includes("image"), live?.llm_id);
  if (!elegido) {
    return {
      texto: "🔌 No hay nadie del grupo con la generación de imágenes conectada ahora.\n\n" +
        "_Se prende desde el acceso directo MotiBot LLM, eligiendo el modelo de imágenes._",
    };
  }
  if (gruposDibujando.has(groupId) || llm.ocupado(elegido.id)) {
    return { texto: "⏳ Estoy terminando otra cosa, probá en un ratito." };
  }

  if (!sinLimites) {
    ultimaImagen.set(claveUsuario, Date.now());
    imagenesDelDia.set(`${hoy}|${claveUsuario}`, (imagenesDelDia.get(`${hoy}|${claveUsuario}`) || 0) + 1);
    imagenesDelDia.set(`${hoy}|${groupId}`, (imagenesDelDia.get(`${hoy}|${groupId}`) || 0) + 1);
  }
  gruposDibujando.add(groupId);
  try { await message.react("🎨"); } catch (e) { /* no es importante */ }

  try {
    const crudo = await llm.pedirImagen(elegido.id, prompt);
    const limpia = await imagen.sanear(crudo);
    const pedidoPor = P.limpiarRespuesta(await cmd().nombreDeMensaje(client, message)).replace(/\s+/g, " ").slice(0, 60) || "alguien";
    const dueno = P.limpiarRespuesta(elegido.owner_name || "alguien del grupo").replace(/\s+/g, " ").slice(0, 60);
    // Termina con la firma de siempre: así el bot la reconoce como suya.
    const caption = `🎨 _${prompt.slice(0, 150)}_\n\n_— imagen · LLM de ${dueno} · pedida por ${pedidoPor}_`;
    console.log(`🎨 [live] Imagen ${limpia.width}x${limpia.height} en ${groupId} con el LLM #${elegido.id}.`);
    return { imagen: { data: limpia.data, caption } };
  } catch (e) {
    console.warn(`⚠️ [live] No salió la imagen en ${groupId} (LLM #${elegido.id}):`, e.message);
    if (e.message === "timeout") return { texto: "⌛ La imagen tardó demasiado. Probá de nuevo en un rato." };
    if (e.message === "desconectado") return { texto: "🔌 El LLM se desconectó mientras dibujaba." };
    if (e.message.startsWith("imagen rechazada")) return { texto: "🛡️ La imagen que llegó no pasó los controles de seguridad, así que no la publico." };
    return { texto: "⚠️ No pude dibujar esta vez. Probá de nuevo en un rato." };
  } finally {
    gruposDibujando.delete(groupId);
  }
}

// Las imágenes que mandó el bot, por el id del mensaje: así /mbot image
// delete las encuentra sin leer el mensaje citado de la página (en los
// grupos nuevos getQuotedMessage() revienta con "r"), y solo se puede borrar
// lo que el bot sabe que mandó él. WhatsApp deja borrar para todos por un
// tiempo limitado; se recuerdan 48 h.
const RECUERDO_IMAGENES = 48 * 60 * 60 * 1000;
const imagenesEnviadas = new Map(); // id del mensaje -> { mensaje, groupId, ts }

// En una imagen, la leyenda puede venir en caption y no en body.
function textoDeMensaje(m) {
  return String(m?._data?.caption || m?.caption || m?.body || "");
}

// ¿Es una imagen que mandó el bot, con la firma del LLM?
function esImagenDelBot(m) {
  return Boolean(m && (m.fromMe || m.id?.fromMe) && m.type === "image" && esRespuestaLLM(textoDeMensaje(m)));
}

function registrarImagenEnviada(enviado, groupId) {
  const id = enviado?.id?.id;
  if (!id || imagenesEnviadas.has(id)) return;
  imagenesEnviadas.set(id, { mensaje: enviado, groupId, ts: Date.now() });
  console.log(`🎨 [live] Imagen registrada para borrar: ${id} en ${groupId}.`);
}

// Plan B (por ejemplo, después de un reinicio del bot): la busca en WhatsApp
// Web. Primero por los ids que puede tener un mensaje propio en un grupo, y
// si no, en la memoria de la página. Sirve solo si es una imagen del bot, de
// este grupo y con la firma del LLM.
async function buscarImagenDelBot(client, stanzaId, groupId, participante) {
  const candidatos = [`true_${groupId}_${stanzaId}`];
  if (participante) candidatos.push(`true_${groupId}_${stanzaId}_${participante}`);
  try {
    const enPagina = await client.pupPage.evaluate((sid) => {
      const m = window.Store.Msg.get?.(sid) || window.Store.Msg.getModelsArray().find((x) => x.id?.id === sid);
      return m?.id?._serialized || null;
    }, stanzaId);
    if (enPagina) candidatos.push(enPagina);
  } catch (e) {
    console.warn("⚠️ [live] No pude buscar la imagen en la memoria de WhatsApp Web:", e.message);
  }

  for (const id of [...new Set(candidatos)]) {
    try {
      const m = await client.getMessageById(id);
      const ok = esImagenDelBot(m) && (m.id?.remote?._serialized || m.id?.remote || m.to) === groupId;
      console.log(`🎨 [live] Plan B: ${id} → ${m ? `${m.type}, propio=${Boolean(m.fromMe)}, firma=${esRespuestaLLM(textoDeMensaje(m))}` : "no existe"}${ok ? " ✔" : ""}`);
      if (ok) return m;
    } catch (e) {
      console.log(`🎨 [live] Plan B: ${id} → error ${e.message}`);
    }
  }
  return null;
}

setInterval(() => {
  const limite = Date.now() - RECUERDO_IMAGENES;
  for (const [id, r] of imagenesEnviadas) if (r.ts < limite) imagenesEnviadas.delete(id);
}, 60 * 60 * 1000).unref();

// Borra un mensaje propio para todos. Es lo mismo que Message.delete(true) de
// whatsapp-web.js, pero sin Chat.find() (que en los grupos nuevos revienta
// con "r": el chat se toma del Store, como con los participantes), probando
// los dos formatos de la orden y contando en qué paso falló.
async function borrarParaTodos(client, idSerializado, groupId) {
  return client.pupPage.evaluate(async (msgId, gid) => {
    const pasos = [];
    try {
      const msg = window.Store.Msg.get(msgId) || (await window.Store.Msg.getMessagesById([msgId]))?.messages?.[0];
      if (!msg) return { ok: false, pasos: ["mensaje: no está"] };
      pasos.push("mensaje ok");

      const wid = window.Store.WidFactory.createWid(gid);
      let chat = window.Store.Chat.get(msg.id.remote) || window.Store.Chat.get(wid);
      if (!chat) {
        try { chat = await window.Store.Chat.find(wid); } catch (e) { pasos.push(`chat.find: ${e?.message || e}`); }
      }
      if (!chat) return { ok: false, pasos: [...pasos, "chat: no está"] };
      pasos.push("chat ok");

      const intentos = [
        () => window.Store.Cmd.sendRevokeMsgs(chat, { list: [msg], type: "message" }, { clearMedia: true }),
        () => window.Store.Cmd.sendRevokeMsgs(chat, [msg], { clearMedia: true, type: "Sender" }),
      ];
      for (const [i, intento] of intentos.entries()) {
        try {
          await intento();
          pasos.push(`borrado (formato ${i + 1})`);
          return { ok: true, pasos };
        } catch (e) {
          pasos.push(`formato ${i + 1}: ${e?.message || e}`);
        }
      }
      return { ok: false, pasos };
    } catch (e) {
      return { ok: false, pasos: [...pasos, `error: ${e?.message || e}`] };
    }
  }, idSerializado, groupId);
}

// /mbot image delete, respondiendo a una imagen del bot: la borra para todos.
async function borrarImagen(message, client) {
  if (!message.hasQuotedMsg) {
    return { texto: "💡 Respondé (reply) a la imagen que querés borrar con `/mbot image delete`." };
  }
  const groupId = chatDe(message);
  const idCitado = message._data?.quotedStanzaID;
  const registrada = idCitado && imagenesEnviadas.get(idCitado);
  let mensaje = registrada && registrada.groupId === groupId ? registrada.mensaje : null;
  if (!mensaje && idCitado) {
    const part = message._data?.quotedParticipant;
    mensaje = await buscarImagenDelBot(client, idCitado, groupId, typeof part === "string" ? part : part?._serialized);
  }
  console.log(`🎨 [live] Borrar imagen: citada=${idCitado || "(sin id)"} · en memoria=${Boolean(registrada)} · encontrada=${Boolean(mensaje)} · registradas=${imagenesEnviadas.size}`);

  if (!mensaje) {
    return { texto: "❌ Solo puedo borrar imágenes que dibujé yo." };
  }
  try {
    const r = await borrarParaTodos(client, mensaje.id._serialized, groupId);
    console.log(`🎨 [live] Borrado de ${idCitado}: ${r?.ok ? "ok" : "falló"} · ${(r?.pasos || []).join(" → ")}`);
    if (r?.ok) {
      imagenesEnviadas.delete(idCitado);
      return null;
    }
  } catch (e) {
    console.warn("⚠️ [live] No pude borrar la imagen:", e.message);
  }
  return { texto: "⚠️ No pude borrarla. Si pasó mucho tiempo, WhatsApp ya no deja borrar para todos; si no, avisá al admin del bot." };
}

module.exports = {
  esPedidoDeImagen,
  comandoImagen,
  registrarImagenEnviada,
  textoDeMensaje,
  limpiarKeysInactivas,
  enviarRecordatorios,
  // Para tests
  _memoria: { recuerdos, recordar, olvidar, MEMORIA },
  esRespuestaLLM,
  preguntaDelMensaje,
  responder,
  comandoLlm,
  comandoLive,
  comandoModelos,
};
