const Database = require("better-sqlite3");
const path = require("path");
const crypto = require("crypto");

// Configurable para correr pruebas contra una base descartable.
const DB_PATH = process.env.MOTIBOT_DB || path.join(__dirname, "motivacional.db");
const db = new Database(DB_PATH);
// Lo que se borra se pisa con ceros: una key de IA borrada no tiene que quedar
// recuperable en las páginas libres del archivo.
db.pragma("secure_delete = ON");

// ─── TABLAS ───────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS groups (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id     TEXT UNIQUE NOT NULL,
    group_name   TEXT,
    active       INTEGER DEFAULT 1,
    web_token    TEXT,
    created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS group_settings (
    group_id             TEXT PRIMARY KEY,
    language             TEXT DEFAULT 'es',
    use_custom           TEXT DEFAULT 'default',
    custom_requested_at  DATETIME,
    custom_start_date    DATETIME,
    send_time            TEXT DEFAULT '08:00',
    frequency            INTEGER DEFAULT 1,
    phrases_enabled      INTEGER DEFAULT 1,
    market_enabled       INTEGER DEFAULT 0,
    market_time          TEXT DEFAULT '09:00',
    market_last_sent     TEXT,
    carry_storage        REAL,
    carry_storage_unit   TEXT DEFAULT 'usd',
    carry_rate           REAL,
    FOREIGN KEY (group_id) REFERENCES groups(group_id)
  );

  CREATE TABLE IF NOT EXISTS custom_phrases (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id    TEXT NOT NULL,
    phrase      TEXT NOT NULL,
    author      TEXT DEFAULT 'Anónimo',
    added_by    TEXT,
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (group_id) REFERENCES groups(group_id)
  );

  -- last_greeted (YYYY-MM-DD) evita saludar dos veces si el proceso reinicia
  -- dentro del mismo minuto.
  CREATE TABLE IF NOT EXISTS birthdays (
    group_id     TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    name         TEXT,
    month        INTEGER NOT NULL,
    day          INTEGER NOT NULL,
    year         INTEGER,
    added_by     TEXT,
    last_greeted TEXT,
    created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY (group_id) REFERENCES groups(group_id)
  );

  CREATE TABLE IF NOT EXISTS ideas (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id    TEXT NOT NULL,
    text        TEXT NOT NULL,
    author      TEXT DEFAULT 'Anónimo',
    author_id   TEXT,
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (group_id) REFERENCES groups(group_id)
  );

  -- Un voto por persona y por GRUPO, no por listado: así los votos se acumulan
  -- entre listados en vez de reiniciarse. poll_msg_id recuerda en qué listado se
  -- emitió, que es lo que permite distinguir "retiró su reacción de ESE listado"
  -- de "votó en otro".
  CREATE TABLE IF NOT EXISTS idea_votes (
    group_id    TEXT NOT NULL,
    voter_id    TEXT NOT NULL,
    idea_id     INTEGER NOT NULL,
    poll_msg_id TEXT,
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, voter_id),
    FOREIGN KEY (idea_id) REFERENCES ideas(id)
  );

  -- Alertas de precio, puestas por la gente: "avisame cuando la soja toque X".
  -- El bot no opina, solo avisa que se tocó el número que puso el usuario.
  -- chat_id es DONDE avisa (el grupo o el privado donde se creó), no quién la
  -- puso: una alerta creada en un privado no tiene por qué verla un grupo.
  -- direccion ('sube'|'baja') se deduce del precio del día en que se creó, y es
  -- lo que define qué es "cruzar" el objetivo.
  CREATE TABLE IF NOT EXISTS market_alerts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    TEXT NOT NULL,
    user_id    TEXT,
    user_name  TEXT,
    producto   TEXT NOT NULL,
    direccion  TEXT NOT NULL,
    objetivo   REAL NOT NULL,
    creada_en  DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Historia de la pizarra: el feed solo devuelve el día, así que si no la
  -- guardamos no hay con qué comparar nunca. Una fila por grano y por día.
  CREATE TABLE IF NOT EXISTS market_history (
    fecha      TEXT NOT NULL,
    producto   TEXT NOT NULL,
    importe    REAL NOT NULL,
    guardado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fecha, producto)
  );

  -- Serie histórica de Matba Rofex, en las dos monedas. Va en tabla aparte de
  -- market_history a propósito: son fuentes distintas con números distintos
  -- (el 1/9/26 la pizarra de ACAbase daba soja 550.000 y MATBA 560.000), y
  -- mezclarlas en una sola columna produciría una serie que no es ninguna de
  -- las dos. Se hace backfill una vez y después se agrega una fila por rueda.
  CREATE TABLE IF NOT EXISTS matba_history (
    fecha       TEXT NOT NULL,
    producto    TEXT NOT NULL,
    usd         REAL,
    ars         REAL,
    guardado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fecha, producto)
  );

  -- Que granos ya recibio cada grupo, por dia. Barrilli carga la pizarra a mano
  -- y a veces publica unos granos primero y el resto mas tarde: con esto sabemos
  -- cual mandar cuando aparece, sin repetir los que ya salieron. Va en tabla y no
  -- en memoria para que un reinicio no vuelva a mandar lo mismo.
  CREATE TABLE IF NOT EXISTS market_sent_grains (
    group_id   TEXT NOT NULL,
    fecha      TEXT NOT NULL,
    producto   TEXT NOT NULL,
    enviado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, fecha, producto)
  );

  -- Mapa emoji → idea del último listado de cada grupo: resuelve a qué idea
  -- corresponde una reacción.
  CREATE TABLE IF NOT EXISTS idea_polls (
    msg_id     TEXT PRIMARY KEY,
    group_id   TEXT NOT NULL,
    mapping    TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- LLMs de la comunidad: uno por persona. Del token solo se guarda el hash.
  -- owner_lid se guarda aparte porque en los grupos @lid el teléfono no viaja.
  CREATE TABLE IF NOT EXISTS llm_agents (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_phone  TEXT UNIQUE NOT NULL,
    owner_lid    TEXT,
    owner_name   TEXT,
    token_hash   TEXT UNIQUE NOT NULL,
    created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Grupos con /mbot live prendido y qué LLM atiende en cada uno.
  CREATE TABLE IF NOT EXISTS group_live (
    group_id      TEXT PRIMARY KEY,
    llm_id        INTEGER NOT NULL,
    activated_by  TEXT,
    activated_at  DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Keys de API de IA (Claude) que carga la gente. Una por persona y proveedor.
  -- La key va cifrada (key_enc); key_hint es lo único que se muestra.
  -- En group_live una key se anota con llm_id = -id para no chocar con llm_agents.
  CREATE TABLE IF NOT EXISTS llm_keys (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_phone        TEXT NOT NULL,
    owner_lid          TEXT,
    owner_name         TEXT,
    provider           TEXT NOT NULL,
    model              TEXT NOT NULL,
    key_enc            TEXT NOT NULL,
    key_hint           TEXT NOT NULL,
    limite_dia         INTEGER NOT NULL DEFAULT 50,
    usados_hoy         INTEGER NOT NULL DEFAULT 0,
    dia                TEXT,
    last_used_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
    aviso_inactividad  INTEGER NOT NULL DEFAULT 0,
    created_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(owner_phone, provider)
  );

  -- En qué grupos compartió cada dueño su key.
  CREATE TABLE IF NOT EXISTS llm_key_groups (
    key_id    INTEGER NOT NULL,
    group_id  TEXT NOT NULL,
    PRIMARY KEY (key_id, group_id)
  );
  -- La PK arranca por key_id; las búsquedas por grupo (keys de un grupo, borrar
  -- un grupo) necesitan su propio índice.
  CREATE INDEX IF NOT EXISTS idx_llm_key_groups_grupo ON llm_key_groups(group_id);

  -- Recordatorios que crea Claude en /mbot live. Son de una persona en un chat:
  -- owner_clave la identifica (como en las keys) y owner_wid sirve para mencionarla.
  CREATE TABLE IF NOT EXISTS reminders (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id      TEXT NOT NULL,
    owner_clave  TEXT NOT NULL,
    owner_wid    TEXT NOT NULL,
    texto        TEXT NOT NULL,
    proxima_ts   INTEGER NOT NULL,      -- epoch ms
    recurrencia  TEXT,                  -- NULL | 'diaria' | 'semanal'
    created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_reminders_proxima ON reminders(proxima_ts);
  CREATE INDEX IF NOT EXISTS idx_reminders_chat_owner ON reminders(chat_id, owner_clave);

  -- Memoria que guarda Claude, por grupo o por persona, en colecciones de clave/valor.
  CREATE TABLE IF NOT EXISTS ai_docs (
    scope_tipo  TEXT NOT NULL,          -- 'group' | 'user'
    scope_id    TEXT NOT NULL,
    coleccion   TEXT NOT NULL,
    clave       TEXT NOT NULL,
    valor       TEXT NOT NULL,
    updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (scope_tipo, scope_id, coleccion, clave)
  );

  -- Historial de la charla de /mbot live, para que sobreviva a un reinicio.
  CREATE TABLE IF NOT EXISTS live_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id   TEXT NOT NULL,
    llm_id     INTEGER NOT NULL,
    pregunta   TEXT NOT NULL,
    respuesta  TEXT NOT NULL,
    ts         INTEGER NOT NULL         -- epoch ms
  );
  CREATE INDEX IF NOT EXISTS idx_live_history_grupo ON live_history(group_id, ts);
`);

// ─── MIGRACIONES AUTOMÁTICAS ──────────────────────────────────────────────────
try {
  db.exec(`ALTER TABLE group_settings ADD COLUMN frequency INTEGER DEFAULT 1`);
} catch (e) {}

// Modo "solo mercado": apagando phrases_enabled el grupo deja de recibir la
// frase diaria y los saludos de cumple, y MotiBot ignora ahi todo lo que no sea
// la pizarra. Default 1 para que los grupos que ya existen sigan igual.
try {
  db.exec(`ALTER TABLE group_settings ADD COLUMN phrases_enabled INTEGER DEFAULT 1`);
  console.log("🔧 Migración: Columna 'phrases_enabled' lista.");
} catch (e) {}

// Mercado de granos: opt-in por grupo, lo habilita el super admin desde su
// privado. market_last_sent (YYYY-MM-DD) evita repetir el envio en el dia.
try {
  db.exec(`ALTER TABLE group_settings ADD COLUMN market_enabled INTEGER DEFAULT 0`);
  console.log("🔧 Migración: Columna 'market_enabled' lista.");
} catch (e) {}

try {
  db.exec(`ALTER TABLE group_settings ADD COLUMN market_time TEXT DEFAULT '09:00'`);
} catch (e) {}

try {
  db.exec(`ALTER TABLE group_settings ADD COLUMN market_last_sent TEXT`);
} catch (e) {}

// Agrega una columna si no está. Cada ALTER va solo: agrupar varios en un
// mismo try es una trampa, porque en una base que ya tiene la primera columna
// el ALTER falla por "duplicate column name", el catch se lo come y las
// columnas siguientes NUNCA se crean. Pasó de verdad: carry_storage_unit no
// existía en producción y cualquier /mbot carry reventaba con "no such
// column". Con el chequeo previo, además, el catch solo tapa errores reales.
function agregarColumna(tabla, columna, definicion) {
  const existe = db.prepare(`PRAGMA table_info(${tabla})`).all().some((c) => c.name === columna);
  if (existe) return false;

  try {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion}`);
    console.log(`🔧 Migración: columna '${columna}' agregada a ${tabla}.`);
    return true;
  } catch (e) {
    console.error(`❌ No pude agregar ${tabla}.${columna}:`, e.message);
    return false;
  }
}

