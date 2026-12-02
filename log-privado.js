// Datos personales fuera de los logs de PM2 (ISO 27701, A.8.11).
//
// Un chat privado se identifica por el teléfono de la persona (5491...@c.us)
// o por su lid. En el log alcanza con los últimos 4 dígitos para seguir un
// caso; el número entero no. Los grupos (@g.us) no son de una persona: van
// enteros, así se pueden buscar en la base.

// "5491122334455@c.us" → "…4455@c.us"; "123@g.us" queda igual.
function ocultarId(id) {
  const s = String(id ?? "");
  if (!s || s.endsWith("@g.us")) return s;
  return s.replace(/^[^@]*?(\d{0,4})(@.*)?$/, (_, fin, dominio = "") => `…${fin}${dominio}`);
}

// Todos los ids de persona (con o sin @dominio) dentro de un texto.
function ocultarIds(texto) {
  return String(texto ?? "").replace(/\b\d{6,}(@(c\.us|lid|s\.whatsapp\.net))?\b/g, (m) => ocultarId(m));
}

// Un chat para el log: un grupo por su nombre e id, un privado solo por su id
// tapado (su "nombre" es el de la persona).
function chatParaLog(groupId, nombre) {
  return String(groupId ?? "").endsWith("@g.us") ? `${nombre || "?"} (${groupId})` : ocultarId(groupId);
}

// De un comando, solo las dos primeras palabras ("/mbot live"): lo demás
// puede ser texto de la persona (una frase, una pregunta, un cumpleaños).
function comandoParaLog(body) {
  const palabras = String(body ?? "").trim().split(/\s+/);
  return palabras.slice(0, 2).join(" ") + (palabras.length > 2 ? " …" : "");
}

module.exports = { ocultarId, ocultarIds, chatParaLog, comandoParaLog };
