// Los comandos andan en español y en inglés. Por dentro, la lógica usa un solo
// nombre por comando (los de commands.js, panel.js y live.js); este módulo
// traduce el mensaje apenas llega: el alias del otro idioma pasa a su nombre
// interno y todo lo demás queda igual (incluido el texto libre de /admin say,
// /mbot image <descripción> o /new). El menú de ayuda muestra un solo nombre
// por comando. Los alias no pueden pisar el nombre interno de otro comando.

// Sin tildes ni mayúsculas: "Cumpleaños" y "cumpleanos" son la misma palabra.
const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// /mbot <sub>
const MBOT = {
  phrases: "frases",
  models: "modelos",
  // Al revés: /mbot image ya es el nombre interno; el español es el alias.
  imagen: "image",
  frase: "phrase",
  ayuda: "help",
  estado: "status",
  hora: "time",
  agregar: "add",
  quitar: "remove",
  lista: "list",
  idioma: "lang",
  usar: "use",
  reloj: "clock",
  frecuencia: "freq",
  key: "llave",
};

// Comandos de la raíz (/new, /add, /birthday...). "/add" es guardar el mensaje
// citado: no tiene nada que ver con "/mbot add" (agregar), por eso su alias es
// "guardar" y no "agregar".
const RAIZ = {
  nueva: "new",
  guardar: "add",
  cumple: "birthday",
  cumpleanos: "birthday",
};

// /admin <sub>
const ADMIN = {
  enable: "alta",
  disable: "baja",
};

// Prender y apagar, en el argumento de los comandos que los llevan.
const ONOFF = { prender: "on", activar: "on", apagar: "off", desactivar: "off" };

// Argumento de cada /mbot <sub> (ya con el sub en su nombre interno).
const ARGS = {
  phrase: ONOFF,
  frases: ONOFF,
  image: ONOFF,
  live: { apagar: "off", desactivar: "off" },
  llm: { agregar: "add", quitar: "remove" },
  use: { personalizada: "custom", clasica: "default", classic: "default" },
  llave: { new: "nueva" },
};

// Traduce la palabra que está en la posición i de las palabras (sin contar
// los espacios, que se conservan tal cual).
function traducir(partes, i, tabla) {
  const k = i * 2;
  if (k >= partes.length) return;
  const nueva = tabla[norm(partes[k])];
  if (nueva) partes[k] = nueva;
}

function palabra(partes, i) {
  return norm(partes[i * 2] || "");
}

function traducirComando(body) {
  const texto = String(body || "");
  const lider = texto.match(/^\s*/)[0];
  // Palabras en las posiciones pares, espacios en las impares.
  const partes = texto.slice(lider.length).split(/(\s+)/);
  const cmd = palabra(partes, 0);
  const total = partes.filter((p, i) => i % 2 === 0 && p).length;
  const raiz = cmd.startsWith("/") ? RAIZ[cmd.slice(1)] : undefined;

  if (cmd === "/mbot") {
    // "/mbot delete my data [confirm]" = "/mbot borrar mis datos [confirmar]".
    if (palabra(partes, 1) === "delete" && palabra(partes, 2) === "my" && palabra(partes, 3) === "data") {
      partes[2] = "borrar";
      partes[4] = "mis";
      partes[6] = "datos";
      traducir(partes, 4, { confirm: "confirmar" });
    } else if (palabra(partes, 1) === "borrar" && palabra(partes, 2) === "mis" && palabra(partes, 3) === "datos") {
      traducir(partes, 4, { confirm: "confirmar" });
    } else {
      traducir(partes, 1, MBOT);
      // Solo si es la última palabra: "/mbot imagen apagar la luz" es una
      // descripción, no el interruptor.
      const args = ARGS[palabra(partes, 1)];
      if (args && total === 3) traducir(partes, 2, args);
    }
  } else if (cmd === "/admin") {
    traducir(partes, 1, ADMIN);
    const sub = palabra(partes, 1);
    if (sub === "delete" || sub === "borrar") traducir(partes, 2, { disabled: "bajas" });
    // "confirm" al final de los comandos que piden confirmación.
    if (["delete", "borrar", "leave", "salir"].includes(sub)) {
      for (let i = 2; i <= 3; i++) traducir(partes, i, { confirm: "confirmar" });
    }
    if (["phrase", "frase", "frases"].includes(sub)) traducir(partes, 2, ONOFF);
  } else if (raiz || cmd === "/birthday" || cmd === "/ideas") {
    if (raiz) partes[0] = "/" + raiz;
    const real = raiz || cmd.slice(1);
    if ((real === "birthday" || real === "ideas") && total === 2) traducir(partes, 1, { lista: "list" });
  } else {
    return texto;
  }

  return lider + partes.join("");
}

// Palabras de comando en el otro idioma, para que el modo live no las confunda
// con una pregunta ("@MotiBot ayuda" es un comando, no algo para el LLM).
const PALABRAS_EN = [...Object.keys(MBOT), ...Object.keys(RAIZ), "cumpleaños", "delete", "llave"];

// Para comandoDeArroba (index.js): "@MotiBot cumple ..." va a "/cumple ...",
// no a "/mbot cumple ...".
const PALABRAS_RAIZ = [...Object.keys(RAIZ), "cumpleaños"];

// Alias en español que también son palabras de todos los días. Después de
// "@MotiBot" con el live prendido, "hora de irnos?" o "lista de compras" son
// preguntas, no comandos: cuentan como comando solo si van solas o seguidas
// de un argumento de comando (on/off, lista, @persona, un número, es/en...).
const AMBIGUAS = new Set(["frase", "ayuda", "estado", "hora", "agregar", "quitar", "lista", "idioma", "usar",
  "reloj", "frecuencia", "nueva", "guardar", "cumple", "cumpleanos"]);
const ARG_DE_COMANDO = /^(@|\d)|^(on|off|prender|apagar|activar|desactivar|lista|list|nueva|new|es|en|custom|default|personalizada|clasica|classic)$/;

function pareceCharla(resto) {
  const p = String(resto || "").trim().split(/\s+/);
  if (!AMBIGUAS.has(norm(p[0]))) return false;
  return p.length > 2 || (p.length === 2 && !ARG_DE_COMANDO.test(norm(p[1])));
}

module.exports = { traducirComando, pareceCharla, PALABRAS_EN, PALABRAS_RAIZ, MBOT, RAIZ, ADMIN, ARGS };