// Supuestos del carry: almacenaje (en USD/t/mes o en % mensual del valor, según
// carry_storage_unit) y costo del dinero anual en dólares. NULL = sin
// configurar, y ahí el carry muestra solo lo que paga el mercado: una cuenta
// con supuestos que el productor no eligió es peor que ninguna cuenta.
agregarColumna("group_settings", "carry_storage", "REAL");
agregarColumna("group_settings", "carry_rate", "REAL");
agregarColumna("group_settings", "carry_storage_unit", "TEXT DEFAULT 'usd'");
// Generación de imágenes con los LLMs de la comunidad: apagada hasta que un
// admin la prenda con /mbot image on.
agregarColumna("group_settings", "images_enabled", "INTEGER DEFAULT 0");
// Esfuerzo elegido con /mbot modelos ('low' | 'medium' | 'high'). NULL = el
// de siempre para ese modelo (ver esfuerzoDe en llm-api.js).
agregarColumna("llm_keys", "esfuerzo", "TEXT");
// Haiku 4.5 y Sonnet 4.6 salieron de la lista de /mbot modelos: las keys pasan
// a su 5.5 (con la fecha en el id, si la tenían). Idempotente: corre en cada arranque.
for (const [viejo, nuevo] of [["claude-haiku-4-5", "claude-haiku-5-5"], ["claude-sonnet-4-6", "claude-sonnet-5-5"]]) {
  const k = db.prepare(`
    UPDATE llm_keys SET model = ?, esfuerzo = CASE WHEN esfuerzo IN ('low', 'medium', 'high') THEN esfuerzo END
    WHERE model = ? OR model LIKE ? || '-%'
  `).run(nuevo, viejo, viejo).changes;
  if (k) console.log(`🔧 Migración: ${viejo} → ${nuevo} (${k} keys).`);
}

try {
  db.exec(`ALTER TABLE groups ADD COLUMN web_token TEXT`);
  console.log("🔧 Migración: Columna 'web_token' lista.");
} catch (e) {}

// Origen de la frase: 'new' (comando /new) o 'add' (reply con /add). Las viejas
// quedan en 'new' por el default. Sirve para marcarlas distinto en el panel.
try {
  db.exec(`ALTER TABLE custom_phrases ADD COLUMN source TEXT DEFAULT 'new'`);
  console.log("🔧 Migración: Columna 'source' lista.");
} catch (e) {}

// idea_votes nació con PK (idea_id, voter_id), que reiniciaba la votación en
// cada listado nuevo. La PK no se puede cambiar con ALTER: rehacemos la tabla
// conservando los votos, deduciendo el grupo desde ideas y asignándoles el
// listado vigente de ese grupo.
try {
  const columnas = db.prepare(`PRAGMA table_info(idea_votes)`).all().map((c) => c.name);
  if (columnas.length && !columnas.includes("poll_msg_id")) {
    db.exec(`
      CREATE TABLE idea_votes_nueva (
        group_id    TEXT NOT NULL,
        voter_id    TEXT NOT NULL,
        idea_id     INTEGER NOT NULL,
        poll_msg_id TEXT,
        created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (group_id, voter_id),
        FOREIGN KEY (idea_id) REFERENCES ideas(id)
      );

      INSERT OR IGNORE INTO idea_votes_nueva (group_id, voter_id, idea_id, poll_msg_id, created_at)
      SELECT i.group_id, v.voter_id, v.idea_id,
             (SELECT p.msg_id FROM idea_polls p WHERE p.group_id = i.group_id ORDER BY p.created_at DESC LIMIT 1),
             v.created_at
      FROM idea_votes v
      JOIN ideas i ON i.id = v.idea_id;

      DROP TABLE idea_votes;
      ALTER TABLE idea_votes_nueva RENAME TO idea_votes;
    `);
    console.log("🔧 Migración: votos de ideas ahora son uno por persona y grupo.");
  }
} catch (e) {
  console.error("❌ Error migrando idea_votes:", e.message);
}

