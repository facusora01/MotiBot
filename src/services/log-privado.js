// Datos personales fuera de los logs de PM2 (ISO 27701, A.8.11).
//
// Un chat privado se identifica por el teléfono de la persona (5491...@c.us)
// o por su lid. En el log alcanza con los últimos 4 dígitos para seguir un
// caso; el número entero no. Los grupos (@g.us) no son de una persona: van
// enteros, así se pueden buscar en la base. Los grupos viejos, en cambio,
// empiezan con el teléfono de quien los creó (5491...-1600000000@g.us): a ese
// se le tapa el teléfono y queda la marca de tiempo, que alcanza para buscarlo.

// "5491122334455@c.us" → "…4455@c.us"; "123@g.us" queda igual;
// "5491122334455-1600000000@g.us" → "…4455-1600000000@g.us".
function ocultarId(id) {
  const s = String(id ?? "");
  if (s.endsWith("@g.us")) return s.replace(/^\d*?(\d{0,4})-(?=\d+@g\.us$)/, "…$1-");
  if (!s) return s;
  return s.replace(/^[^@]*?(\d{0,4})(@.*)?$/, (_, fin, dominio = "") => `…${fin}${dominio}`);
}

// Todos los ids de persona o de grupo (con o sin @dominio) dentro de un texto.
function ocultarIds(texto) {
  return String(texto ?? "").replace(/\b\d{6,}(?:-\d+@g\.us|@(?:c\.us|lid|s\.whatsapp\.net|g\.us))?\b/g, (m) => ocultarId(m));
}

// Un chat para el log: un grupo por su nombre e id, un privado solo por su id
// tapado (su "nombre" es el de la persona).
function chatParaLog(groupId, nombre) {
  return String(groupId ?? "").endsWith("@g.us") ? `${nombre || "?"} (${ocultarId(groupId)})` : ocultarId(groupId);
}

// De un comando, solo las dos primeras palabras ("/mbot live"): lo demás
// puede ser texto de la persona (una frase, una pregunta, un cumpleaños).
function comandoParaLog(body) {
  const palabras = String(body ?? "").trim().split(/\s+/);
  return palabras.slice(0, 2).join(" ") + (palabras.length > 2 ? " …" : "");
}

// Hora del log en Argentina y en 24 h. El server corre en UTC, y "es-AR" sin
// opciones da ahí 12 h sin a. m./p. m.: las 18:16 salían como "09:16".
const HORA_AR = { timeZone: "America/Argentina/Buenos_Aires", hour12: false };
function horaParaLog(fecha = new Date(), { conFecha = false } = {}) {
  return conFecha ? fecha.toLocaleString("es-AR", HORA_AR) : fecha.toLocaleTimeString("es-AR", HORA_AR);
}

module.exports = { ocultarId, ocultarIds, chatParaLog, comandoParaLog, horaParaLog };
