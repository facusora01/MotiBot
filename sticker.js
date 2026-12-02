// /mbot sticker: arma stickers propios, sin pasar por el conversor de WhatsApp
// Web (WAWebImageUtils.toWebpSticker), que deja el recuadro blanco. ffmpeg
// convierte a WebP 512x512 con fondo transparente; como sale ya en WebP,
// whatsapp-web.js lo manda tal cual y solo le agrega el nombre "Motibot".
//
// Un solo comando, el tipo sale del archivo:
//   imagen            → sticker estático
//   video o GIF mudo  → sticker animado
//   video con audio   → sticker animado con sonido (campo stickerAudio, ver index.js)
const fs = require("fs").promises;
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const FFMPEG = process.env.FFMPEG_PATH || require("ffmpeg-static");

// Los archivos que manda la gente nunca se guardan: se usan y se descartan.
// ffmpeg necesita leerlos de un archivo (un mp4 puede tener el índice al
// final), así que van a una carpeta temporal que se borra al terminar. En
// Linux esa carpeta está en /dev/shm, en RAM: nunca tocan el disco. Y al
// arrancar se borra lo que haya quedado si el proceso se cayó a mitad.
const TEMP = require("fs").existsSync("/dev/shm") ? "/dev/shm" : os.tmpdir();
const PREFIJO = "motibot-sticker-";
for (const f of require("fs").readdirSync(TEMP)) {
  if (f.startsWith(PREFIJO)) require("fs").rmSync(path.join(TEMP, f), { recursive: true, force: true });
}

const NOMBRE = "Motibot";
// Segundos de animación, y de audio: los dos duran lo mismo para no
// desfasarse. 10 s es el tope de WhatsApp para un sticker animado; un sticker
// con sonido hecho en Android trae animación y audio de 10 s y suena bien.
const DURACION = 10;
const MAX_ENTRADA = 16 * 1024 * 1024; // bytes del archivo original
const TIMEOUT = 60 * 1000; // un intento de 10 s de un 1080p tarda ~16 s en el server
// Límites de WhatsApp: más grande que esto, el sticker no se muestra.
const MAX_ESTATICO = 100 * 1024;
const MAX_ANIMADO = 500 * 1024;
// Pico de volumen por debajo del cual el audio cuenta como silencio. Ceros
// puros dan -91 dB; un ruido de fondo apenas audible ronda -50.
const SILENCIO_DB = -60;

// El demuxer va fijo según el tipo: ffmpeg nunca adivina el formato. Así un
// "video" que en realidad es una playlist HLS (que podría leer archivos del
// server) no se abre.
const DEMUXER = {
  "image/jpeg": "jpeg_pipe",
  "image/png": "png_pipe",
  "image/webp": "webp_pipe",
  "image/gif": "gif",
  "video/mp4": "mov",
  "video/quicktime": "mov",
  "video/3gpp": "mov",
};

// Recorte 1:1 al centro: la imagen llena todo el sticker. Con relleno
// transparente, una foto vertical u horizontal quedaba chica.
const AJUSTE =
  "scale=512:512:force_original_aspect_ratio=increase,crop=512:512,format=rgba";

// ffmpeg parsea archivos de cualquiera con decodificadores escritos en C. Si
// un archivo armado lograra explotarlo, que no encuentre nada: en el server
// corre adentro de bwrap, sin red, sin el entorno del bot y viendo solo su
// binario y la carpeta temporal de este sticker (ni el .env, ni la base, ni
// la sesión de WhatsApp, ni ~/.ssh). Muere si muere el bot.
const BWRAP = "/usr/bin/bwrap";
const PRODUCCION = process.env.NODE_ENV === "production";
// Que esté instalado no alcanza: si el sistema no deja crear namespaces sin
// root (pasa en los runners de GitHub), bwrap falla. Se prueba una vez.
const HAY_BWRAP = (() => {
  if (!require("fs").existsSync(BWRAP)) return false;
  try {
    require("child_process").execFileSync(BWRAP, comandoFfmpeg(["-version"], os.tmpdir(), true)[1],
      { stdio: "ignore", timeout: 10000, env: {} });
    return true;
  } catch { return false; }
})();
if (!HAY_BWRAP) {
  console.warn(PRODUCCION
    ? "🛑 [sticker] No está bwrap (apt install bubblewrap): no armo stickers sin sandbox."
    : "⚠️ [sticker] Sin bwrap: ffmpeg corre sin sandbox (solo fuera de producción).");
}