// ─── GRUPOS ───────────────────────────────────────────────────────────────────

// Nombre de relleno para cuando WhatsApp no deja leer el del grupo.
function nombreDeRelleno(groupId) {
  return `Equipo ${String(groupId).split("@")[0].slice(-4)}`;
}

function esNombreDeRelleno(groupId, nombre) {
  return !nombre || nombre === nombreDeRelleno(groupId);
}

// groupName null = no se pudo leer: un grupo ya registrado conserva el nombre
// que tenía (antes se pisaba con el de relleno) y uno nuevo recibe el relleno.
function addGroup(groupId, groupName) {
  const token = crypto.randomBytes(8).toString('hex');

  const stmt = db.prepare(`
    INSERT INTO groups (group_id, group_name, active, web_token)
    VALUES (?, COALESCE(?, ?), 1, ?)
    ON CONFLICT(group_id) DO UPDATE SET
      active = 1,
      group_name = COALESCE(?, groups.group_name, excluded.group_name),
      web_token = COALESCE(groups.web_token, excluded.web_token) -- 🛡️ No pisa el token si ya existe
  `);
  stmt.run(groupId, groupName || null, nombreDeRelleno(groupId), token, groupName || null);

  db.prepare(`INSERT OR IGNORE INTO group_settings (group_id) VALUES (?)`).run(groupId);
}

function renombrarGrupo(groupId, nombre) {
  return db.prepare(`UPDATE groups SET group_name = ? WHERE group_id = ?`).run(nombre, groupId).changes > 0;
}

function removeGroup(groupId) {
  db.prepare(`UPDATE groups SET active = 0 WHERE group_id = ?`).run(groupId);
  db.prepare(`DELETE FROM group_live WHERE group_id = ?`).run(groupId);
  // Si el grupo vuelve, cada dueño decide de nuevo si comparte su key.
  db.prepare(`DELETE FROM llm_key_groups WHERE group_id = ?`).run(groupId);
  borrarDatosIaDeGrupo(groupId);
}

// Lo que Claude dejó en el grupo: recordatorios, memoria del grupo e historial.
// La memoria "yo" de cada persona no se toca: no es del grupo.
function borrarDatosIaDeGrupo(groupId) {
  db.prepare(`DELETE FROM reminders WHERE chat_id = ?`).run(groupId);
  db.prepare(`DELETE FROM ai_docs WHERE scope_tipo = 'group' AND scope_id = ?`).run(groupId);
  db.prepare(`DELETE FROM live_history WHERE group_id = ?`).run(groupId);
}

function getActiveGroups() {
  return db.prepare(`SELECT * FROM groups WHERE active = 1`).all();
}

// Activos + dados de baja: el panel del super admin los lista todos para poder
// reactivar uno sin tener que volver a pasar por /mbot add en el grupo. Orden
// por id de alta y nada más: el panel numera las filas, y ordenar por estado
// haría que dar de baja un grupo renumere a todos los demás.
function getAllGroups() {
  return db.prepare(`SELECT * FROM groups ORDER BY id ASC`).all();
}

// Borrado definitivo: el grupo y TODO lo que colgaba de él (frases, cumples,
// ideas con sus votos, listados y settings). No hay foreign keys en cascada
// acá, así que cada tabla se limpia a mano; en una transacción para no dejar
// huérfanos si algo falla a mitad de camino. El llamador decide a quién se le
// permite (el panel solo lo ofrece sobre grupos ya dados de baja).
function deleteGroupCompleto(groupId) {
  const borrar = db.transaction(() => {
    db.prepare(`DELETE FROM idea_votes WHERE group_id = ?`).run(groupId);
    db.prepare(`DELETE FROM idea_polls WHERE group_id = ?`).run(groupId);
    db.prepare(`DELETE FROM ideas WHERE group_id = ?`).run(groupId);
    db.prepare(`DELETE FROM birthdays WHERE group_id = ?`).run(groupId);
    db.prepare(`DELETE FROM custom_phrases WHERE group_id = ?`).run(groupId);
    db.prepare(`DELETE FROM market_sent_grains WHERE group_id = ?`).run(groupId);
    db.prepare(`DELETE FROM group_live WHERE group_id = ?`).run(groupId);
    db.prepare(`DELETE FROM llm_key_groups WHERE group_id = ?`).run(groupId);
    borrarDatosIaDeGrupo(groupId);
    db.prepare(`DELETE FROM group_settings WHERE group_id = ?`).run(groupId);
    return db.prepare(`DELETE FROM groups WHERE group_id = ?`).run(groupId).changes > 0;
  });
  return borrar();
}

// Un chat privado se registra como cualquier otro chat, pero al reves que un
// grupo: NADA prendido de entrada. En un grupo alguien hace /mbot add porque
// quiere las frases; en un privado la persona pidio una cosa puntual y no
// corresponde empezar a mandarle lo demas. Solo aplica los defaults la primera
// vez: si el chat ya existia, respeta lo que la persona haya elegido.
function registrarChatPrivado(chatId, nombre) {
  const nuevo = !db.prepare(`SELECT 1 FROM groups WHERE group_id = ?`).get(chatId);
  addGroup(chatId, nombre);
  if (nuevo) {
    db.prepare(`
      UPDATE group_settings SET phrases_enabled = 0, market_enabled = 0 WHERE group_id = ?
    `).run(chatId);
  }
  return nuevo;
}

// Reactiva un grupo ya conocido sin tocar su nombre ni su token.
function reactivateGroup(groupId) {
  const info = db.prepare(`UPDATE groups SET active = 1 WHERE group_id = ?`).run(groupId);
  db.prepare(`INSERT OR IGNORE INTO group_settings (group_id) VALUES (?)`).run(groupId);
  return info.changes > 0;
}

function getGroup(groupId) {
  return db.prepare(`SELECT * FROM groups WHERE group_id = ?`).get(groupId);
}

function getGroupToken(groupId) {
  const row = db.prepare("SELECT web_token FROM groups WHERE group_id = ?").get(groupId);
  return row ? row.web_token : null;
}

// ─── SETTINGS ─────────────────────────────────────────────────────────────────
function getGroupSettings(groupId) {
  return db.prepare(`SELECT * FROM group_settings WHERE group_id = ?`).get(groupId);
}

function setLanguage(groupId, language) {
  db.prepare(`UPDATE group_settings SET language = ? WHERE group_id = ?`).run(language, groupId);
}

function requestCustomLibrary(groupId) {
  const now = new Date();
  const startDate = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000); 
  db.prepare(`
    UPDATE group_settings
    SET use_custom = 'pending',
        custom_requested_at = ?,
        custom_start_date = ?
    WHERE group_id = ?
  `).run(now.toISOString(), startDate.toISOString(), groupId);
  return startDate;
}

function getSendTime(groupId) {
  const settings = getGroupSettings(groupId);
  return settings?.send_time || "08:00";
}

function setSendTime(groupId, time) {
  db.prepare(`UPDATE group_settings SET send_time = ? WHERE group_id = ?`).run(time, groupId);
}

function switchToDefault(groupId) {
  db.prepare(`
    UPDATE group_settings
    SET use_custom = 'default',
        custom_requested_at = NULL,
        custom_start_date = NULL
    WHERE group_id = ?
  `).run(groupId);
}

