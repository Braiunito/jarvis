# Alertas y notificaciones

Lo que Jarvis —o cualquier script, cron o Claude con la clave— quiere que sepas aunque no estés
mirando la consola. Aparecen en la campana de la cabecera, al lado del escudo, y en la pantalla
**Alertas** (`/alerts`); y según su importancia suenan como notificación en los dispositivos que las
tengan activadas (Android, escritorio, e iPhone con la app añadida a la pantalla de inicio).

## Los dos ejes: importancia y origen

| Importancia | Qué hace | Para qué |
|---|---|---|
| `low` | sólo se apunta en la bandeja; nunca suena | que conste: un trabajo cancelado, un host que vuelve |
| `normal` | suena | algo terminó y conviene saberlo |
| `high` | suena con urgencia alta | algo falló y hay que mirar |
| `critical` | suena y se queda en pantalla hasta quitarla | algo está roto ahora |

Cada dispositivo elige además su **mínimo** (por defecto `normal`): un teléfono puede quedarse sólo
con `high` y `critical` mientras el escritorio recibe todo.

El origen son tres datos:

- **tipo** — `api` si llegó por `POST /api/alerts` (con la clave o con sesión), `jarvis` si la creó
  el propio core. Quien llama por la API **no puede** declararse `jarvis`.
- **máquina** — la que la mandó: `braian` para el puesto de desarrollo, `zeus` para el bastión,
  `goro2`… Por la API la declara quien llama (`host`); si no la dice, queda la IP que vio el gateway.
- **remitente** (`app`) — quién dentro de esa máquina: `claude-code`, `backup`, `runs/claude`, `salud`…

## Lo que cuenta Jarvis por su cuenta

- **Cada trabajo que termina**, con la máquina donde corrió y `runs/<agente>` como remitente:
  terminado → `normal`, fallido o pasado de tiempo → `high`, cancelado → `low`. El título dice *qué*
  se pidió («Terminó: arreglar el login»), el cuerpo cómo acabó y en qué máquina, modelo y tiempo, y
  el detalle trae el pedido y la respuesta completos. Tocarla abre **la conversación** (`/w/<id>`);
  la acción «Detalle del trabajo» lleva al run. Un trabajo que **se queda esperando tu respuesta**
  avisa en `high`, y cuando termina esa misma alerta se actualiza en vez de sumar otra
  (clave `run:<id>`). Se apaga con `JARVIS_ALERTS_RUNS=false`.