// [programa, argumentos] para correr ffmpeg con args, que solo puede tocar dir.
function comandoFfmpeg(args, dir, conBwrap = HAY_BWRAP) {
  if (!conBwrap) return [FFMPEG, args];
  return [BWRAP, [
    "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    // /dev y /proc primero: la carpeta del sticker vive en /dev/shm, y un
    // --dev posterior la taparía.
    "--dev", "/dev", "--proc", "/proc",
    "--ro-bind", FFMPEG, FFMPEG,
    "--bind", dir, dir,
    "--", FFMPEG, ...args,
  ]];
}

// Devuelve el stderr: con nivel "info" ahí vienen los resultados de filtros
// como volumedetect. dir: la única carpeta que ffmpeg puede ver.
function ffmpeg(args, dir, nivel = "error") {
  return new Promise((resolve, reject) => {
    if (!HAY_BWRAP && PRODUCCION) return reject(new Error("sin sandbox (falta bwrap)"));
    const [programa, argv] = comandoFfmpeg(["-hide_banner", "-loglevel", nivel, "-y", ...args], dir);
    execFile(programa, argv,
      // Sin el entorno del bot, también sin bwrap. SystemRoot solo existe en
      // Windows, donde ffmpeg lo necesita para arrancar.
      { timeout: TIMEOUT, maxBuffer: 1024 * 1024, windowsHide: true,
        env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {} },
      (err, _out, stderr) => err ? reject(new Error(String(stderr || err.message).trim().split("\n").pop())) : resolve(String(stderr)));
  });
}

function tipoBase(mimetype) {
  return String(mimetype || "").split(";")[0].trim().toLowerCase();
}