function checkAndActivateCustom(groupId) {
  const settings = getGroupSettings(groupId);
  if (!settings || settings.use_custom !== "pending") return;
  if (new Date() >= new Date(settings.custom_start_date)) {
    db.prepare(`UPDATE group_settings SET use_custom = 'active' WHERE group_id = ?`).run(groupId);
  }
}

// ─── FRASES CUSTOM ────────────────────────────────────────────────────────────
function addCustomPhrase(groupId, phrase, author, addedBy, source = "new") {
  db.prepare(`
    INSERT INTO custom_phrases (group_id, phrase, author, added_by, source)
    VALUES (?, ?, ?, ?, ?)
  `).run(groupId, phrase, author || "Anónimo", addedBy, source);
}

function getCustomPhrases(groupId) {
  return db.prepare(`SELECT * FROM custom_phrases WHERE group_id = ?`).all(groupId);
}

function countCustomPhrases(groupId) {
  return db.prepare(`SELECT COUNT(*) as count FROM custom_phrases WHERE group_id = ?`).get(groupId).count;
}

function getRandomCustomPhrase(groupId) {
  return db.prepare(`
    SELECT * FROM custom_phrases WHERE group_id = ? ORDER BY RANDOM() LIMIT 1
  `).get(groupId);
}

function setFrequency(groupId, frequency) {
  db.prepare(`UPDATE group_settings SET frequency = ? WHERE group_id = ?`).run(frequency, groupId);
}

function deleteCustomPhrase(groupId, phraseId) {
  const info = db.prepare("DELETE FROM custom_phrases WHERE group_id = ? AND id = ?").run(groupId, phraseId);
  return info.changes > 0;
}

function getCustomPhrasesList(groupId) {
  return db.prepare("SELECT id, phrase, author, added_by, source FROM custom_phrases WHERE group_id = ? ORDER BY id DESC").all(groupId);
}

function deleteMultiplePhrases(groupId, phraseIds) {
  const deleteAction = db.transaction((ids) => {
    const stmt = db.prepare("DELETE FROM custom_phrases WHERE group_id = ? AND id = ?");
    for (const id of ids) {
      stmt.run(groupId, parseInt(id));
    }
  });
  return deleteAction(phraseIds);
}

function activateCustomNow(groupId) {
  try {
    const stmt = db.prepare("UPDATE group_settings SET use_custom = 'active' WHERE group_id = ?");
    return stmt.run(groupId);
  } catch (error) {
    console.error("❌ Error en activateCustomNow:", error.message);
    throw error;
  }
}

// ─── CUMPLEAÑOS ───────────────────────────────────────────────────────────────
// Recargar pisa la fecha anterior y limpia last_greeted: si la nueva es hoy, el
// saludo sale igual.
function setBirthday(groupId, userId, name, month, day, year, addedBy) {
  db.prepare(`
    INSERT INTO birthdays (group_id, user_id, name, month, day, year, added_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(group_id, user_id) DO UPDATE SET
      name = excluded.name,
      month = excluded.month,
      day = excluded.day,
      year = excluded.year,
      added_by = excluded.added_by,
      last_greeted = NULL
  `).run(groupId, userId, name || null, month, day, year || null, addedBy);
}

function getBirthdaysList(groupId) {
  return db.prepare(`
    SELECT * FROM birthdays WHERE group_id = ? ORDER BY month, day
  `).all(groupId);
}

function countBirthdays(groupId) {
  return db.prepare(`SELECT COUNT(*) as count FROM birthdays WHERE group_id = ?`).get(groupId).count;
}

// fechas: [{month, day}] — más de una el 1/3 de año no bisiesto, que arrastra a
// los nacidos el 29/2.
function getBirthdaysDelDia(groupId, fechas, hoyISO) {
  if (!fechas.length) return [];
  const where = fechas.map(() => "(month = ? AND day = ?)").join(" OR ");
  const params = fechas.flatMap((f) => [f.month, f.day]);
  return db.prepare(`
    SELECT * FROM birthdays
    WHERE group_id = ? AND (${where})
      AND (last_greeted IS NULL OR last_greeted != ?)
  `).all(groupId, ...params, hoyISO);
}

function markBirthdayGreeted(groupId, userId, hoyISO) {
  db.prepare(`
    UPDATE birthdays SET last_greeted = ? WHERE group_id = ? AND user_id = ?
  `).run(hoyISO, groupId, userId);
}

function deleteBirthday(groupId, userId) {
  const info = db.prepare(`DELETE FROM birthdays WHERE group_id = ? AND user_id = ?`).run(groupId, userId);
  return info.changes > 0;
}

// ─── IDEAS ────────────────────────────────────────────────────────────────────
function addIdea(groupId, text, author, authorId) {
  const info = db.prepare(`
    INSERT INTO ideas (group_id, text, author, author_id) VALUES (?, ?, ?, ?)
  `).run(groupId, text, author || "Anónimo", authorId);
  return info.lastInsertRowid;
}

// Orden estable para el listado del chat: ordenado por votos, cada idea
// cambiaría de número al recibir uno y el voto parecería mal asignado.
function getIdeasList(groupId) {
  return db.prepare(`
    SELECT i.*, (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS votes
    FROM ideas i
    WHERE i.group_id = ?
    ORDER BY i.id ASC
  `).all(groupId);
}

// Para el panel web, donde no hay numeración que respetar.
function getIdeasRanking(groupId) {
  return db.prepare(`
    SELECT i.*, (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS votes
    FROM ideas i
    WHERE i.group_id = ?
    ORDER BY votes DESC, i.id ASC
  `).all(groupId);
}

function countIdeas(groupId) {
  return db.prepare(`SELECT COUNT(*) as count FROM ideas WHERE group_id = ?`).get(groupId).count;
}

// Tope diario por persona: evita que una sola llene el listado.
function countIdeasHoyDeAutor(groupId, authorId) {
  return db.prepare(`
    SELECT COUNT(*) as count FROM ideas
    WHERE group_id = ? AND author_id = ?
      AND date(created_at, 'localtime') = date('now', 'localtime')
  `).get(groupId, authorId).count;
}

function deleteIdeas(groupId, ideaIds) {
  const borrar = db.transaction((ids) => {
    const delVotes = db.prepare(`DELETE FROM idea_votes WHERE idea_id = ?`);
    const delIdea = db.prepare(`DELETE FROM ideas WHERE group_id = ? AND id = ?`);
    for (const raw of ids) {
      const id = parseInt(raw, 10);
      if (!Number.isInteger(id)) continue;
      delVotes.run(id);
      delIdea.run(groupId, id);
    }
  });
  return borrar(ideaIds);
}

// ─── VOTACIÓN DE IDEAS ────────────────────────────────────────────────────────
// Un solo listado activo por grupo: cada sincronización recalcula los votos
// desde las reacciones de SU mensaje, así que dos listados se pisan entre sí.
function saveIdeaPoll(msgId, groupId, mapping) {
  const guardar = db.transaction(() => {
    db.prepare(`DELETE FROM idea_polls WHERE group_id = ? AND msg_id != ?`).run(groupId, msgId);
    db.prepare(`
      INSERT INTO idea_polls (msg_id, group_id, mapping) VALUES (?, ?, ?)
      ON CONFLICT(msg_id) DO UPDATE SET mapping = excluded.mapping
    `).run(msgId, groupId, JSON.stringify(mapping));
  });
  guardar();
}

function getIdeaPoll(msgId) {
  const row = db.prepare(`SELECT * FROM idea_polls WHERE msg_id = ?`).get(msgId);
  if (!row) return null;
  try {
    return { ...row, mapping: JSON.parse(row.mapping) };
  } catch (e) {
    return null;
  }
}

