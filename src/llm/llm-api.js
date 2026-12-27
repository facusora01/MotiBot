// Keys de IA que la gente comparte con el bot (por ahora solo Claude). A
// diferencia de los agentes de la comunidad, acá el bot habla directo con la
// API del proveedor usando la key del dueño, así que la key es lo más delicado
// que pasa por este módulo: se guarda cifrada, nunca se loguea, nunca va en un
// mensaje de error y nunca se le manda al modelo.
const crypto = require("crypto");
const Anthropic = require("@anthropic-ai/sdk");
const K = Anthropic.default || Anthropic;

const PROVIDERS = {
  claude: { nombre: "Claude (Anthropic)", modeloDefault: "claude-haiku-5-5", prefijoKey: "sk-ant-" },
};

const RE_MODELO = /^[A-Za-z0-9._:-]{1,64}$/;
const MAX_TOKENS = 1024;
// Los modelos 5.x piensan aunque no se lo pidan, y el pensamiento entra en
// max_tokens: con 1024 la respuesta puede salir cortada o vacía. Para una
// charla de WhatsApp alcanza con esfuerzo bajo. Haiku 4.5 rechaza `effort`.
const PIENSA = /^claude-(opus|sonnet|haiku|fable|mythos)-5/;

// Esfuerzo (output_config.effort): lo aceptan Sonnet 4.6, Opus 4.5 en adelante
// y los 5.x; Haiku 4.5 y Sonnet 4.5 lo rechazan con un 400. Se ofrecen solo
// los tres niveles que aceptan todos.
const ESFUERZOS = ["low", "medium", "high"];
const ACEPTA_ESFUERZO = /^claude-(opus-4-[5-9]|sonnet-4-6|(opus|sonnet|haiku|fable|mythos)-5)/;
const aceptaEsfuerzo = (model) => ACEPTA_ESFUERZO.test(String(model));

// El esfuerzo que se manda de verdad, o null si el modelo no lo acepta. Sin
// uno guardado (o con uno de otro modelo), bajo para los que piensan solos y
// alto (el default de la API) para el resto: lo mismo que se mandaba antes.
function esfuerzoDe(model, guardado) {
  if (!aceptaEsfuerzo(model)) return null;
  if (ESFUERZOS.includes(guardado)) return guardado;
  return PIENSA.test(model) ? "low" : "high";
}

// Más esfuerzo es más pensamiento, y el pensamiento entra en max_tokens: con
// 4096 un esfuerzo alto se queda sin lugar para contestar.
const TOPE_PIENSA = { low: 4096, medium: 8192, high: 16000 };
const maxTokens = (model, esfuerzo) => (PIENSA.test(model) ? TOPE_PIENSA[esfuerzoDe(model, esfuerzo)] : MAX_TOKENS);
const TIMEOUT = 60_000;

// El secreto se lee en cada llamada y no al cargar el módulo: los tests lo
// setean después del require. Si no es base64 de 32 bytes justos, las keys
// quedan apagadas en vez de cifrar con algo flojo.
function secreto() {
  const b64 = String(process.env.LLM_KEY_SECRET || "").trim();
  if (!b64) return null;
  const buf = Buffer.from(b64, "base64");
  return buf.length === 32 ? buf : null;
}

function habilitado() {
  return secreto() !== null;
}