- **Una IA de una sala que necesita tu OK** (ver [más abajo](#pedidos-de-aprobación-en-las-salas)) →
  `high`, o `critical` si el agente lo marca así.
- **Cambios de salud**, mirando cada `JARVIS_ALERTS_HEALTH_WATCH_MS` (5 min; `0` lo apaga): un host
  que deja de responder, el índice de sesiones caído, cancelaciones sin confirmar → `high`; la base del
  core → `critical`; y cuando vuelven, `low`. Un cambio tiene que verse **dos veces seguidas** antes de
  avisar, y la primera vuelta tras arrancar sólo aprende: un host apagado desde hace una semana no
  dispara nada al desplegar. Cada chequeo tiene **una sola alerta viva** (clave `health:<chequeo>`):
  si cae y vuelve varias veces sube su contador (×3) en vez de llenar la bandeja, y al recuperarse
  dice cuánto estuvo mal.
- **Cada arranque del core**, en `low`, con enlace a Salud: sirve para confirmar un despliegue desde
  el teléfono. Varios arranques seguidos se juntan en una.

## La API

```
POST /api/alerts
Authorization: Bearer <clave>
Content-Type: application/json

{
  "title": "Backup terminado",          // obligatorio, ≤ 200
  "body": "3,2 GB en 4 min",            // opcional, ≤ 4000
  "importance": "normal",               // low | normal | high | critical (por defecto normal)
  "host": "braian",                     // la máquina de origen
  "app": "backup",                      // el remitente
  "link": "/runs/r123",                 // adónde lleva tocarla: ruta de la consola o URL http(s)
                                        //   (también vale como "href" o "redirect": es lo mismo)
  "detail": "## Qué pasó\n…",           // opcional, markdown, ≤ 20000: contexto largo
  "actions": [                          // opcional, ≤ 3 botones (los 2 primeros, también en la notificación)
    { "label": "Ver el log", "href": "https://ci.example.com/123" }
  ],
  "key": "backup:diario",               // opcional: identidad estable, ver «Alertas que evolucionan»
  "notify": true                        // opcional: false la guarda sin sonar
}
```

Responde `201` con la alerta guardada, incluido `pushedTo`: a cuántos dispositivos llegó, y `mode`:
`created`. Si la alerta fue a parar a otra existente responde `200` con `mode: "updated"` o
`"coalesced"`. Errores:
`400` si el cuerpo no cumple (campos de más incluidos), `401` clave mala, `403` la clave usada para
otra cosa que crear, `429` más de 30 por minuto (`JARVIS_ALERTS_API_PER_MINUTE`) o demasiados
intentos con clave mala desde la misma IP.

**La clave sólo abre esa puerta.** No lee la bandeja, no marca nada, no toca runs ni terminales: el
gateway la comprueba sólo en `POST /api/alerts` y reenvía al core como el usuario de servicio
`alerts-api`. Que se filtre es ruido en el teléfono, no un acceso a la flota. Una clave mala es `401`
aunque la petición traiga cookie o venga de la LAN con el modo de pruebas puesto.

La otra cosa que la clave puede hacer es **editar una alerta que creó ella** (`PATCH
/api/alerts/al…`): nunca una que generó Jarvis.

### Alertas que evolucionan

Una alerta no tiene por qué ser una foto fija:

- **`key`**: crear con una clave que ya existe *actualiza* la última alerta con esa clave (del mismo
  tipo de origen) en lugar de crear otra: vuelve a «sin leer», sube su revisión y su contador (×N), y
  conserva el detalle, el enlace y las acciones que no se manden. En el teléfono reemplaza la
  notificación anterior y vuelve a sonar.
- **Sin clave**, una alerta con el mismo título y origen que otra sin leer de los últimos 10 minutos
  se **junta** con ella (×2, ×3…) y se queda con la importancia mayor. Sólo vuelve a sonar si sube
  de importancia.
- **`PATCH /api/alerts/:id`** cambia lo que se mande: `title`, `body`, `detail`, `importance`,
  `link`/`href`/`redirect`, `actions` y `appendDetail` (≤ 8000), que añade al final del detalle —un
  proceso largo puede ir escribiendo su bitácora ahí—. Con `"notify": true` vuelve a sonar.

### Rutas de la consola

`GET /api/alerts` (filtros `importance`, `originKind`, `host`, `app`, `unread`, `q` —busca en título,
cuerpo, detalle, máquina y remitente— y `before` para paginar), `GET /api/alerts/:id`,
`POST /api/alerts/read`, `POST /api/alerts/clear` (borra las leídas), `DELETE /api/alerts/:id` y
`/api/alerts/push/*` son de la consola y piden sesión. La lista se ordena por **última vez que la
alerta se movió**, no por cuándo nació. El contrato está en
[`packages/contracts/src/alerts.ts`](../packages/contracts/src/alerts.ts).

## Desde la terminal: `jarvis-alert`

[`bin/jarvis-alert`](../bin/jarvis-alert) es un cliente de una línea (bash + curl, con `jq` o
`python3` para el JSON):

```bash
jarvis-alert "Despliegue terminado"
jarvis-alert -i high -a backup -l /health "Backup falló" "disco lleno en /var"
make test 2>&1 | tail -20 | jarvis-alert -i high "Las pruebas fallan" -
```

| Opción | Para qué |
|---|---|
| `-i low\|normal\|high\|critical` | importancia |
| `-a app` · `-H host` | remitente y máquina |
| `-l ruta-o-url` | adónde lleva tocarla |
| `-d texto` | detalle en markdown (`-d -` lo lee de la entrada estándar) |
| `-A "Etiqueta=href"` | un botón; se repite hasta 3 veces |
| `-k clave` | identidad estable: la segunda vez actualiza la misma alerta |
| `-q` | guardar sin sonar |
| `-u al…` | editar una alerta existente (`-D` añade al detalle, `-n` vuelve a sonar) |

```bash
jarvis-alert -k deploy:web -d - -A "Ver el sitio=https://example.com" "Desplegando web" < plan.md
jarvis-alert -u alXXXXXXXXXXXXXXXX -D "Paso 3/5 listo" -q
```

Lee `JARVIS_ALERTS_URL`, `JARVIS_ALERTS_KEY` y `JARVIS_ALERTS_HOST` del entorno o de
`~/.config/jarvis/alerts.env` (modo 600). Dentro de Claude Code el remitente por defecto es
`claude-code`. Nunca espera más de 20 s: un aviso no puede colgar la tarea que avisa.

Para instalarlo en otra máquina: copiar el script a `~/.local/bin/` y crear el `alerts.env`. En el
propio bastión la URL puede ser `http://127.0.0.1:8080` (el gateway escucha ahí en modo `host-tls`).

## Claude Code: avisar al terminar y al pedir permiso

[`bin/jarvis-alert-hook`](../bin/jarvis-alert-hook) es un hook de Claude Code. Instalado como hook
**global** (en `~/.claude/settings.json`, así vale para cualquier Claude de la máquina en cualquier
carpeta), avisa a Jarvis **sólo de las tareas largas** —15 minutos o más desde que se le pidió,
`JARVIS_ALERTS_MIN_MINUTES` para cambiarlo—:

- en **`Stop`** —un Claude termina una tarea larga— con `normal`: «Claude terminó (23 min): <título
  de la sesión>» y el final de lo que dijo;
- en **`Notification`** —una tarea larga se queda esperando un permiso o una respuesta— con `high`.
  El aviso de «lleva un rato inactivo» se ignora siempre: llega después de cada `Stop`.

La duración se mide con lo que escribe el propio Claude Code: cada entrada del transcript lleva el
`promptId` del turno, y la primera con ese id es el momento en que se pidió la tarea. Es el mismo
inicio desde el que Claude Code cuenta su `turn_duration` (comprobado turno a turno: coinciden al
décimo de segundo), que no se puede leer directamente porque se escribe justo después del hook. Si
no se puede medir —sin id, transcript sin moverse en 10 minutos, como un `/clear` sobre una sesión
vieja— no se avisa. Cada turno se mide aparte: un turno que Claude Code empieza solo (un subagente
en segundo plano que termina, una vuelta de `/loop`) cuenta desde que empezó él, no desde la
última vez que escribiste.

```json
"hooks": {
  "Stop":         [{ "hooks": [{ "type": "command", "command": "/home/<usuario>/.claude/hooks/jarvis-alert-hook", "async": true, "timeout": 30 }] }],
  "Notification": [{ "hooks": [{ "type": "command", "command": "/home/<usuario>/.claude/hooks/jarvis-alert-hook", "async": true, "timeout": 30 }] }]
}
```

Cada sesión tiene su propia alerta (clave `claude:<máquina>:<sesión>`): el «esperando permiso» y
el «terminó» de una misma tarea son la misma alerta que se actualiza. El enlace abre la carpeta en
Sesiones, y el detalle trae la carpeta, la sesión, el tiempo y el texto completo.

Va con `async`, así que Claude no espera al envío (y medir cuesta unos 70 ms con un transcript de
18 MB); no escribe nada en la salida estándar y sale siempre con 0. Necesita `jarvis-alert` y su `alerts.env`. `JARVIS_ALERTS_HOOK=off` lo apaga para una
sesión o un `claude -p` que no deba sonar. Una sesión ya abierta puede no verlo hasta abrir `/hooks`
o reiniciarla.

## Pedidos de aprobación en las salas

Cuando una IA de una [sala de máquinas](machine-room/) necesita tu visto bueno para seguir, lo pide
con `reply --needs-approval --reason "…"` (o `approval: true` en `POST /agent/messages`; `--critical`
lo sube a `critical`). Eso:

- deja el mensaje marcado **«Espera tu OK»** en la sala, con botones **Aprobar** y **Rechazar** (y
  una nota opcional), un aviso arriba de la conversación y un contador en la lista de salas;
- lanza una alerta `high` «<agente> necesita tu OK · <sala>» que abre **ese mensaje** en esa sala;
- al decidir, el agente recibe la respuesta como mensaje dirigido («✅ Aprobado: …» / «❌
  Rechazado: …») en respuesta a su pedido, y la alerta pasa a `low`, leída y sin sonar.

Un cliente viejo que escribe al operador «necesito tu OK / aprobación / permiso para…» también
dispara el aviso, aunque no use la opción.

## Cómo llega al teléfono

El core firma cada envío con VAPID y cifra el mensaje con `aes128gcm` (RFC 8291/8292), escrito con
`node:crypto` sin dependencias y probado contra el vector del propio RFC
([`apps/core/test/webpush.test.ts`](../apps/core/test/webpush.test.ts)). El par VAPID lo genera el core
la primera vez y lo guarda en su base (`push_vapid`); **cambiarlo obliga a reactivar cada
dispositivo**, por eso sólo se fija por entorno (`JARVIS_PUSH_VAPID_*`) si hay que conservarlo al
cambiar de base. `JARVIS_PUSH_SUBJECT` tiene que ser un `mailto:` o un `https:` reales: Apple rechaza
el envío si no.

La notificación lleva el título (con ×N si se repitió), el cuerpo y hasta **dos botones** con las
acciones de la alerta. Tocarla abre su enlace; sin enlace, abre la alerta en la bandeja
(`/alerts/<id>`), desplegada. Una actualización **reemplaza** la notificación anterior en vez de
apilar otra.

Un dispositivo que el servicio de push da por perdido (404/410) se borra solo; uno que falla guarda
el último error, que se ve en la pantalla de Alertas, y se olvida a los 20 fallos seguidos.

La consola es una PWA mínima: manifiesto, iconos y un service worker (`/sw.js`) que sólo hace
notificaciones —no cachea nada: sin el servidor, Jarvis no tiene nada que enseñar—. En iOS las
notificaciones sólo existen con la app **añadida a la pantalla de inicio** (Compartir → Añadir a
pantalla de inicio) y abierta desde ahí.

## Qué se guarda

Una sola bandeja para toda la casa, en la base del core (migración 20: `alerts`,
`push_subscriptions`, `push_vapid`; la 33 añade detalle, acciones, clave, revisión y contador, y el
estado de aprobación de los mensajes de sala). Se quedan 30 días (`JARVIS_ALERTS_RETENTION_DAYS`) y como mucho
2000 (`JARVIS_ALERTS_MAX_STORED`); lo viejo se borra al entrar lo nuevo.

**Volver atrás**: el código anterior a la migración 20 se niega a arrancar con una base que ya la
tiene. La vuelta atrás es restaurar la copia de `bin/jarvis backup`, como con la 19.