// Filtro barato para descartar reacciones ajenas sin tocar la página.
function getPollsDeGrupo(groupId, dias = 7) {
  const rows = db.prepare(`
    SELECT * FROM idea_polls
    WHERE group_id = ? AND created_at > datetime('now', ?)
    ORDER BY created_at DESC
  `).all(groupId, `-${dias} days`);

  return rows.map((row) => {
    try {
      return { ...row, mapping: JSON.parse(row.mapping) };
    } catch (e) {
      return null;
    }
  }).filter(Boolean);
}

function getPollsRecientes(dias = 7) {
  const rows = db.prepare(`
    SELECT * FROM idea_polls
    WHERE created_at > datetime('now', ?)
    ORDER BY created_at DESC
  `).all(`-${dias} days`);

  return rows.map((row) => {
    try {
      return { ...row, mapping: JSON.parse(row.mapping) };
    } catch (e) {
      return null;
    }
  }).filter(Boolean);
}

// Aplica las reacciones de UN listado sin pisar los votos de los demás: quien
// reaccionó acá pasa a votar esta idea (su voto anterior en el grupo se muda) y
// solo se borra a quien había votado en ESTE listado y ya no figura, es decir
// quien retiró su reacción. El que votó en otro listado queda intacto.
function aplicarVotosDePoll(groupId, pollMsgId, votos) {
  const aplicar = db.transaction(() => {
    const upsert = db.prepare(`
      INSERT INTO idea_votes (group_id, voter_id, idea_id, poll_msg_id)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(group_id, voter_id) DO UPDATE SET
        idea_id = excluded.idea_id,
        poll_msg_id = excluded.poll_msg_id,
        created_at = CURRENT_TIMESTAMP
    `);
    for (const v of votos) upsert.run(groupId, v.voterId, v.ideaId, pollMsgId);

    const votantes = votos.map((v) => v.voterId);
    const huecos = votantes.length ? `AND voter_id NOT IN (${votantes.map(() => "?").join(",")})` : "";
    db.prepare(`
      DELETE FROM idea_votes WHERE group_id = ? AND poll_msg_id = ? ${huecos}
    `).run(groupId, pollMsgId, ...votantes);
  });
  return aplicar();
}

// --- SUPUESTOS DEL CARRY -----------------------------------------------------
function getCarryCostos(groupId) {
  const row = db.prepare(`
    SELECT carry_storage, carry_storage_unit, carry_rate FROM group_settings WHERE group_id = ?
  `).get(groupId);
  if (!row || row.carry_storage === null || row.carry_rate === null) return null;
  return {
    almacenaje: row.carry_storage,
    // 'pct' = porcentaje mensual del valor del grano, que es como lo cobran los
    // acopios; 'usd' = dolares por tonelada por mes, fijo.
    unidad: row.carry_storage_unit || "usd",
    tasaAnual: row.carry_rate,
  };
}

function setCarryCostos(groupId, almacenaje, unidad, tasaAnual) {
  db.prepare(`INSERT OR IGNORE INTO group_settings (group_id) VALUES (?)`).run(groupId);
  db.prepare(`
    UPDATE group_settings
    SET carry_storage = ?, carry_storage_unit = ?, carry_rate = ?
    WHERE group_id = ?
  `).run(almacenaje, unidad, tasaAnual, groupId);
}

// --- ALERTAS DE PRECIO -------------------------------------------------------
const MAX_ALERTAS_POR_CHAT = 20;