// AES-256-GCM: el tag hace que un cifrado adulterado tire en vez de devolver
// basura. El "v1." deja lugar para cambiar el esquema sin romper lo guardado.
function cifrar(texto) {
  const k = secreto();
  if (!k) throw new Error("sin secreto");
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([c.update(String(texto), "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(".");
}

function descifrar(s) {
  const k = secreto();
  if (!k) throw new Error("sin secreto");
  const partes = String(s).split(".");
  if (partes.length !== 4 || partes[0] !== "v1") throw new Error("formato inválido");
  const [, iv, tag, ct] = partes.map(p => Buffer.from(p, "base64"));
  if (iv.length !== 12 || tag.length !== 16) throw new Error("formato inválido");
  const d = crypto.createDecipheriv("aes-256-gcm", k, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

// Lo único de la key que se muestra: alcanza para que el dueño reconozca cuál
// es, no para usarla.
function pista(key) {
  return `${key.slice(0, 7)}…${key.slice(-4)}`;
}

// Para avisar si alguien pegó una key donde no debía (en un grupo).
function pareceKey(texto) {
  return /sk-ant-[A-Za-z0-9_-]{10,}/.test(texto);
}

// Para los logs que muestran lo que escribió alguien: la key no tiene que
// quedar en los logs de PM2 aunque el comando reviente.
function taparKeys(texto) {
  return String(texto ?? "").replace(/sk-ant-[A-Za-z0-9_-]+/g, "sk-ant-[oculta]");
}

// La API de Anthropic quiere el system aparte y que la charla arranque con el
// usuario. La memoria de live puede arrancar con una respuesta del bot, así
// que en ese caso se le antepone un turno de usuario de relleno.
function armarPedido(mensajes) {
  const system = mensajes.filter(m => m.role === "system").map(m => m.content).join("\n\n");
  const messages = mensajes.filter(m => m.role !== "system").map(m => ({ role: m.role, content: m.content }));
  if (messages[0]?.role === "assistant") messages.unshift({ role: "user", content: "(sigue la charla)" });
  return { system, messages };
}

function cliente(provider, key) {
  if (!PROVIDERS[provider]) throw new Error("error");
  return new K({ apiKey: key, timeout: TIMEOUT, maxRetries: 1 });
}

// Traduce el error del SDK a un código corto. Solo se loguea la clase y el
// status: el error crudo puede traer headers o el pedido, y ahí podría
// aparecer la key.
function codigo(e) {
  console.warn(`⚠️ [llm-api] ${e?.constructor?.name || "Error"} ${e?.status ?? ""}`.trimEnd());
  if (e instanceof K.AuthenticationError || e instanceof K.PermissionDeniedError) return "key inválida";
  if (e instanceof K.RateLimitError || e?.status === 529) return "saturado";
  if (e instanceof K.APIConnectionTimeoutError) return "timeout";
  if (e instanceof K.NotFoundError) return "no encontrado";
  // 400/413: lo que mandamos no le sirvió (archivo muy grande, PDF con
  // demasiadas páginas, búsqueda web apagada...). live.js lo trata aparte.
  if (e instanceof K.BadRequestError || e?.status === 413) return "pedido inválido";
  return "error";
}

// Pedido mínimo que no gasta tokens: solo confirma que la key sirve.
async function validarKey(provider, key) {
  try {
    await cliente(provider, key).models.list({ limit: 1 });
    return true;
  } catch (e) {
    throw new Error(codigo(e) === "key inválida" ? "key inválida" : "error");
  }
}

async function validarModelo(provider, key, model) {
  if (!RE_MODELO.test(String(model))) throw new Error("modelo inválido");
  try {
    await cliente(provider, key).models.retrieve(model);
    return true;
  } catch (e) {
    const c = codigo(e);
    throw new Error(c === "no encontrado" ? "modelo inválido" : c === "key inválida" ? c : "error");
  }
}

// Vueltas de herramientas por pregunta. En la última se le sacan las
// herramientas (tool_choice none) para que conteste con lo que juntó.
const MAX_VUELTAS = 5;

// Herramienta de Anthropic (la versión que acepta también Haiku 4.5), con
// tope de búsquedas por pregunta para que no se dispare el gasto.
const BUSQUEDA_WEB = { type: "web_search_20250305", name: "web_search", max_uses: 3 };

// `herramientas` (opcional) = { definiciones, ejecutar(nombre, args) } de
// tools.js. Lo que devuelven vuelve al modelo como tool_result; lo único que
// llega al grupo es el texto final.
// El bloque de Anthropic para un archivo de leerAdjunto (live.js).
function bloqueAdjunto(a) {
  if (a.tipo === "image") return { type: "image", source: { type: "base64", media_type: a.mime, data: a.data } };
  if (a.tipo === "pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: a.data }, title: a.nombre };
  return { type: "document", source: { type: "text", media_type: "text/plain", data: a.texto }, title: a.nombre };
}

// Copia de la charla con cache_control en el último bloque del último
// mensaje: en el loop de herramientas cada vuelta lee de la caché lo que mandó
// la anterior. Copia y no muta, así la marca de la vuelta anterior no queda
// pegada (habría una por vuelta y el tope de Anthropic es 4).
function conCola(messages) {
  const ultimo = messages[messages.length - 1];
  if (!ultimo) return messages;
  const content = typeof ultimo.content === "string" ? [{ type: "text", text: ultimo.content }] : ultimo.content;
  // Un bloque de texto vacío no acepta cache_control.
  const i = content.findLastIndex(b => !(b.type === "text" && !b.text));
  if (i < 0) return messages;
  const marcado = content.map((b, j) => (j === i ? { ...b, cache_control: { type: "ephemeral" } } : b));
  return [...messages.slice(0, -1), { ...ultimo, content: marcado }];
}

async function preguntar({ provider, model, key, esfuerzo = null }, mensajes, herramientas = null, adjuntos = []) {
  if (!RE_MODELO.test(String(model))) throw new Error("error");
  // Sin system no se manda el campo: un system vacío no aporta nada.
  const { system, messages } = armarPedido(mensajes);
  // Los archivos de la charla van al principio, en un turno propio y con
  // cache_control: así en las preguntas que siguen Anthropic los lee de la
  // caché (más barato) en vez de cobrarlos enteros cada vez.
  if (adjuntos?.length) {
    const bloques = adjuntos.map(bloqueAdjunto);
    bloques[bloques.length - 1].cache_control = { type: "ephemeral" };
    messages.unshift({ role: "user", content: [...bloques, { type: "text", text: `(Archivos compartidos en esta charla: ${adjuntos.map((a) => a.nombre).join(", ")}.)` }] });
  }
  const api = cliente(provider, key);
  const effort = esfuerzoDe(model, esfuerzo);
  const tope = maxTokens(model, esfuerzo);
  // Con más esfuerzo tarda más: un timeout corta la respuesta pero Anthropic
  // igual la cobra. ~15 ms por token de tope, nunca menos que el de siempre.
  const timeout = Math.max(TIMEOUT, tope * 15);

  // La búsqueda web la corre Anthropic (nuestro server no hace ningún pedido
  // afuera) y se cobra a la key del dueño: tools.js la prende solo por privado.
  let lista = [...(herramientas?.definiciones || []), ...(herramientas?.web ? [BUSQUEDA_WEB] : [])];

  for (let vuelta = 1; ; vuelta++) {
    const conTools = lista.length
      ? { tools: lista, ...(vuelta === MAX_VUELTAS && { tool_choice: { type: "none" } }) }
      : {};
    let resp;
    try {
      // Breakpoints: el de los archivos y el de la cola, nada más.
      resp = await api.messages.create({
        model, max_tokens: tope, ...(effort && { output_config: { effort } }),
        ...(system && { system }), messages: conCola(messages), ...conTools,
      }, { timeout });
    } catch (e) {
      const c = codigo(e);
      // La búsqueda web puede estar apagada en la organización de la key: se
      // reintenta una vez sin ella. Solo en la primera vuelta, que todavía no
      // hay resultados de búsqueda en la charla.
      if (c === "pedido inválido" && vuelta === 1 && lista.includes(BUSQUEDA_WEB)) {
        lista = lista.filter(t => t !== BUSQUEDA_WEB);
        vuelta--;
        continue;
      }
      throw new Error(c === "no encontrado" ? "error" : c);
    }
    if (resp.stop_reason === "refusal") throw new Error("rechazo");

    // Desde que el modelo buscó en la web, tools.js decide qué herramientas
    // quedan para el resto del turno (y deja de ejecutar las que sacó). Antes
    // de correr los pedidos de esta misma respuesta.
    if (herramientas?.trasWeb && resp.content.some((b) => b.type === "server_tool_use" && b.name === "web_search")) {
      lista = herramientas.trasWeb(lista);
    }

    // La búsqueda web hizo una pausa larga: se reenvía tal cual y sigue sola.
    if (resp.stop_reason === "pause_turn" && vuelta < MAX_VUELTAS) {
      messages.push({ role: "assistant", content: resp.content });
      continue;
    }

    const pedidos = resp.content.filter(b => b.type === "tool_use");
    if (resp.stop_reason !== "tool_use" || !pedidos.length || !herramientas || vuelta >= MAX_VUELTAS) {
      const texto = resp.content.filter(b => b.type === "text").map(b => b.text).join("");
      // Se le fue todo pensando: mejor un error que mandar "…" firmado.
      if (!texto.trim() && resp.stop_reason === "max_tokens") throw new Error("error");
      return texto;
    }
    // Todos los resultados van juntos en un solo turno de usuario. Una
    // herramienta que revienta vuelve como error al modelo, no corta la charla.
    messages.push({ role: "assistant", content: resp.content });
    const resultados = [];
    for (const p of pedidos) {
      let r;
      try { r = await herramientas.ejecutar(p.name, p.input); } catch (e) {
        console.warn(`⚠️ [llm-api] La herramienta ${p.name} falló:`, e.message);
        r = { error: true, texto: "La herramienta falló. Probá de nuevo más tarde." };
      }
      resultados.push({ type: "tool_result", tool_use_id: p.id, content: taparKeys(r.texto), ...(r.error && { is_error: true }) });
    }
    messages.push({ role: "user", content: resultados });
  }
}

module.exports = {
  PROVIDERS, habilitado, cifrar, descifrar, pista, pareceKey, taparKeys, armarPedido,
  validarKey, validarModelo, preguntar, maxTokens, aceptaEsfuerzo, esfuerzoDe,
};