// media = { mimetype, data (base64) } como lo da downloadMedia().
// Devuelve { webp, audio? } en base64. audio = ogg/opus, solo si se pidió
// sonido y el video lo tiene.
async function armarSticker(media, { sonido = false } = {}) {
  const tipo = tipoBase(media?.mimetype);
  const demuxer = DEMUXER[tipo];
  if (!demuxer) throw new Error("formato no soportado");
  const entrada = Buffer.from(media.data || "", "base64");
  if (!entrada.length) throw new Error("archivo vacío");
  if (entrada.length > MAX_ENTRADA) throw new Error("archivo muy grande");

  const animado = !tipo.startsWith("image/") || tipo === "image/gif";
  const dir = await fs.mkdtemp(path.join(TEMP, PREFIJO));
  const src = path.join(dir, "in");
  const out = path.join(dir, "out.webp");
  // -threads 1 a la entrada y a la salida: un video 1080p pasa de ~150 MB a
  // ~55 MB de RAM, a cambio de ~1 s más. El server tiene poca memoria.
  const leer = ["-threads", "1", "-protocol_whitelist", "file", "-f", demuxer, "-i", src, "-threads", "1"];

  try {
    await fs.writeFile(src, entrada);

    let webp, duracion;
    // Se baja la calidad, y en los animados también los cuadros por segundo y,
    // como último recurso, la duración, hasta que entre en el límite de WhatsApp. Un video con
    // mucho detalle no entra a 15 fps ni con la calidad al mínimo.
    const intentos = animado
      ? [[15, 50, DURACION], [10, 30, DURACION], [10, 5, DURACION], [8, 0, DURACION], [8, 0, 7], [6, 0, 5]]
      : [[0, 80], [0, 60], [0, 40], [0, 20]];
    for (const [fps, q, seg] of intentos) {
      await ffmpeg(animado
        ? [...leer, "-t", String(seg), "-vf", `fps=${fps},${AJUSTE}`, "-an",
           "-c:v", "libwebp", "-q:v", String(q), "-compression_level", "4", "-loop", "0", "-f", "webp", out]
        : [...leer, "-frames:v", "1", "-vf", AJUSTE,
           "-c:v", "libwebp", "-q:v", String(q), "-compression_level", "4", "-f", "webp", out], dir);
      webp = await fs.readFile(out);
      duracion = seg;
      if (webp.length <= (animado ? MAX_ANIMADO : MAX_ESTATICO)) break;
      webp = null;
    }
    if (!webp) throw new Error("no entra en el tamaño de un sticker");

    let audio = null;
    if (sonido && animado) {
      const ogg = path.join(dir, "out.ogg");
      try {
        // Un video "sin sonido" muchas veces trae la pista igual, en silencio
        // (grabado muteado, o editado). Sin esto salía un sticker con sonido
        // que no suena. Sin pista, ffmpeg falla acá y cae al catch.
        const info = await ffmpeg([...leer, "-t", String(duracion), "-vn", "-af", "volumedetect", "-f", "null", "-"], dir, "info");
        const pico = Number(info.match(/max_volume:\s*(-?[\d.]+|-inf) dB/)?.[1]?.replace("-inf", "-Infinity"));
        if (!(pico > SILENCIO_DB)) throw new Error("audio en silencio");
        // Como los audios de los stickers con sonido de Android: opus mono a
        // 48 kHz, perfil de voz, ~32 kbps, sin metadatos.
        // Mismo corte que la animación que entró (puede haberse acortado).
        await ffmpeg([...leer, "-t", String(duracion), "-vn", "-map_metadata", "-1", "-ac", "1", "-ar", "48000",
          "-c:a", "libopus", "-application", "voip", "-b:a", "32k", "-avoid_negative_ts", "make_zero", "-f", "ogg", ogg], dir);
        const a = await fs.readFile(ogg);
        if (a.length > 200) audio = a.toString("base64"); // ogg vacío = sin pista de audio
      } catch { /* el video no tiene audio, o está en silencio */ }
    }

    return { webp: webp.toString("base64"), audio, animado };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const USO =
  "🖼️ *Stickers*\n\n" +
  "Mandá una foto, video o GIF con `/mbot sticker` de epígrafe, o respondé uno con `/mbot sticker`.\n\n" +
  "▸ Foto → sticker\n" +
  "▸ Video o GIF → sticker animado (con su audio, si tiene)";

function esPedidoDeSticker(message) {
  return /^\/mbot\s+sticker(\s|$)/i.test(String(message.body || "").trim());
}

// Una conversión a la vez y solo con memoria libre: el pico es ~130 MB
// (ffmpeg ~55, el archivo en /dev/shm hasta 16, y la copia en base64 y en
// Buffer que tiene node). Si el server anda justo, se avisa en vez de
// empujarlo a swap o a que el OOM killer mate algo.
const MIN_LIBRE = 300 * 1024 * 1024;

// Los pedidos que llegan mientras se arma otro esperan su turno en una cola,
// y al que pide se le dice su posición y cuánto falta más o menos. En la cola
// solo está el mensaje: el archivo se baja recién cuando le toca.
const MAX_COLA = 10;
const cola = []; // { tarea, resolve, animado }
let actual = null; // el que se está armando: { animado, inicio }
// ms que tarda un sticker de punta a punta (bajarlo, convertirlo y mandarlo),
// por tipo: una foto tarda segundos y un video con audio casi un minuto, y
// con un solo promedio una foto previa hacía prometer la mitad del tiempo.
// Se ajustan con cada uno.
const promedio = { estatico: 8 * 1000, animado: 45 * 1000 };
const estimado = (animado) => promedio[animado ? "animado" : "estatico"];

function siguiente() {
  if (actual || !cola.length) return;
  const { tarea, resolve, animado } = cola.shift();
  actual = { animado, inicio: Date.now() };
  tarea().then(resolve, (e) => resolve({ error: e })).finally(() => { actual = null; siguiente(); });
}

// Corre tarea() cuando le toca. Si tiene que esperar, avisar(posición, ms
// estimados hasta tener el sticker) antes de quedarse esperando.
function ponerEnCola(tarea, avisar, animado = false) {
  if (actual || cola.length) {
    if (cola.length >= MAX_COLA) return Promise.resolve({ lleno: true });
    const resta = actual ? Math.max(estimado(actual.animado) - (Date.now() - actual.inicio), 3000) : 0;
    avisar?.(cola.length + 1, [...cola, { animado }].reduce((ms, c) => ms + estimado(c.animado), resta));
  }
  return new Promise((resolve) => { cola.push({ tarea, resolve, animado }); siguiente(); });
}

function anotarDuracion(ms, animado) {
  const tipo = animado ? "animado" : "estatico";
  promedio[tipo] = Math.round(promedio[tipo] * 0.7 + ms * 0.3);
}

const enPalabras = (ms) => ms < 60000 ? `${Math.max(5, Math.round(ms / 5000) * 5)} segundos` : `${Math.round(ms / 60000)} min`;

// Devuelve { texto } o { webp, audio? }. avisar(texto) contesta enseguida,
// para decirle al que pide que está en la cola. enviar(r) manda el sticker
// (lo da index.js) y corre adentro del turno: subir el audio y mandarlo es
// parte de lo que espera el que sigue, y del tiempo que se le promete.
async function comandoSticker(message, { avisar, enviar } = {}) {
  if (String(message.body || "").trim().split(/\s+/).length > 2) return { texto: USO };

  let fuente = message.hasMedia ? message : null;
  if (!fuente && message.hasQuotedMsg) {
    try {
      const q = await message.getQuotedMessage();
      if (q?.hasMedia) fuente = q;
    } catch { /* el citado ya no está en la página */ }
  }
  if (!fuente) return { texto: USO };

  const d = fuente._data || {};
  if (d.size > MAX_ENTRADA) return { texto: "❌ Ese archivo es muy pesado. Probá con uno de menos de 16 MB." };

  // Lo que se ve antes de bajarlo: video o GIF tarda como animado.
  const animado = d.type === "video" || d.isGif || /^video\/|gif/.test(String(d.mimetype || ""));
  const r = await ponerEnCola(async () => {
    const inicio = Date.now();
    const s = await armarDesde(fuente, d);
    if (s.webp) await enviar?.(s);
    // Rehacer un sticker no pasa por ffmpeg: no cuenta para el promedio.
    if (s.webp && !s.rehecho) anotarDuracion(Date.now() - inicio, s.animado);
    return s;
  }, (pos, ms) =>
    avisar?.(`⏳ Estoy armando otro sticker. Te anoté en la cola: estás *${pos}°*. Te lo mando en unos ${enPalabras(ms)}.`), animado);
  if (r.lleno) return { texto: "⏳ Hay muchos stickers en la cola. Probá en un ratito." };
  if (r.error) {
    console.error("❌ Error armando sticker:", r.error.message);
    return { texto: "❌ No pude armar ese sticker. Probá con otro archivo." };
  }
  return r;
}

async function armarDesde(fuente, d) {
  if (os.freemem() < MIN_LIBRE) return { texto: "⏳ El server anda justo de memoria, probá en un ratito." };
  // La bajada de archivos.js: la de la librería falla con algunos videos.
  const media = await require("./archivos").bajar(fuente);
  if (!media) return { texto: "❌ No pude bajar ese archivo. Probá mandarlo de nuevo." };
  // Un sticker se rehace tal cual (animación y sonido incluidos): solo
  // cambia el nombre a Motibot. ffmpeg no lee WebP animado, y así el audio
  // es el mismo que subió el que lo creó.
  if (fuente.type === "sticker" && tipoBase(media.mimetype) === "image/webp") {
    return { webp: media.data, animado: Boolean(d.isAnimated), stickerAudio: d.stickerAudio || null, rehecho: true };
  }
  if (!DEMUXER[tipoBase(media.mimetype)]) return { texto: "❌ Solo puedo hacer stickers de fotos, videos y GIFs." };
  return armarSticker(media, { sonido: true });
}

module.exports = { armarSticker, comandoFfmpeg, comandoSticker, ponerEnCola, esPedidoDeSticker, NOMBRE, USO };