function addAlerta(chatId, userId, userName, producto, direccion, objetivo) {
  const info = db.prepare(`
    INSERT INTO market_alerts (chat_id, user_id, user_name, producto, direccion, objetivo)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(chatId, userId, userName, producto, direccion, objetivo);
  return info.lastInsertRowid;
}

function getAlertasDeChat(chatId) {
  return db.prepare(`SELECT * FROM market_alerts WHERE chat_id = ? ORDER BY id ASC`).all(chatId);
}

function getTodasLasAlertas() {
  return db.prepare(`SELECT * FROM market_alerts ORDER BY chat_id, id`).all();
}

function countAlertasDeChat(chatId) {
  return db.prepare(`SELECT COUNT(*) as count FROM market_alerts WHERE chat_id = ?`).get(chatId).count;
}

// Acotado al chat: una alerta solo la borra quien la ve.
function deleteAlerta(chatId, id) {
  const info = db.prepare(`DELETE FROM market_alerts WHERE chat_id = ? AND id = ?`).run(chatId, id);
  return info.changes > 0;
}

// Cuando una alerta se cumple se borra: avisar todos los dias que la soja sigue
// arriba del objetivo seria ruido, no informacion.
function deleteAlertas(ids) {
  const borrar = db.transaction((lista) => {
    const stmt = db.prepare(`DELETE FROM market_alerts WHERE id = ?`);
    for (const id of lista) stmt.run(id);
  });
  return borrar(ids);
}

// --- HISTORIA DE LA PIZARRA --------------------------------------------------
// Idempotente: el tick puede pasar varias veces por la misma pizarra del dia.
function guardarPizarra(fechaISO, granos) {
  const guardar = db.transaction(() => {
    const stmt = db.prepare(`
      INSERT INTO market_history (fecha, producto, importe) VALUES (?, ?, ?)
      ON CONFLICT(fecha, producto) DO UPDATE SET importe = excluded.importe
    `);
    for (const g of granos) {
      // Barrilli no siempre cotiza Rosario (el girasol, por ejemplo): ese grano
      // viene sin precio en pesos y no hay nada que historiar.
      if (!Number.isFinite(g.importe)) continue;
      stmt.run(fechaISO, g.codigo, g.importe);
    }
  });
  return guardar();
}

// La pizarra guardada mas reciente ANTERIOR a esa fecha. Barrilli no publica la
// variacion contra la rueda anterior (ACAbase si la traia), asi que la calculamos
// contra lo ultimo que registramos.
function getPizarraAnterior(fechaISO) {
  const fila = db.prepare(`SELECT MAX(fecha) AS fecha FROM market_history WHERE fecha < ?`).get(fechaISO);
  if (!fila?.fecha) return null;
  const filas = db.prepare(`SELECT producto, importe FROM market_history WHERE fecha = ?`).all(fila.fecha);
  const precios = {};
  for (const f of filas) precios[f.producto] = Number(f.importe);
  return { fecha: fila.fecha, precios };
}

// Guarda o actualiza filas de la serie de MATBA. COALESCE: si una rueda ya
// estaba con las dos monedas y viene una actualización con solo una, no le
// borramos la otra.
function guardarMatba(producto, filas) {
  const guardar = db.transaction(() => {
    const stmt = db.prepare(`
      INSERT INTO matba_history (fecha, producto, usd, ars) VALUES (?, ?, ?, ?)
      ON CONFLICT(fecha, producto) DO UPDATE SET
        usd = COALESCE(excluded.usd, matba_history.usd),
        ars = COALESCE(excluded.ars, matba_history.ars)
    `);
    for (const f of filas) {
      if (!f?.fecha) continue;
      stmt.run(f.fecha, producto, f.usd ?? null, f.ars ?? null);
    }
  });
  return guardar();
}

// La serie guardada, en el mismo formato que devuelve matba.getHistoria().
function getMatbaHistoria(producto, desdeISO) {
  return db.prepare(`
    SELECT fecha, usd, ars FROM matba_history
    WHERE producto = ? AND fecha >= ?
    ORDER BY fecha ASC
  `).all(producto, desdeISO);
}

function contarMatba(producto) {
  if (producto) {
    return db.prepare(`SELECT COUNT(*) as count FROM matba_history WHERE producto = ?`).get(producto).count;
  }
  return db.prepare(`SELECT COUNT(*) as count FROM matba_history`).get().count;
}

function resumenMatba() {
  return db.prepare(`
    SELECT producto, COUNT(*) as ruedas, MIN(fecha) as desde, MAX(fecha) as hasta
    FROM matba_history GROUP BY producto ORDER BY producto
  `).all();
}

function contarDiasDeHistoria() {
  return db.prepare(`SELECT COUNT(DISTINCT fecha) as count FROM market_history`).get().count;
}

// --- MODO SOLO MERCADO -------------------------------------------------------
// Sin fila en group_settings el default es "prendido": un grupo que todavia no
// se configuro tiene que comportarse como siempre.
function isPhrasesEnabled(groupId) {
  const row = db.prepare(`SELECT phrases_enabled FROM group_settings WHERE group_id = ?`).get(groupId);
  if (!row) return true;
  return row.phrases_enabled !== 0;
}

function setPhrasesEnabled(groupId, enabled) {
  db.prepare(`INSERT OR IGNORE INTO group_settings (group_id) VALUES (?)`).run(groupId);
  const info = db.prepare(`UPDATE group_settings SET phrases_enabled = ? WHERE group_id = ?`)
    .run(enabled ? 1 : 0, groupId);
  return info.changes > 0;
}

// --- MERCADO DE GRANOS -------------------------------------------------------
// La prende quien quiera: un admin del grupo con /mbot mercado on, o el super
// admin desde su panel. No hay un permiso aparte que haya que dar antes.
function setMarketEnabled(groupId, enabled) {
  db.prepare(`INSERT OR IGNORE INTO group_settings (group_id) VALUES (?)`).run(groupId);
  const info = db.prepare(`UPDATE group_settings SET market_enabled = ? WHERE group_id = ?`)
    .run(enabled ? 1 : 0, groupId);
  return info.changes > 0;
}

function setMarketTime(groupId, time) {
  db.prepare(`INSERT OR IGNORE INTO group_settings (group_id) VALUES (?)`).run(groupId);
  db.prepare(`UPDATE group_settings SET market_time = ? WHERE group_id = ?`).run(time, groupId);
}

function isImagesEnabled(groupId) {
  const row = db.prepare(`SELECT images_enabled FROM group_settings WHERE group_id = ?`).get(groupId);
  return !!row?.images_enabled;
}

function setImagesEnabled(groupId, enabled) {
  db.prepare(`INSERT OR IGNORE INTO group_settings (group_id) VALUES (?)`).run(groupId);
  db.prepare(`UPDATE group_settings SET images_enabled = ? WHERE group_id = ?`).run(enabled ? 1 : 0, groupId);
}

function isMarketEnabled(groupId) {
  const row = db.prepare(`SELECT market_enabled FROM group_settings WHERE group_id = ?`).get(groupId);
  return !!row?.market_enabled;
}

// Solo grupos vivos: uno dado de baja con el mercado prendido no debe recibir nada.
function getMarketGroups() {
  return db.prepare(`
    SELECT g.group_id, g.group_name, s.market_time, s.market_last_sent
    FROM groups g
    JOIN group_settings s ON s.group_id = g.group_id
    WHERE g.active = 1 AND s.market_enabled = 1
  `).all();
}

function markMarketSent(groupId, hoyISO) {
  db.prepare(`UPDATE group_settings SET market_last_sent = ? WHERE group_id = ?`).run(hoyISO, groupId);
}

// Los granos que ya le mandamos a un grupo en la pizarra de esa fecha.
function getGranosEnviados(groupId, fechaISO) {
  return db.prepare(`
    SELECT producto FROM market_sent_grains WHERE group_id = ? AND fecha = ?
  `).all(groupId, fechaISO).map((f) => f.producto);
}

// Idempotente: el tick puede pasar mas de una vez por el mismo envio.
function marcarGranosEnviados(groupId, fechaISO, codigos) {
  const guardar = db.transaction(() => {
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO market_sent_grains (group_id, fecha, producto) VALUES (?, ?, ?)
    `);
    for (const c of codigos) stmt.run(groupId, fechaISO, c);
  });
  return guardar();
}

// La tabla solo sirve para el dia en curso: sin esto crece para siempre.
function limpiarGranosEnviados(antesDeISO) {
  return db.prepare(`DELETE FROM market_sent_grains WHERE fecha < ?`).run(antesDeISO).changes;
}

// ─── LLMs DE LA COMUNIDAD ─────────────────────────────────────────────────────
// Dar de alta de nuevo pisa el token anterior: sirve para rotarlo si se filtró.
function guardarLlmAgent(ownerPhone, ownerLid, ownerName, tokenHash) {
  db.prepare(`
    INSERT INTO llm_agents (owner_phone, owner_lid, owner_name, token_hash)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(owner_phone) DO UPDATE SET
      owner_lid = excluded.owner_lid,
      owner_name = excluded.owner_name,
      token_hash = excluded.token_hash,
      created_at = CURRENT_TIMESTAMP
  `).run(ownerPhone, ownerLid, ownerName, tokenHash);
  return getLlmAgentPorDueno(ownerPhone);
}

function getLlmAgent(id) {
  return db.prepare(`SELECT id, owner_phone, owner_lid, owner_name, created_at FROM llm_agents WHERE id = ?`).get(id);
}

function getLlmAgentPorHash(tokenHash) {
  return db.prepare(`SELECT id, owner_phone, owner_lid, owner_name FROM llm_agents WHERE token_hash = ?`).get(tokenHash);
}

function getLlmAgentPorDueno(ownerPhone) {
  return db.prepare(`SELECT id, owner_phone, owner_lid, owner_name, created_at FROM llm_agents WHERE owner_phone = ?`).get(ownerPhone);
}

// Borra el LLM y lo saca de todos los grupos donde estaba atendiendo.
function borrarLlmAgent(ownerPhone) {
  const borrar = db.transaction(() => {
    const agente = getLlmAgentPorDueno(ownerPhone);
    if (!agente) return null;
    db.prepare(`DELETE FROM group_live WHERE llm_id = ?`).run(agente.id);
    db.prepare(`DELETE FROM llm_agents WHERE id = ?`).run(agente.id);
    return agente;
  });
  return borrar();
}

function setGroupLive(groupId, llmId, activatedBy) {
  db.prepare(`
    INSERT INTO group_live (group_id, llm_id, activated_by) VALUES (?, ?, ?)
    ON CONFLICT(group_id) DO UPDATE SET
      llm_id = excluded.llm_id,
      activated_by = excluded.activated_by,
      activated_at = CURRENT_TIMESTAMP
  `).run(groupId, llmId, activatedBy);
}

function getGroupLive(groupId) {
  return db.prepare(`SELECT * FROM group_live WHERE group_id = ?`).get(groupId);
}

function borrarGroupLive(groupId) {
  return db.prepare(`DELETE FROM group_live WHERE group_id = ?`).run(groupId).changes > 0;
}

// Keys de IA. Todas las lecturas, salvo getLlmKey, dejan afuera key_enc: así la key cifrada
// solo sale de la base cuando llm.js la necesita para preguntar.
const COLS_LLM_KEY = `id, owner_phone, owner_lid, owner_name, provider, model, esfuerzo, key_hint,
  limite_dia, usados_hoy, dia, last_used_at, aviso_inactividad, created_at`;

