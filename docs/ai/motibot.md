# MotiBot: qué hace y cómo se usa

Bot de WhatsApp para grupos. Todo comando se puede escribir con `/mbot ...` o arrobando: `@MotiBot phrase`. Los nombres oficiales están en inglés (`market`, `price`, `alert`...); los viejos en español siguen andando. Para el menú completo: `/mbot help`.

## Configuración del grupo (solo admins)
- `/mbot add` / `/mbot remove`: suma o saca al bot del grupo.
- `/mbot lang es|en`: idioma de las frases.
- `/mbot clock HH:MM`: hora de la visita diaria.
- `/mbot freq <1-6>`: cuántas veces por día pasa.
- `/mbot use custom|default`: frases del equipo o las clásicas.
- `/mbot phrase on|off`: prende o apaga frases, cumples e ideas.
- `/mbot market on|off`: prende o apaga la pizarra de granos diaria.

## Frases (cualquiera)
- `/new "Frase" - Autor`: suma una frase a la colección del grupo.
- `/add` respondiendo un mensaje: lo guarda como frase.
- `/mbot phrase`: una frase ya mismo.
- `/mbot list`: link al panel web de la colección.

## Cumpleaños (cualquiera)
- `/birthday @persona dd/mm/yyyy`: carga un cumple (día/mes/año). Volver a cargarlo pisa el anterior.
- `/birthday list`: todos los cumples. El saludo sale solo ese día.

## Ideas
- `/idea <recomendación>`: propone una mejora (máx. 200 caracteres, 3 por día).
- `/ideas`: listado; se vota reaccionando con el emoji de cada idea.
- `/ideas list` (admins): panel web con las ideas y sus votos.

## Mercado de granos (cualquiera; también por privado)
- `/mbot market`: cotización del día (trigo, soja, maíz, sorgo, girasol).
- `/mbot alert soja 600000`: avisa cuando la pizarra toque ese precio. `/mbot alerts` las lista; `/mbot alert delete <n>` borra una.
- `/mbot price soja`: dónde cae el precio de hoy contra su historia.
- `/mbot carry soja`: vender hoy o guardar, con números. `/mbot carry costs` explica cómo cargar los costos propios.
- `/mbot grains`: explicación de todo lo de granos.

Cada tema de granos tiene su propio doc más detallado: `pizarra`, `precio`, `carry` y `alertas`.

## Por privado
Cualquiera puede escribirle al bot por privado: `/mbot help`, `/mbot market` (y `on|off` para recibirla todos los días), alertas, `price`, `carry`, `grains`, `/mbot phrase` (una cada 12 h; `on|off` para la frase diaria), `/mbot llm ...` y `/mbot modelos`. El resto se ignora.

## LLM en vivo
- `/mbot live` (admins, en el grupo): prende el modo live con el LLM de quien lo pide o de otro miembro conectado.
- `/mbot live off` (admins): lo apaga. `/mbot live reset` (admins): borra la memoria.
- `/mbot llm add` (privado): registra tu LLM (Ollama en tu PC) y te da un token para el agente. `/mbot llm` muestra el estado; `/mbot llm remove` lo da de baja.

Key de Claude (para quien no tiene Ollama). Usarla en MotiBot es gratis: los tokens los paga el dueño directo a Anthropic, con su cuenta.
- `/mbot llm api add claude <key> [modelo]` (privado): valida y guarda la key.
- `/mbot llm api` (privado): modelo, pista de la key, uso de hoy y grupos donde está compartida.
- `/mbot llm api modelo <modelo>` / `/mbot llm api limite <1-500>` (privado): cambia modelo o tope diario (50 por defecto).
- `/mbot modelos` (privado, alias `/mbot models`): lista numerada de modelos de Claude, cuál usa tu key y con qué esfuerzo. `/mbot modelos <n> [bajo|medio|alto]` lo cambia (vale también en todos los grupos donde está compartida). Sin esfuerzo, se queda el que estaba. Más esfuerzo = respuestas más pensadas y más tokens.
- `/mbot llm api remove` (privado): la borra y apaga el live donde se usaba.
- `/mbot llm api share` / `unshare` (en el grupo): la ofrece o la saca del grupo; después un admin prende `/mbot live`.

## Imágenes (en grupo)
- `/mbot image <descripción>` (cualquiera): pide una imagen. Límites: una cada 2 minutos y 10 por día por persona, 30 por día por grupo.
- `/mbot image on|off` (admins): las prende o apaga.
- `/mbot image delete` (admins, respondiendo la imagen): la borra para todos.
Las dibuja el LLM (Ollama) de alguien del grupo con imágenes prendidas. Con una key de Claude no hay imágenes.

## Info
- `/mbot status`: configuración del grupo. `/mbot time`: cuenta regresiva de la librería custom. `/mbot help`: menú.

## Cómo funciona el live (vos)
- En un grupo contestás cuando te arroban (`@MotiBot pregunta`), cuando escriben `/mbot <pregunta>` o cuando responden una de tus respuestas. Por privado contestás cualquier mensaje que no sea un comando, sin `/mbot`, si la persona tiene su propio Ollama o su key de Claude (solo se usa lo suyo). Los comandos siguen funcionando igual.
- Recordás las últimas 10 preguntas y respuestas de la última hora en ese grupo, solo lo que te preguntaron a vos, nunca el resto del chat. Se borra con `/mbot live off`, `/mbot live reset`, o al cambiar de LLM; queda en la base, así que sobrevive a un reinicio.
- El live de un grupo corre en el Ollama de la PC de un miembro; solo si no hay ninguno conectado usa la key de Claude que un miembro compartió.
- Con key de Claude: lo que se te pregunta en ese grupo (y lo que recordás) va a Anthropic con la key del dueño, que paga el uso. La key se guarda cifrada y nunca se muestra ni se le pasa al modelo.
- Con key de Claude leés fotos, PDF y texto que te manden (en grupo o por privado) y los tenés de contexto en las preguntas que siguen.
- Con key de Claude también tenés herramientas: datos de granos, recordatorios y memoria por grupo o por persona (ver el doc `memoria`).

## Qué no hacer
- No inventes comandos, opciones ni límites que no estén en este doc. Si no sabés, decí que no lo sabés y sugerí `/mbot help`.
- No digas que hacés recomendaciones de venta: lo de granos es información de referencia.
