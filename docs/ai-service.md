# La IA de la casa

Jarvis usa las suscripciones que ya están abiertas en el bastión —Claude, Codex, OpenCode— para cosas
pequeñas: poner nombres, buscar, ordenar un mensaje. No hace falta otra clave ni otro servicio.

## Qué se hace con ella

| Dónde | Qué hace |
|---|---|
| Sesiones y Trabajo, la varita | **Renombrar** lo que se ve en esa lista, con su filtro y su búsqueda. Enseña el antes y el después, y se deshace. |
| Al lado de la lupa, y en «Ir a» | **Buscar con IA**: se describe lo que se recuerda y dice qué encaja y por qué. |
| La caja de escribir, con un mensaje largo | **Ordenar el mensaje** antes de mandarlo. No manda nada; se lee y se deshace. |
| **Efímero**, en el carril (`/quick`) | **Preguntar algo de pasada**: una charla que no se guarda. Ver abajo. |
| La casilla de la hoja de renombrar | **Poner nombre solo** a cada trabajo que termina y a su sesión. Apagado de fábrica. |

Renombrar va por pantalla y no sobre las dos listas a la vez para que lo que se ve y lo que cambia sean lo
mismo. El nombre es de Jarvis: en la máquina no cambia nada. **El que escribió una persona no se toca.**

## Lo que promete

- **No deja rastro.** Una pregunta de éstas no es un trabajo ni una sesión: no sale en ninguna lista. Claude y
  Codex se lanzan sin guardar la conversación; OpenCode siempre la guarda, así que se borra al salir, también
  si falla. La tarea y su resultado viven en la memoria del core una hora.
- **No toca nada.** Claude y OpenCode van sin herramientas, salvo buscar en internet en el modo efímero. Codex no tiene esa opción: va en sólo lectura y sin
  consola, aplicaciones, extensiones ni búsqueda web.
- **Sólo usa las cuentas del bastión.** En otras máquinas puede haber cuentas de otras personas.
- **En automático elige entre Claude y Codex**, la que más cuota tenga, y si falla prueba la otra. OpenCode sólo
  se usa si se elige: habla con el modelo que tenga puesto, que puede ser de un tercero.

Sí gasta cuota, y lo que se manda —títulos, carpetas y principio de los mensajes— lo lee el proveedor de esa cuenta.

## El modo efímero

Una charla para dudas rápidas. Se elige con qué IA, sin cambiar la que se usa para lo demás.

- **La conversación sólo está en la pestaña**, en una variable (`apps/web/src/api/quick.ts`): ni en `localStorage`, ni en
  la URL. Se manda entera con cada pregunta. Aguanta cambiar de pantalla; se va al borrar, recargar, cerrar o salir.
- **El core no la escribe en ningún sitio.** La respuesta espera en memoria a que la recojan y entonces se borra
  (`DELETE /api/ai/jobs/:id`); si no viene nadie, a los 10 minutos. Una prueba busca el texto en toda la base y en disco.
- **OpenCode va sobre una copia de su base en `/dev/shm`**, que se tira al salir: borrar la sesión no basta, porque sqlite
  deja el texto en el fichero hasta que lo pisa. Si la máquina no tiene Python, ahí OpenCode no contesta.
- **Puede buscar en internet** con Claude y Codex, y nada más. OpenCode no.
- **Lo que no promete**: el proveedor recibe la pregunta y la trata según la política de esa cuenta.

## Ajustes

| Variable | De fábrica | |
|---|---|---|
| `JARVIS_AI_HOST` | el bastión | la máquina que presta sus suscripciones |
| `JARVIS_AI_CLAUDE_MODEL` | `haiku` | vacío en las otras dos es el modelo de su CLI |
| `JARVIS_AI_CODEX_MODEL` | | |
| `JARVIS_AI_OPENCODE_MODEL` | | |

Qué IA se usa y los nombres automáticos se eligen en la interfaz y se guardan en la base (`ai_settings`).

## Usarla para otra cosa

`AiService` (`apps/core/src/ai/service.ts`) tiene dos piezas:

- `ask(prompt, motor, { timeoutMs })` pregunta y devuelve el texto. Hay tres preguntas a la vez como mucho.
- `start(quién, tipo, trabajo)` lo convierte en una tarea que la web sigue por `GET /api/ai/jobs/:id`.

Así lo usa [WhatsApp](whatsapp.md), con sus propias rutas: sus tareas llevan conversaciones, así que se piden en
`/api/whatsapp/jobs/:id`, que exige haber entrado con la cuenta, y en `/api/ai/jobs` no existen.

Lo que llega dentro de un prompt son datos de otros: se marca como tal y **la respuesta se valida siempre** antes
de usarla (`readNames`, `readMatches`). En la web, `useAiTask` guarda la tarea fuera de la hoja que la lanzó.

Ver vídeos y escuchar audios es otro servicio sobre la misma cuenta: [media.md](media.md).

«Preguntar aparte» (`/btw`) no pasa por aquí: corre en la máquina de su sesión, con su cuenta.