// Volver a cargar la key pisa la anterior (sirve para rotarla) pero conserva
// los grupos donde estaba compartida y el límite que eligió el dueño.
function guardarLlmKey(ownerPhone, ownerLid, ownerName, provider, model, keyEnc, keyHint) {
  db.prepare(`
    INSERT INTO llm_keys (owner_phone, owner_lid, owner_name, provider, model, key_enc, key_hint)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_phone, provider) DO UPDATE SET
      owner_lid = excluded.owner_lid,
      owner_name = excluded.owner_name,
      model = excluded.model,
      key_enc = excluded.key_enc,
      key_hint = excluded.key_hint,
      last_used_at = CURRENT_TIMESTAMP,
      aviso_inactividad = 0
  `).run(ownerPhone, ownerLid, ownerName, provider, model, keyEnc, keyHint);
  return getLlmKeyPorDueno(ownerPhone, provider);
}

function getLlmKey(id) {
  return db.prepare(`SELECT * FROM llm_keys WHERE id = ?`).get(id);
}

function getLlmKeysPorDueno(ownerPhone) {
  return db.prepare(`
    SELECT ${COLS_LLM_KEY},
      (SELECT COUNT(*) FROM llm_key_groups g WHERE g.key_id = llm_keys.id) AS grupos
    FROM llm_keys WHERE owner_phone = ? ORDER BY id
  `).all(ownerPhone);
}

function getLlmKeyPorDueno(ownerPhone, provider) {
  return db.prepare(`SELECT ${COLS_LLM_KEY} FROM llm_keys WHERE owner_phone = ? AND provider = ?`).get(ownerPhone, provider);
}

// Borra la key, sus shares y apaga el live de los grupos que atendía.
const borrarLlmKeyFila = db.transaction((fila) => {
  if (!fila) return null;
  db.prepare(`DELETE FROM group_live WHERE llm_id = ?`).run(-fila.id);
  db.prepare(`DELETE FROM llm_key_groups WHERE key_id = ?`).run(fila.id);
  db.prepare(`DELETE FROM llm_keys WHERE id = ?`).run(fila.id);
  return fila;
});

function borrarLlmKey(ownerPhone, provider) {
  return borrarLlmKeyFila(getLlmKeyPorDueno(ownerPhone, provider));
}

function borrarLlmKeyPorId(id) {
  return borrarLlmKeyFila(db.prepare(`SELECT ${COLS_LLM_KEY} FROM llm_keys WHERE id = ?`).get(id));
}

// Sin esfuerzo (undefined) queda el que estaba: /mbot llm api modelo solo cambia el modelo.
function setLlmKeyModelo(ownerPhone, provider, model, esfuerzo) {
  if (esfuerzo === undefined) {
    return db.prepare(`UPDATE llm_keys SET model = ? WHERE owner_phone = ? AND provider = ?`)
      .run(model, ownerPhone, provider).changes > 0;
  }
  return db.prepare(`UPDATE llm_keys SET model = ?, esfuerzo = ? WHERE owner_phone = ? AND provider = ?`)
    .run(model, esfuerzo, ownerPhone, provider).changes > 0;
}

function setLlmKeyLimite(ownerPhone, provider, n) {
  return db.prepare(`UPDATE llm_keys SET limite_dia = ? WHERE owner_phone = ? AND provider = ?`)
    .run(n, ownerPhone, provider).changes > 0;
}

function compartirLlmKey(keyId, groupId) {
  return db.prepare(`INSERT OR IGNORE INTO llm_key_groups (key_id, group_id) VALUES (?, ?)`)
    .run(keyId, groupId).changes > 0;
}

// Si el grupo estaba usando justo esta key, el live se apaga: sin share no hay permiso.
function dejarDeCompartirLlmKey(keyId, groupId) {
  const sacar = db.transaction(() => {
    db.prepare(`DELETE FROM group_live WHERE group_id = ? AND llm_id = ?`).run(groupId, -keyId);
    return db.prepare(`DELETE FROM llm_key_groups WHERE key_id = ? AND group_id = ?`).run(keyId, groupId).changes > 0;
  });
  return sacar();
}

function getLlmKeysDeGrupo(groupId) {
  return db.prepare(`
    SELECT ${COLS_LLM_KEY} FROM llm_keys
    WHERE id IN (SELECT key_id FROM llm_key_groups WHERE group_id = ?)
    ORDER BY id
  `).all(groupId);
}

// Cuenta un uso contra el tope diario del dueño (lo paga él). El contador se
// reinicia solo cuando cambia el día; todo en una transacción para que dos
// pedidos simultáneos no se pasen del límite.
function consumirUsoLlmKey(id, hoyISO) {
  const consumir = db.transaction(() => {
    const fila = db.prepare(`SELECT usados_hoy, limite_dia, dia FROM llm_keys WHERE id = ?`).get(id);
    if (!fila) return false;
    const usados = fila.dia === hoyISO ? fila.usados_hoy : 0;
    if (usados >= fila.limite_dia) return false;
    db.prepare(`
      UPDATE llm_keys SET usados_hoy = ?, dia = ?, last_used_at = CURRENT_TIMESTAMP, aviso_inactividad = 0
      WHERE id = ?
    `).run(usados + 1, hoyISO, id);
    return true;
  });
  return consumir();
}

// Para el cron que avisa y después borra las keys que nadie usa.
function getLlmKeysInactivas(dias) {
  return db.prepare(`SELECT ${COLS_LLM_KEY} FROM llm_keys WHERE last_used_at < datetime('now', ?)`)
    .all(`-${Number(dias)} days`);
}

function marcarAvisoLlmKey(id) {
  db.prepare(`UPDATE llm_keys SET aviso_inactividad = 1 WHERE id = ?`).run(id);
}

// ─── RECORDATORIOS, MEMORIA E HISTORIAL DE /mbot live ─────────────────────────

// Topes para que el modelo no pueda llenar la base: lo que guarda lo pide
// cualquiera del grupo y lo paga el disco del bot.
const LIMITES_MEMORIA = { colecciones: 20, docsPorColeccion: 500, bytesPorDoc: 4096 };
const MAX_RECORDATORIOS = 20; // por persona y chat
const HISTORIAL_MS = 24 * 60 * 60 * 1000;

// Contar e insertar en la misma transacción: dos pedidos juntos no se pasan del tope.
function crearRecordatorio(chatId, ownerClave, ownerWid, texto, proximaTs, recurrencia) {
  const crear = db.transaction(() => {
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ? AND owner_clave = ?`)
      .get(chatId, ownerClave);
    if (n >= MAX_RECORDATORIOS) return null;
    const r = db.prepare(`
      INSERT INTO reminders (chat_id, owner_clave, owner_wid, texto, proxima_ts, recurrencia)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(chatId, ownerClave, ownerWid, texto, proximaTs, recurrencia || null);
    return { id: Number(r.lastInsertRowid) };
  });
  return crear();
}

function getRecordatoriosDe(chatId, ownerClave) {
  return db.prepare(`SELECT * FROM reminders WHERE chat_id = ? AND owner_clave = ? ORDER BY proxima_ts`)
    .all(chatId, ownerClave);
}

// Solo el dueño y desde el mismo chat: el id solo no alcanza, lo puede inventar el modelo.
function borrarRecordatorio(id, chatId, ownerClave) {
  return db.prepare(`DELETE FROM reminders WHERE id = ? AND chat_id = ? AND owner_clave = ?`)
    .run(id, chatId, ownerClave).changes > 0;
}

function getRecordatoriosVencidos(ahoraTs) {
  return db.prepare(`SELECT * FROM reminders WHERE proxima_ts <= ? ORDER BY proxima_ts`).all(ahoraTs);
}

function reprogramarRecordatorio(id, proximaTs) {
  db.prepare(`UPDATE reminders SET proxima_ts = ? WHERE id = ?`).run(proximaTs, id);
}

