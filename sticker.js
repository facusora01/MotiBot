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
const DURACION = 6; // segundos de animación
// Segundos de audio. El tope de WhatsApp para stickers animados es 5, y el
// relleno de opus puede pasar un poco lo que se corta: queda margen.
const AUDIO_MAX = 4.8;
const MAX_ENTRADA = 16 * 1024 * 1024; // bytes del archivo original
const TIMEOUT = 30 * 1000;
// Límites de WhatsApp: más grande que esto, el sticker no se muestra.
const MAX_ESTATICO = 100 * 1024;
const MAX_ANIMADO = 500 * 1024;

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

const AJUSTE =
  "scale=512:512:force_original_aspect_ratio=decrease,format=rgba," +
  "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000";

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args],
      { timeout: TIMEOUT, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, _out, stderr) => err ? reject(new Error(String(stderr || err.message).trim().split("\n").pop())) : resolve());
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

    let webp;
    // Se baja la calidad, y en los animados también los cuadros por segundo y
    // la duración, hasta que entre en el límite de WhatsApp. Un video con
    // mucho detalle no entra a 15 fps ni con la calidad al mínimo.
    const intentos = animado
      ? [[15, 50, DURACION], [10, 30, DURACION], [10, 5, DURACION], [8, 0, 4], [6, 0, 3]]
      : [[0, 80], [0, 60], [0, 40], [0, 20]];
    for (const [fps, q, seg] of intentos) {
      await ffmpeg(animado
        ? [...leer, "-t", String(seg), "-vf", `fps=${fps},${AJUSTE}`, "-an",
           "-c:v", "libwebp", "-q:v", String(q), "-compression_level", "4", "-loop", "0", "-f", "webp", out]
        : [...leer, "-frames:v", "1", "-vf", AJUSTE,
           "-c:v", "libwebp", "-q:v", String(q), "-compression_level", "4", "-f", "webp", out]);
      webp = await fs.readFile(out);
      if (webp.length <= (animado ? MAX_ANIMADO : MAX_ESTATICO)) break;
      webp = null;
    }
    if (!webp) throw new Error("no entra en el tamaño de un sticker");

    let audio = null;
    if (sonido && animado) {
      const ogg = path.join(dir, "out.ogg");
      try {
        // Como los audios de los stickers con sonido de Android: opus mono a
        // 48 kHz, perfil de voz, ~32 kbps, sin metadatos.
        await ffmpeg([...leer, "-t", String(AUDIO_MAX), "-vn", "-map_metadata", "-1", "-ac", "1", "-ar", "48000",
          "-c:a", "libopus", "-application", "voip", "-b:a", "32k", "-avoid_negative_ts", "make_zero", "-f", "ogg", ogg]);
        const a = await fs.readFile(ogg);
        if (a.length > 200) audio = a.toString("base64"); // ogg vacío = sin pista de audio
      } catch { /* el video no tiene audio */ }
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
let enCurso = 0;
const MAX_EN_CURSO = 1;

// Devuelve { texto } o { webp, audio? }. Lo manda index.js.
async function comandoSticker(message) {
  if (String(message.body || "").trim().split(/\s+/).length > 2) return { texto: USO };

  let fuente = message.hasMedia ? message : null;
  if (!fuente && message.hasQuotedMsg) {
    try {
      const q = await message.getQuotedMessage();
      if (q?.hasMedia) fuente = q;
    } catch { /* el citado ya no está en la página */ }
  }
  if (!fuente) return { texto: USO };

  // Qué tipo de mensaje es (sin contenido): para ver cómo arma WhatsApp los
  // stickers con sonido que manda la gente.
  const d = fuente._data || {};
  console.log(`   ↳ fuente: type=${fuente.type} mimetype=${d.mimetype} size=${d.size} ` +
    Object.keys(d).filter((k) => d[k] === true).join(","));

  if (enCurso >= MAX_EN_CURSO || os.freemem() < MIN_LIBRE) return { texto: "⏳ Estoy armando otros stickers, probá en un ratito." };
  enCurso++;
  try {
    if (fuente._data?.size > MAX_ENTRADA) return { texto: "❌ Ese archivo es muy pesado. Probá con uno de menos de 16 MB." };
    // La bajada de archivos.js: la de la librería falla con algunos videos.
    const media = await require("./archivos").bajar(fuente);
    if (!media) return { texto: "❌ No pude bajar ese archivo. Probá mandarlo de nuevo." };
    console.log(`   ↳ bajado: ${media.mimetype}, cabecera ${Buffer.from(media.data.slice(0, 24), "base64").toString("hex")}`);
    // Diagnóstico de stickers con sonido: bloques del RIFF (nombre y tamaño,
    // nunca el contenido) y los nombres de los campos del mensaje.
    const b = Buffer.from(media.data, "base64");
    const bloques = [];
    for (let i = 12; i + 8 <= b.length && bloques.length < 400; ) {
      const n = b.readUInt32LE(i + 4);
      bloques.push(`${b.toString("latin1", i, i + 4)}:${n}`);
      i += 8 + n + (n % 2);
    }
    const resumen = {};
    for (const x of bloques) { const k = x.split(":")[0]; resumen[k] = (resumen[k] || 0) + 1; }
    console.log(`   ↳ bloques: ${JSON.stringify(resumen)} no-ANMF: ${bloques.filter((x) => !x.startsWith("ANMF")).join(" ")}`);
    console.log(`   ↳ stickerAudio: ${resumenAudio(d.stickerAudio)}`);
    if (d.stickerAudio) console.log(`   ↳ bajada del audio: ${await probarAudio(fuente.client.pupPage, d.stickerAudio)}`);
    // Un sticker se rehace tal cual (animación y sonido incluidos): solo
    // cambia el nombre a Motibot. ffmpeg no lee WebP animado, y así el audio
    // es el mismo que subió el que lo creó.
    if (fuente.type === "sticker" && tipoBase(media.mimetype) === "image/webp") {
      return { webp: media.data, animado: Boolean(d.isAnimated), stickerAudio: d.stickerAudio || null };
    }
    if (!DEMUXER[tipoBase(media.mimetype)]) return { texto: "❌ Solo puedo hacer stickers de fotos, videos y GIFs." };
    return await armarSticker(media, { sonido: true });
  } catch (e) {
    console.error("❌ Error armando sticker:", e.message);
    return { texto: "❌ No pude armar ese sticker. Probá con otro archivo." };
  } finally {
    enCurso--;
  }
}

// Para comparar el audio de un sticker con sonido con el que sube el bot:
// tipo, duración, tamaño y el principio de la ruta (dice el tipo de media),
// nunca las claves.
function resumenAudio(a) {
  if (!a) return String(a);
  return `mimetype=${a.mimetype} duration=${a.duration}(${typeof a.duration}) size=${a.size} ` +
    `ruta=${String(a.directPath || "").slice(0, 22)} mms3=${String(a.deprecatedMms3Url || "").replace(/^https?:\/\/[^/]+/, "").slice(0, 22)}`;
}

// Diagnóstico: baja y desencripta el audio de un sticker en memoria, como
// audio y como nota de voz, y dice si salió un ogg. Nada se guarda.
function probarAudio(pupPage, sa) {
  return pupPage.evaluate(async (sa) => {
    const res = [];
    for (const type of ["audio", "ptt"]) {
      try {
        const buf = await window.require("WAWebDownloadManager").downloadManager.downloadAndMaybeDecrypt({
          directPath: sa.directPath, encFilehash: sa.encFilehash, filehash: sa.filehash,
          mediaKey: sa.mediaKey, mediaKeyTimestamp: sa.mediaKeyTimestamp, type, mimetype: sa.mimetype,
          signal: AbortSignal.timeout(20000),
          downloadQpl: { addAnnotations() { return this; }, addPoint() { return this; } },
        });
        const b = new Uint8Array(buf);
        // Encabezado opus (solo formato): canales, pre-skip, frecuencia, y el
        // vendor de OpusTags.
        const txt = String.fromCharCode(...b.slice(0, 200));
        const h = txt.indexOf("OpusHead");
        const dv = new DataView(buf);
        const head = h < 0 ? "sin OpusHead" :
          `v${b[h + 8]} ch=${b[h + 9]} preskip=${dv.getUint16(h + 10, true)} hz=${dv.getUint32(h + 12, true)} gain=${dv.getInt16(h + 16, true)} map=${b[h + 18]}`;
        const t = txt.indexOf("OpusTags");
        const vendor = t < 0 ? "?" : txt.substr(t + 12, Math.min(dv.getUint32(t + 8, true), 40));
        // Páginas ogg: cantidad y granule de la última (duración real).
        let paginas = 0;
        for (let i = 0; i + 4 <= b.length; i++) if (b[i] === 79 && b[i + 1] === 103 && b[i + 2] === 103 && b[i + 3] === 83) paginas++;
        // Duración real: granule de la última página menos el pre-skip. Y el
        // TOC del primer paquete de audio (config 0-11 SILK, 12-15 híbrido,
        // 16-31 CELT; dice modo, ancho de banda y largo de cuadro).
        let ultima = -1, tercera = -1, n = 0;
        for (let i = 0; i + 4 <= b.length; i++) {
          if (b[i] === 79 && b[i + 1] === 103 && b[i + 2] === 103 && b[i + 3] === 83) { ultima = i; if (++n === 3) tercera = i; }
        }
        const gran = ultima >= 0 ? Number(dv.getBigUint64(ultima + 6, true)) : 0;
        const preskip = h >= 0 ? dv.getUint16(h + 10, true) : 0;
        let toc = "?";
        if (tercera >= 0) { const segs = b[tercera + 26]; const t0 = b[tercera + 27 + segs]; toc = `config=${t0 >> 3} stereo=${(t0 >> 2) & 1} code=${t0 & 3}`; }
        res.push(`${type}: ok ${b.length} bytes, ${head}, vendor="${vendor}", páginas=${paginas}, dur=${((gran - preskip) / 48000).toFixed(3)}s, ${toc}`);
      } catch (e) {
        res.push(`${type}: falló (${String(e?.message || e).slice(0, 60)})`);
      }
    }
    return res.join(" | ");
  }, sa).catch((e) => `no pude probar: ${e.message}`);
}

module.exports = { probarAudio, resumenAudio, armarSticker, comandoSticker, esPedidoDeSticker, NOMBRE, USO };