function borrarRecordatorioPorId(id) {
  db.prepare(`DELETE FROM reminders WHERE id = ?`).run(id);
}

// Upsert con los topes de LIMITES_MEMORIA. Los chequeos y la escritura van en
// una transacción para que dos pedidos simultáneos no se pasen.
function guardarMemoria(scopeTipo, scopeId, coleccion, clave, valor) {
  if (Buffer.byteLength(valor) > LIMITES_MEMORIA.bytesPorDoc) throw new Error("muy largo");

  const guardar = db.transaction(() => {
    const docs = db.prepare(`
      SELECT COUNT(*) AS n FROM ai_docs WHERE scope_tipo = ? AND scope_id = ? AND coleccion = ?
    `).get(scopeTipo, scopeId, coleccion).n;

    if (docs === 0) {
      const colecciones = db.prepare(`
        SELECT COUNT(DISTINCT coleccion) AS n FROM ai_docs WHERE scope_tipo = ? AND scope_id = ?
      `).get(scopeTipo, scopeId).n;
      if (colecciones >= LIMITES_MEMORIA.colecciones) throw new Error("muchas colecciones");
    } else if (docs >= LIMITES_MEMORIA.docsPorColeccion) {
      const existe = db.prepare(`
        SELECT 1 FROM ai_docs WHERE scope_tipo = ? AND scope_id = ? AND coleccion = ? AND clave = ?
      `).get(scopeTipo, scopeId, coleccion, clave);
      if (!existe) throw new Error("colección llena");
    }

    db.prepare(`
      INSERT INTO ai_docs (scope_tipo, scope_id, coleccion, clave, valor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(scope_tipo, scope_id, coleccion, clave) DO UPDATE SET
        valor = excluded.valor,
        updated_at = CURRENT_TIMESTAMP
    `).run(scopeTipo, scopeId, coleccion, clave, valor);
  });
  guardar();
}

function getColecciones(scopeTipo, scopeId) {
  return db.prepare(`
    SELECT coleccion, COUNT(*) AS docs FROM ai_docs
    WHERE scope_tipo = ? AND scope_id = ?
    GROUP BY coleccion ORDER BY coleccion
  `).all(scopeTipo, scopeId);
}

function getMemoria(scopeTipo, scopeId, coleccion) {
  return db.prepare(`
    SELECT clave, valor, updated_at FROM ai_docs
    WHERE scope_tipo = ? AND scope_id = ? AND coleccion = ?
    ORDER BY clave
  `).all(scopeTipo, scopeId, coleccion);
}

// clave null = la colección entera.
function borrarMemoria(scopeTipo, scopeId, coleccion, clave) {
  if (clave == null) {
    return db.prepare(`DELETE FROM ai_docs WHERE scope_tipo = ? AND scope_id = ? AND coleccion = ?`)
      .run(scopeTipo, scopeId, coleccion).changes > 0;
  }
  return db.prepare(`DELETE FROM ai_docs WHERE scope_tipo = ? AND scope_id = ? AND coleccion = ? AND clave = ?`)
    .run(scopeTipo, scopeId, coleccion, clave).changes > 0;
}

// De paso poda el grupo: si cambió el LLM la charla arranca de cero, y lo de
// más de 24 h no se usa más. Así la tabla no crece sin un cron aparte.
function guardarCharla(groupId, llmId, pregunta, respuesta, ts) {
  const guardar = db.transaction(() => {
    db.prepare(`DELETE FROM live_history WHERE group_id = ? AND (llm_id != ? OR ts < ?)`)
      .run(groupId, llmId, ts - HISTORIAL_MS);
    db.prepare(`INSERT INTO live_history (group_id, llm_id, pregunta, respuesta, ts) VALUES (?, ?, ?, ?, ?)`)
      .run(groupId, llmId, pregunta, respuesta, ts);
  });
  guardar();
}

function getCharla(groupId, llmId, desdeTs) {
  return db.prepare(`
    SELECT * FROM live_history WHERE group_id = ? AND llm_id = ? AND ts >= ? ORDER BY ts, id
  `).all(groupId, llmId, desdeTs);
}

function borrarCharla(groupId) {
  db.prepare(`DELETE FROM live_history WHERE group_id = ?`).run(groupId);
}

// guardarCharla solo poda el grupo que vuelve a hablar: lo de los chats que
// no hablan más lo barre el cron diario con esto.
function purgarCharla(antesTs) {
  return db.prepare(`DELETE FROM live_history WHERE ts < ?`).run(antesTs).changes;
}

module.exports = {
  isImagesEnabled,
  setImagesEnabled,
  esNombreDeRelleno,
  renombrarGrupo,
  guardarLlmAgent,
  getLlmAgent,
  getLlmAgentPorHash,
  getLlmAgentPorDueno,
  borrarLlmAgent,
  setGroupLive,
  getGroupLive,
  borrarGroupLive,
  guardarLlmKey,
  getLlmKey,
  getLlmKeysPorDueno,
  getLlmKeyPorDueno,
  borrarLlmKey,
  borrarLlmKeyPorId,
  setLlmKeyModelo,
  setLlmKeyLimite,
  compartirLlmKey,
  dejarDeCompartirLlmKey,
  getLlmKeysDeGrupo,
  consumirUsoLlmKey,
  getLlmKeysInactivas,
  marcarAvisoLlmKey,
  LIMITES_MEMORIA,
  MAX_RECORDATORIOS,
  crearRecordatorio,
  getRecordatoriosDe,
  borrarRecordatorio,
  getRecordatoriosVencidos,
  reprogramarRecordatorio,
  borrarRecordatorioPorId,
  guardarMemoria,
  getColecciones,
  getMemoria,
  borrarMemoria,
  guardarCharla,
  getCharla,
  borrarCharla,
  purgarCharla,
  addGroup,
  registrarChatPrivado,
  getCarryCostos,
  setCarryCostos,
  addAlerta,
  getAlertasDeChat,
  getTodasLasAlertas,
  countAlertasDeChat,
  deleteAlerta,
  deleteAlertas,
  MAX_ALERTAS_POR_CHAT,
  guardarPizarra,
  guardarMatba,
  getPizarraAnterior,
  getMatbaHistoria,
  contarMatba,
  resumenMatba,
  contarDiasDeHistoria,
  isPhrasesEnabled,
  setPhrasesEnabled,
  getAllGroups,
  reactivateGroup,
  deleteGroupCompleto,
  setMarketEnabled,
  setMarketTime,
  isMarketEnabled,
  getMarketGroups,
  markMarketSent,
  getGranosEnviados,
  marcarGranosEnviados,
  limpiarGranosEnviados,
  removeGroup,
  getActiveGroups,
  getGroup,
  getGroupSettings,
  setLanguage,
  requestCustomLibrary,
  switchToDefault,
  checkAndActivateCustom,
  addCustomPhrase,
  getCustomPhrases,
  countCustomPhrases,
  getRandomCustomPhrase,
  getSendTime,
  setSendTime,
  setFrequency,
  deleteCustomPhrase,
  getCustomPhrasesList,
  deleteMultiplePhrases,
  getGroupToken,
  activateCustomNow,
  setBirthday,
  getBirthdaysList,
  countBirthdays,
  getBirthdaysDelDia,
  markBirthdayGreeted,
  deleteBirthday,
  addIdea,
  getIdeasList,
  getIdeasRanking,
  countIdeas,
  countIdeasHoyDeAutor,
  deleteIdeas,
  saveIdeaPoll,
  getIdeaPoll,
  getPollsRecientes,
  getPollsDeGrupo,
  aplicarVotosDePoll,
};