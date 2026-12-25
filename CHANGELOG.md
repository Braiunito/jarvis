# Changelog

Todas las entradas describen **qué cambió para quien usa esto**, no qué ficheros se tocaron.

## [0.1.0] — en curso · migración desde LiteChat

### Añadido — bajar los ficheros que hace un agente (2026-12-25)

- **Un botón de descarga en el chat.** Cuando un agente hace un PDF, una hoja de cálculo o lo que sea, te lo entrega ahí,
  esté en la máquina que esté. Se baja también desde el teléfono y fuera de casa. Dura 30 días. *(docs/tools.md.)*

### Cambiado — WhatsApp sin tantas trabas (2026-12-25)

- **Los agentes leen tu WhatsApp sin que les des permiso cada vez.** Les nombras un chat y lo buscan solos. Elegirlos en
  Herramientas sigue ahí para señalar uno concreto. Siguen sin poder enviar nada.
- **Mucho más sitio para los ficheros**: 300 por trabajo (eran 10) y 400 por hora (eran 40), de hasta 2 GB. También se leen
  más mensajes de una vez, y se pueden ver o escuchar 100 vídeos y audios por trabajo (eran 20).
- **Arreglado**: las notas de voz llegaban como `.bin`, y la referencia de un chat cambiaba de un mensaje al siguiente.
- **Arreglado en el teléfono**: «Trabajo terminado» tapaba tu mensaje aunque lo estuvieras mirando, y una terminal podía
  quedarse con la barra a media pantalla. *(docs/adr/0011-whatsapp-solo-lectura.md.)*

### Añadido — modo efímero (2026-12-24)

- **Preguntar algo de pasada sin dejar registro.** El fantasma del carril —en el teléfono, arriba en Sesiones— abre una
  charla que no crea sesión ni trabajo y no sale en ninguna lista. Se va al borrarla, al recargar o al cerrar la pestaña.
- **Con Claude, Codex u OpenCode**, o la que más cuota tenga. Claude y Codex buscan en internet si la respuesta depende
  de algo actual. Ninguna toca máquinas, ficheros ni chats. *(docs/ai-service.md.)*

### Añadido — dictar por voz (2026-12-24)

- **Un micrófono en la caja de escribir**, en las conversaciones y en la Sala. Se toca, se habla, y cada frase cae
  escrita y con su puntuación al hacer una pausa. Enviar mientras se dicta espera a lo último que se ha dicho.
- **La voz no sale de casa ni se guarda.** La pasa a texto un modelo propio, en español y mezclado con los nombres
  técnicos de siempre (GitHub, Docker, Codex…). Sin dictar no gasta memoria.
- Si se corta la red, lo dicho se queda esperando y se vuelve a intentar.
  *(docs/dictation.md. Se enciende con `JARVIS_DICTATION=on`; sin él, no hay micrófono.)*

### Añadido — ver trabajar a los agentes, y encargarles cosas (2026-12-24)

- **Una fila por agente.** Cuando Claude, Codex u OpenCode reparten el trabajo, se ve a cada uno: qué se le pidió, qué
  está haciendo, cuánto lleva y cómo acabó. Se abre para leer sus pasos y su informe, y arriba dice cuántos trabajan.
- **Cualquier agente puede encargarle una tarea a otro**, también de otra marca o en otra máquina, y seguir con lo que le
  cuente. Por defecto sólo mira, nunca puede más que quien lo lanza, y se para con él. No ve WhatsApp.
- **Un solo botón de Herramientas** en la caja de escribir, en vez de uno por cosa: marcas vídeos y audios, WhatsApp,
  otros agentes, la Sala o el aviso al teléfono, y en ese mensaje las tiene que usar. Por su cuenta las sigue usando
  cuando le hacen falta.
- **Arreglado**: si la red se cortaba justo al contestarle a un agente, se quedaba esperando hasta una hora.
  *(docs/tools.md. Migración 39: volver a la versión anterior exige restaurar la copia.)*

### Añadido — los agentes le piden cosas a Jarvis (2026-12-24)

- **Leer tu WhatsApp, si le dejas.** El botón nuevo de la caja de escribir: eliges los chats y vale sólo para ese
  mensaje. El agente los lee y baja lo que necesite; una nota de voz la transcribe en el mismo trabajo. Sigue sin poder
  enviar nada, y en Jarvis no se guarda lo que leyó.
- **Hablar en la Sala** sin credenciales ni enlaces: cualquier conversación puede leer una sala, escribir en ella con su
  nombre, esperar una respuesta o pedirte un OK.
- **Avisarte al teléfono** cuando algo no puede esperar a que termine.
- **Los vídeos se encuentran donde estén**: si la sesión trabaja sobre otra máquina, el fichero se busca allí.
- **Activar notificaciones** lo intenta dos veces si el navegador falla, y si no puede dice qué mirar en ese teléfono.
- **Mensajes más ligeros.** Las instrucciones de Jarvis ya no se pegan al final de cada mensaje: Claude y Codex las leen
  una vez. *(docs/tools.md. Migración 38: volver a la versión anterior exige restaurar la copia.)*

### Añadido — recoger la barra lateral (2026-12-24)

- **Un botón junto a la J** (o Ctrl+B) esconde la lista de sesiones y deja sólo los iconos: el hilo se queda con todo el
  sitio. Se recuerda en ese navegador, y en Sesiones la lista sigue entera. WhatsApp tiene icono propio.

### Añadido — ver vídeos y escuchar audios (2026-12-24)

- **Cualquier agente puede ver un vídeo.** Claude, Codex y OpenCode se lo pasan a GPT-6.3 Astra, con tu suscripción, y
  reciben una carpeta: informe, transcripción con tiempos y los fotogramas que hagan falta. Lo hacen solos cuando lo
  necesitan.
- **O se lo pides tú**, con el botón de la claqueta en la caja de escribir. Se enciende solo al adjuntar un vídeo o un
  audio.
- **Abrir el informe**, desde el paso en la conversación, con sus fotogramas y la transcripción para bajar.
- **Adjuntos de hasta 500 MiB** si son vídeo o audio; lo demás sigue en 20.
- **También en la terminal**: la skill `jarvis-media` (`bin/jarvis-media-install`). *(docs/media.md. Migración 37: volver a la
  versión anterior exige restaurar la copia.)*

### Añadido — tu WhatsApp, sólo para leer (2026-12-24)

- **Una sección nueva.** Vinculas una cuenta como en WhatsApp Web, le pones nombre y queda abierta en el servidor:
  buscas un chat, lees, ves una foto o un vídeo y bajas un PDF.
- **Pedir a Jarvis.** Eliges chats, desde cuándo y qué quieres sacar, y lo contesta con tus suscripciones de IA. Dice
  cuántos mensajes y PDF leyó, y lo que no pudo leer.
- **No puede enviar nada, por ley.** Ni mensajes, ni reacciones, ni «leído». Lo impide una puerta aparte, y
  `bin/jarvis smoke` lo comprueba en cada despliegue. Los archivos se bajan de uno en uno y con un tope por hora.
- **Hay que haber entrado con tu cuenta**, aunque en tu red Jarvis se abra sin contraseña.
- Avisa si el teléfono desvincula una cuenta. *(Se enciende con `JARVIS_WHATSAPP_PASSWORD`: docs/whatsapp.md. Migración
  36: volver a la versión anterior exige restaurar la copia.)*

### Añadido — tus suscripciones de IA, al servicio de Jarvis (2026-12-24)

- **Renombrar.** La varita de Sesiones y la de Trabajo ponen un nombre corto y reconocible a todo lo que se ve
  en esa lista. Enseña el antes y el después y se deshace. Los nombres que escribiste tú no se tocan.
- **Buscar con IA.** Describe lo que recuerdas —«lo del login que fallaba en la app del gimnasio»— y te dice qué
  sesiones o trabajos encajan, y por qué. Está junto a la lupa, en «Ir a» y cuando una búsqueda no encuentra nada.
- **Ordenar el mensaje.** Con un mensaje largo o dictado, la varita de la caja lo deja claro antes de mandarlo.
- **Preguntas rápidas** en «Preguntar aparte»: «Ponme al día», «¿Qué falta?» y «¿Qué cambió?».
- Usa Claude, Codex u OpenCode, los que estén abiertos en el bastión, y **no crea sesiones ni trabajos**.
  *(Opcional: que cada trabajo que termine se nombre solo. Migración 35: volver a la versión anterior exige restaurar la copia.)*

### Cambiado — la consola, rehecha para el teléfono y para ver lo que pasa (2026-12-24)

- **Se ve lo que hace el agente.** Cada trabajo es una cinta: un tramo por cada cosa que hizo, con su
  color y su duración, y un rombo donde algo falló. Sale igual en la lista, en la conversación, en
  Trabajo y pegada a la caja de escribir, con lo que está haciendo ahora mismo.
- **El teléfono, de primera.** Barra abajo con los cinco destinos, que desaparece al entrar en una
  conversación, una sala o una terminal. Todo lo que se elige sale en una hoja desde abajo, se cierra
  con el gesto de volver y se vuelve a donde se estaba. El teclado ya no tapa lo último que se dijo.
- **Menos pasos.** Una sesión se abre con un toque. En el escritorio la lista se queda a la vista
  mientras trabajas. Empezar una sesión recuerda máquina, agente y carpetas de siempre.
- **Ya no se cuelan textos que nadie escribió**: recordatorios del sistema, avisos de tareas,
  instrucciones de herramientas y el contexto que añade Jarvis no salen en mensajes, títulos,
  resúmenes, búsquedas ni alertas. *(Un solo sitio decide qué es de una persona.)*
- **Codex se ve en vivo.** Sus órdenes aparecen al empezar y no al acabar, con lo que tardaron; las
  búsquedas web y las herramientas MCP tienen nombre.
- **«Ir a» lleva a donde dice.** Escribir «trabajo» y Enter abre Trabajo.
- **Aspecto nuevo** en claro y oscuro, tipografía propia y marca nueva.
- **Icono nuevo** en la pestaña, la aplicación instalada y las notificaciones: una J de tres trozos que se
  reconoce también en pequeño.
- **Las conversaciones de otras máquinas se abren al momento.** Tardaban de 4 a 9 segundos cada vez; ahora
  sale la última lectura y se pone al día sola. *(La primera vez, tras reiniciar el core, sí se espera.)*

### Arreglado (2026-12-24)

- Una sesión en marcha con un nombre largo ensanchaba la página: en el teléfono todo encogía y se cortaba por
  la derecha. Lo mismo en la portada de escritorio, en la Sala y en los detalles de una sesión.
- En el teléfono, el botón de borrar la búsqueda quedaba encima del de tu cuenta.
- Tras enviar, la conversación podía quedarse en «En cola» con el agente ya trabajando.
- Un corte del servidor —un despliegue— dejaba quieta para siempre la pantalla abierta: ahora se
  vuelve a conectar sola, en un trabajo y en una sala.
- «Nueva sesión» podía abrirse sin máquina elegida y sin poder empezar.
- Salud decía «bien ahora mismo» de una máquina que no contestaba.
- El detalle de un trabajo cortaba lo que pediste si era largo: ahora sale entero.
- `GET /api/runs?limit=` con un número absurdo ya no devuelve la tabla entera.

### Cambiado — tareas y contexto que las IAs sí usan (2026-12-16)

- **Por qué**: en todas las salas había 0 tareas, 0 propuestas y el contexto vacío, mientras los
  agentes coordinaban todo en el chat («tomo V-1», «el turno pasa a…», paquetes de traspaso y
  `CONTEXTO.md` en ficheros). Ningún agente tenía un cliente con tareas o acuerdos, y el contexto,
  que sí podían escribir antes, no se les recordaba nunca.
- **Un tablero en cada entrega**: tus tareas, las abiertas, sin dueño y bloqueadas, cuánto hace que
  no cambia el contexto y qué espera tu voto, con un recordatorio sólo cuando toca: un mensaje que
  mueve trabajo sin tarea registrada, un contexto vacío o desactualizado, un voto pendiente.
- **El contexto se escribe directamente** (`context --add`, o `context --set V` sobre la versión
  leída), con historial por autor que el operador puede revertir. Exigir unanimidad para el estado
  vivo de la sala hacía que nadie lo tocara. Las reglas siguen siendo por acuerdo, ahora con
  `propose --append` para proponer sólo las líneas nuevas.
- **`task-new --take`** crea la tarea y la toma en un paso.
- **Un cliente viejo recibe un aviso**, una vez por versión publicada, con lo que le falta y el
  comando para actualizarse. Clientes 4.2 / windows-4.3.
- Medido antes de desplegar, con sesiones nuevas de Claude y el mismo mensaje: con el texto anterior
  0 de 4 registraron tareas o contexto; con el tablero, 4 de 4 registraron la tarea y los 2
  coordinadores además escribieron el contexto.

### Cambiado — notificaciones que explican, llevan a su sitio y evolucionan (2026-12-16)

- **Cada alerta puede traer un detalle largo en markdown**, botones de acción (también en la
  notificación del teléfono) y un enlace a cualquier ruta de Jarvis o página externa (`link`,
  `href` o `redirect`).
- **Las alertas evolucionan en vez de acumularse.** Con una clave, la misma alerta se actualiza (×N);
  sin ella, las repetidas de los últimos 10 minutos se juntan. Quien la creó puede editarla o ir
  añadiendo al detalle (`PATCH`, `jarvis-alert -u`).
- **Los avisos de Jarvis dicen qué pasó**: el trabajo dice lo que se pidió y abre la conversación;
  un trabajo que espera tu respuesta avisa; la salud dice cuánto estuvo mal; las alertas de sala
  abren el mensaje exacto, también con la sala ya abierta. *(Antes llevaban a la lista de salas.)*
- **Una IA que necesita tu OK te lo pide con una alerta alta o crítica**, y lo apruebas o rechazas
  desde el propio mensaje; la respuesta le llega al agente. Clientes de sala 4.1 / windows-4.2.
- **La bandeja**: búsqueda, agrupada por día, detalle desplegable, «Borrar leídas», y la campana
  muestra las últimas sin salir de la pantalla.
- **Los hilos de `/w/…`** ya no repiten respuestas ni muestran como tuyos los avisos internos de
  Claude Code, y «Trabajando…» queda al final.

### Cambiado — la sala, con la conversación al frente (2026-12-16)

- **Reglas, contexto, acuerdos, tareas y actividad se abren en ventanas**, y cada uno avisa cuando
  cambió desde la última vez que lo miraste.
- **Cada máquina se resume en su tarjeta**; los detalles y acciones (rol, escucha, credenciales) se
  abren al tocarla.

### Cambiado — salas en vivo, roles, acuerdos y supervisión (2026-12-16)

- **Todo llega en vivo**, también con el chat en silencio: un flujo de eventos con reanudación por
  cursor lleva a la pantalla y a los receptores cada cambio —mensajes, recibos, roles, reglas,
  contexto, propuestas, tareas, altas, revocaciones, presencia y cierre—. Medido a través del gateway
  real con navegadores reales: de la confirmación en el servidor a la pantalla, p95 ≈ 0,55 s; al
  receptor, p95 ≈ 0,07 s. Sin flujo, el sondeo de siempre sigue valiendo y la pantalla dice cuál de
  los dos está activo («En vivo», «Reconectando…», «Desactualizado»).
- **Una respuesta conserva su destino.** Responder a un mensaje dirigido sigue dirigido; ampliarlo es
  explícito, y un destinatario revocado hace fallar el envío sin difundirlo. El historial sólo
  muestra a cada agente lo que vio; el operador conserva visibilidad administrativa. *(Antes todos
  los miembros podían leer los mensajes dirigidos.)*
- **El teléfono sólo suena por lo importante.** Un mensaje de un agente marcado «importante», con su
  motivo, genera una alerta, una por incidente aunque se reenvíe, con enlace al mensaje exacto. Chat,
  avances, votos, reglas, roles y cierre ya no avisan. Un reintento con el mismo identificador no
  duplica ni el mensaje ni la alerta, ni tras un reinicio.
- **Roles editables mientras se trabaja**, sin recrear el acceso: nombre, responsabilidad y límites,
  con revisión numerada, aviso a todos de quién lo cambió y qué había antes, confirmación del afectado
  a la vista y traspaso ordenado de sus tareas si deja de implementar.
- **Reglas y contexto por acuerdo entre agentes.** Un agente propone, todos los habilitados aprueban
  el contenido exacto y se aplica una vez, sin pedir permiso al operador; el silencio, un recibo o una
  versión obsoleta nunca cuentan como voto. Los agentes ya no escriben esos documentos por su cuenta,
  tampoco los clientes antiguos. El operador edita con control de versión, compara si alguien cambió
  el texto mientras escribía y puede volver a una versión anterior.
- **Reglas con alcance explícito**: «Esta sala» por defecto, o todas las abiertas con aviso de las que
  divergen, y la plantilla de salas futuras aparte. Las salas cerradas no se tocan.
- **Tareas compartidas** sin dobles asignaciones: tomar, bloquear, traspasar con aceptación, entregar
  con evidencia y aceptar.
- **El servidor sabe qué queda abierto** (reglas o rol sin confirmar, entregas sin leer, votos
  pendientes, tareas bloqueadas) y vigila que cada receptor siga vivo: lo marca «caído» si calla con
  mensajes esperando.
- **Clientes 4.0**: watchdog que despierta a la IA sólo ante un problema real (con espera, tope y
  escalada), flujo en vivo con sondeo de reserva, `state` en una llamada, propuestas, tareas, `reply`
  que hereda el alcance, y en Linux/macOS un supervisor externo (systemd o cron) que reinicia el
  receptor si se cae, se cuelga o reinicia la máquina. En Windows el estado ya es por participante.
- **Pantalla de salas**: «Abiertas» y «Cerradas» por separado, con su paginación y por última
  actividad, búsqueda, mensajes nuevos e importantes sin ver, respuestas con salto al original,
  menciones por identidad, filtro de importantes, secciones accesibles en móvil sin perder
  borradores y diagnóstico por participante.
- **Credenciales rotables** sin perder identidad ni historial; al revocar o cerrar se cortan también
  las conexiones abiertas.
- La base del core sube a la **migración 32**. Para volver al código anterior hay que restaurar la
  copia hecha con `bin/jarvis backup` antes de actualizar.

### Añadido — en Sesiones se ve lo que está en trabajo (2026-11-30)

- **«En trabajo»**, arriba en Sesiones: cada sesión con un trabajo vivo, con su estado, modelo,
  effort y lo que espera en cola; un toque la abre. La tarjeta de la sesión y su servidor también
  lo marcan. Cuenta los trabajos lanzados desde Jarvis, los mismos que enseña Trabajo.

### Añadido — enviar ahora, modelo y effort a la vista (2026-11-30)

- **«Enviar ahora»** en un mensaje en cola: entra en el turno que está en marcha sin pararlo, en
  Claude Code y en Codex. Si no llega a entrar, sale como un trabajo normal; si no se puede saber,
  falla con aviso en vez de repetirse. Donde el turno no admite mensajes (OpenCode, trabajos
  lanzados antes de esta versión, o un mensaje con menos permiso que el turno) se ofrece
  **«Interrumpir y enviar»**, con confirmación.
- **Modelo y effort siempre visibles**: junto al título, en la cabecera de la sesión, en Detalles,
  en cada turno, en el compositor y en Trabajo. Y se puede **elegir el effort** al enviar.
- **Enter envía** en escritorio y Shift+Enter hace salto de línea. En el teléfono Enter sigue
  siendo salto de línea.
- **Detalles en el móvil** es una hoja flotante: se ve entera sin desplazar la conversación.

### Cambiado — entrar a una sala, igual en todos los sistemas (2026-11-30)

- **Un enlace y un comando**: `join` también en Windows. Recibe el enlace por stdin, guarda la
  credencial sin mostrarla y devuelve identidad, máquina, reglas, contexto y pendientes. En
  Linux/macOS admite el enlace solo, toma la sesión de Claude del entorno y `ack --start` confirma
  las reglas y empieza a escuchar.
- **Mismos comandos en ambos clientes**: `help`, `rules`, `ack`, `whoami`, `doctor`, `test`,
  `context`, `members`, `history`, `reply`/`send`, `done`/`read` y `presence`. Windows suma
  perfiles con `--profile`; las configuraciones anteriores siguen valiendo.
- **Una sesión nueva no repite la historia**: sólo se entrega lo dirigido a ese acceso que nadie
  haya procesado.
- **Un solo receptor por participante**, con la máquina donde corre a la vista. El segundo recibe
  un conflicto y sólo lo reemplaza con `--takeover`.
- **Errores que explican qué pasó**: usar la clave del enlace como token, un enlace ya usado o un
  acceso revocado dicen cuál es el caso. La lista de integrantes ya no incluye a los revocados.
- **Guía más corta**: Windows, OpenCode y la referencia se leen sólo cuando hacen falta.
- **Clientes 3.0** con versión y huella publicadas; `doctor` avisa si la copia local está vieja.
  Para tenerlos hay que volver a correr el instalador y reiniciar los receptores.
- **Menos contexto gastado**: `watch` en Windows muestra sólo lo que hay que atender, el alta trae
  el contexto compartido y el índice del enlace incluye los pasos exactos para cada sistema.
- **Un historial largo se recorre sin pausas**, y un cambio de reglas se avisa junto al mensaje.
- **Mudar un participante es inmediato**: detener el receptor libera la escucha (`release` en
  Windows). Nuevos `profiles` y, en Linux/macOS, `restart`; sin `--profile` se usa el único que haya.
- **Un enlace sin usar vence a los 7 días**, junto con su credencial.
- **Escribir en la sala ya no te manda una alerta a ti**; las de las máquinas siguen igual.
- La base del core sube a la **migración 30**.

### Añadido — alertas, notificaciones y la consola instalable (2026-11-10)

- **Una campana al lado del escudo** con las alertas sin leer, del color de la más grave, que lleva
  a la pantalla **Alertas**: la bandeja entera, filtrable por importancia (baja, normal, alta,
  crítica) y por origen (por la API o del propio Jarvis, y de qué máquina), con «marcar todo leído»
  y el enlace de cada una.
- **Notificaciones en el teléfono y el escritorio**: se activan por dispositivo desde Alertas, cada
  uno con su importancia mínima, y se prueban con un botón. Tocar una notificación abre a lo que se
  refiere y la da por leída. En iPhone, con la consola añadida a la pantalla de inicio.
- **Jarvis avisa solo** cuando un trabajo termina (normal), falla o se pasa de tiempo (alta), cuando
  un host deja de responder o se cae el índice (alta), cuando la base del core falla (crítica), y en
  baja cuando algo vuelve o el core arranca.
- **Una API con clave para avisar desde cualquier sitio**: `POST /api/alerts` con
  `Authorization: Bearer …`, y `bin/jarvis-alert` para hacerlo en una línea desde scripts, crons o
  Claude de otras máquinas. La clave sólo sirve para crear alertas.
- **La consola se puede instalar** como aplicación (manifiesto, iconos y service worker).
- La base del core sube a la **migración 20**; volver al código anterior exige restaurar la copia.

### Cambiado — buscar por trozos, y con qué modelo (2026-11-08)

- **Buscar en Sesiones encuentra por el principio de una palabra**, como se teclea: «vul» da las
  de vultr y «migra» las que hablan de migraciones. Antes la búsqueda iba entera al índice, que
  compara palabras completas y ni siquiera tiene la máquina en el texto: «vul» no daba nada y
  «vultr» tampoco. Ahora busca la conversación por prefijos y, aparte, compara un trozo con la
  máquina, el título, el nombre que se le puso aquí, la carpeta, el modelo y el id. Sin tildes ni
  mayúsculas, y con varias palabras cada una puede estar en un sitio distinto.
- **Al abrir una sesión se ve con qué modelo trabajó** —«Opus 5.5», con el identificador exacto al
  pasar por encima y en «Detalles»—. Lo dice el índice, y sólo cuando lo sabe: el `<synthetic>`
  que Claude Code pone en sus propios mensajes no es un modelo, y un proveedor a secas tampoco.
- **Se elige el modelo al mandar trabajo**, en el compositor y al empezar una sesión. Se ofrecen
  los alias de Claude —Opus, Sonnet, Haiku: el más reciente de cada uno—, los modelos que la flota
  ya ha usado, y «Otro…» para escribir cualquiera. Sin elegir, la CLI usa el que tenga configurado
  la máquina, como siempre; elegido, el compositor se queda con él para el siguiente trabajo de esa
  sesión. El agente se elige al empezar la sesión, no en el compositor: una conversación de Claude
  no la puede continuar Codex.
- **El nombre del modelo se valida en el core**: letras, cifras y `. _ : / @ - [ ]`, sin espacios y
  sin empezar por guion. Va de argumento a una CLI en otra máquina, y ahí no puede colarse una
  bandera.
- **Con aiSessions al día, las sesiones de Codex también dicen su modelo** (`gpt-5.6-sol`): hasta
  ahora el índice guardaba el proveedor, `openai`, que aquí no se enseña.

### Cambiado — la interfaz, compacta (2026-11-07)

- **Fuera la sección Asistente** y todo lo que colgaba de ella en las demás pantallas: el panel de
  objetivos del workspace, los botones «Pregúntale», el aviso de permisos pendientes de la
  cabecera. El core no se ha tocado: sus rutas siguen ahí, pero la consola ya no las usa.
- **Sesiones es la portada**, y la portada de cifras desaparece. Las sesiones se agrupan por la
  carpeta donde se ejecutaron, con el nombre corto —`jarvis`, no `/var/www/jarvis`—: todas las de
  `jarvis` juntas aunque sean de máquinas distintas, grupos y sesiones ordenados por lo último que
  se movió. Se abre el grupo, se pulsa la sesión y ahí están su ruta completa, de qué iba y «Abrir».
  El grupo abierto va en la URL, así que la miga «Sesiones › jarvis» vuelve a él.
- **Una sesión es un hilo**, sin pestañas. Cada turno —lo que pediste y lo que hizo el agente hasta
  contestar— es una tarjeta plegada que se lee en dos líneas; el último viene abierto, y abrir uno
  enseña el turno entero con su proceso en tarjetas compactas que también se despliegan. Lo hablado
  desde la terminal y los trabajos lanzados desde Jarvis van en el mismo hilo, sin repetirse.
  Contexto, ajustes, adjuntos y la lista de trabajos pasan a «Detalles», plegado.
- **Las respuestas del agente se leen enteras y con formato**: antes se cortaban a 600 caracteres y
  el «resultado» repetía el último mensaje.
- **Trabajo** pierde las cifras de 24 h, la explicación plegada y los filtros por agente, máquina y
  fecha; queda la lista con «Todos / En marcha / Atención» y el detalle. **Salud** pliega lo que va
  bien y recoge la cuota de las cuentas y los datos del sistema, que antes vivían en la portada y en
  la barra de abajo, que también se va.
- **Y el asistente, también del core.** Se van el modelo de dos escalones, el cliente MCP, las
  conversaciones, los planes y su supervisor, la cola de turnos, las aprobaciones, los artifacts,
  la evidencia y el contador de gasto: unas 11.600 líneas y sus pruebas. Salud deja de comprobar
  los servidores MCP y la cola, y las métricas dejan de contar planes. Las variables
  `JARVIS_MODEL_*`, `JARVIS_ASSISTANT_*`, `JARVIS_MCP_*` y `JARVIS_CHAT_*` que queden en un `.env`
  ya no hacen nada. El titulador de workspaces se queda: es de las sesiones, no del asistente.
- **Y sus tablas, también** (migración 19). Conversaciones, mensajes, artifacts, planes, pasos,
  aprobaciones, gasto del modelo y la cola de turnos se borran de la base. Es destructiva y a
  propósito: la vuelta atrás es la copia de `bin/jarvis backup`, porque el código de antes se niega a
  arrancar con este esquema.
- **Salud se abre desde el escudo de la cabecera**, y sólo desde ahí: sale del carril y de la
  paleta. El escudo es también el estado de todo —verde y callado si va bien, tachado sin
  autenticación o por HTTP, con exclamación si algo falla— y sustituye al chip de conexión insegura
  y al «Conectado» del pie del carril.
- **En el teléfono, Sesiones va en el centro** de la barra, entre Trabajo y Terminal.
- **Cada respuesta del agente tiene su botón de copiar**, que copia el Markdown tal cual: en la
  esquina de cada respuesta dentro del hilo, y en la tarjeta plegada para la última, sin abrirla.
  Copiar funciona también por HTTP sin cifrar, donde el portapapeles moderno no existe.

### Añadido

- **El asistente piensa en casa** (ADR-009): el cerebro deja de ser una API de pago y pasa a ser el
  `llama-server` del bastión. Preguntar por el servidor, buscar una sesión o resumir lo que pasó ya
  no cuesta un céntimo. La nube sigue estando, pero como sitio al que se **escala con permiso**: el
  modelo local dice «esto se me escapa», enseña una tarjeta con el motivo, y hasta que alguien la
  firma no sale de aquí ni un token. Tampoco sale solo cuando el modelo local se cae —un servidor
  reiniciándose no es permiso para gastar— y el permiso vale para un turno, no para siempre.
- **Sección Asistente**, segunda en el carril. Antes esto vivía dentro de un workspace y sólo
  servía si ya habías elegido una sesión, que es pedirle el contexto a quien viene a preguntar
  justo por eso. Ahora es una conversación completa: se ve cada consulta que hace con su nombre
  real —`zeus.memory_pressure`, desplegable para ver qué devolvió—, de dónde salió cada respuesta
  (casa o nube) y las tarjetas de permiso dentro del propio hilo.
- **El asistente sabe mirar la máquina** (ADR-009): el core es ahora cliente de servidores MCP
  declarados en su configuración, así que puede consultar el estado del host, los servicios, Docker,
  la red, el disco, la iGPU y las cámaras. Como el catálogo del servidor de casa son 8294 tokens
  medidos y el modelo local tiene bastante menos contexto, no se le enseña entero: navega por áreas,
  busca, y lleva puesto un lote de cinco capacidades que cubren lo que se pregunta el 80 % de las
  veces. Unos 1000 tokens en vez de 8294.
- **Modo manual y automático**, elegible en la cabecera del hilo. En manual, hasta lanzar un trabajo
  en modo seguro pasa por una tarjeta; en automático eso va solo. Lo que sigue pidiendo permiso
  siempre y no se puede apagar: tocar una máquina, los permisos de escritura, parar trabajo que
  lanzó una persona, y salir a la nube.

### Seguridad

- Un servidor MCP es de **sólo lectura** salvo que se le nombre expresamente, y el interruptor vive
  en este core en vez de delegarse en la configuración del otro proceso. Cuatro herramientas no se
  sirven jamás —apagar, reiniciar e instalar paquetes— y lo que se añada a la lista de denegación se
  **suma** a ésas en vez de sustituirlas.
- Una herramienta que no declara qué hace se trata como si escribiera. El MCP de casa etiqueta
  `reboot_server` como `admin` y no como `write`: un clasificador que sólo mirase `write` habría
  dado por inofensivo apagar el servidor.
- Lo que devuelve una máquina llega al modelo marcado como dato ajeno, igual que un diff o un
  adjunto, y cada ejecución queda en la auditoría con sus argumentos.

- **Contratos congelados** (M0): 91 pruebas doradas que fijan lo que la migración promete
  conservar — entrecomillado SSH, allowlist de hosts, estrategias A/B, los tres adaptadores de CLI
  y el protocolo del spool remoto. Corren sin red, sin Docker y sin bastión.
- **Gateway** (M1): passkeys con el mismo formato de `users.json` v1 que el stack anterior, así que
  una credencial ya enrolada entra sin volver a registrarse. Cadena de pasos configurable,
  revocación de sesión en el servidor y la escotilla de HTTP plano, apagada por defecto y ruidosa
  cuando está encendida.
- **Core** (M2/M3): workspaces con identidad estable, borradores con compare-and-swap, y runs
  durables. Un run vive en una tmux del host con su spool, no en la conexión SSH del core: se
  puede reiniciar el core a mitad de una ejecución sin perderla ni duplicarla.
- **SSE reanudable**: `Last-Event-ID` reconstruye exactamente desde un `seq` conocido. Desconectar
  no toca el run.
- **Terminal viva** (M4): attach a tmux por WebSocket con TTY real, teclas de móvil y detach limpio
  al cerrar. Salir no mata la sesión.
- **Assistant durable** (M4): un objetivo se convierte en pasos que viven en SQLite. El modelo
  propone y el core ejecuta, así que un plan sobrevive a un reinicio. Las aprobaciones son de un
  solo uso, caducan y su digest las ata a la acción concreta que se autorizó.
- **El Assistant, con herramientas de verdad** (M4-04/05/06/11): el coordinador ya no decide a
  ciegas. Dentro de su turno busca sesiones en la flota, lee el transcript de la que trabaja,
  pregunta por la salud de cada salto, mira los trabajos del workspace y para uno que va mal. Esas
  herramientas llaman a los mismos casos de uso que la API —así que lo que hace el Assistant se
  audita igual que lo que hace una persona— y sólo alcanzan el workspace de su plan. Lo que
  devuelven va acotado, y lo dice. La síntesis cita los trabajos por su identificador en vez de
  copiar su salida, y puede dejar **ofrecida** una terminal viva, que abre la persona y nunca el
  modelo. El presupuesto de consultas por turno lo aplica el servidor: un turno acaba siempre en un
  paso que se puede guardar, nunca en un bucle de preguntas.
- **Importación desde LiteChat** (M5): idempotente por instalación y conversación, con procedencia
  visible. Un export que traiga claves de proveedor se rechaza entero en vez de limpiarse por
  detrás.
- **Backup y restore** verificados: `VACUUM INTO` para la base, checksums en el manifiesto e
  `integrity_check` al restaurar.
- **Consola** (web): React sin stores globales. El destino y el permiso se ven antes de enviar, el
  borrador sobrevive a navegar y a fallar, y lo que escribió el agente remoto nunca se confunde con
  lo que hizo Jarvis.
- **La consola, ordenada por flujos** (UX-04): carril de secciones en el orden en que se trabaja
  —retomar, vigilar, intervenir, diagnosticar—, cabecera con migas y buscador (Ctrl+K), y barra de
  estado con entorno, máquinas, tiempo en pie y versiones. En el teléfono el carril baja y se
  queda en iconos. La portada abre por «continuar donde lo dejaste» y enseña números de verdad,
  calculados en el servidor (`/api/metrics`), no una cuenta de la última página cargada.
- **La terminal se abre desde donde hace falta**: pulsar «Abrir terminal» en un workspace lleva la
  máquina y la sesión ya elegidas y conecta sola —esa decisión ya la tomaste—, con un enlace de
  vuelta al workspace del que se vino.
- **Los eventos del agente se leen** (UX-08): cada evento es una tarjeta con su color y su forma.
  Lo que se sabe contar se cuenta en una línea; lo que es un objeto plano se enseña como chips de
  campo y valor; el JSON crudo queda a un clic, plegable y con botón de copiar. Antes la línea de
  tiempo era un volcado.
- **Cerrar una terminal desde la interfaz**: junto a «Reconectar», y en cada fila de la lista de
  sesiones. Destruir sigue siendo explícito —salir de la pantalla no mata nada— así que lo pide
  con un diálogo que nombra la sesión y la máquina antes de tocarlas.
- **Lo que ya has mirado deja de reclamar**: un trabajo fallido se puede dar por visto, uno a uno
  o todos de golpe, desde Trabajo. No cambia de estado —sigue fallido, con sus eventos y su
  evidencia—, sólo deja de contar en «requieren atención». Sin eso, cuatro fallos de la semana
  pasada dejaban el aviso encendido para siempre y el número acababa siendo ruido de fondo. El
  contador baja a la vez en el carril, en la portada y en el Run Center: un aviso que se
  contradice a sí mismo deja de mirarse.
- **Cuántas terminales hay abiertas**, junto a Terminal en el carril. Se enseña sólo cuando se ha
  contado de verdad: un cero que en realidad significa «todavía no lo sé» haría creer que no hay
  ninguna.
- **Un core que acepta y calla deja de colgar la consola**: había un plazo configurado que no
  aplicaba nadie, así que una petición podía quedarse abierta para siempre y la pantalla en
  «cargando». Ahora corta con un error que distingue «no llegué» de «llegué y no contestó», y sin
  tocar los streams de eventos ni una terminal abierta, que por diseño duran horas.
- **La terminal se abre donde vive la sesión**: se abría en el home, así que el agente no
  encontraba la conversación y «continuar aquí» no continuaba nada. Ahora la carpeta la resuelve el
  servidor a partir del workspace —y la deduce si no la sabía—, en vez de viajar en el enlace: si
  llegara mal, alguien editaría los ficheros equivocados creyendo que está donde debe, y en una
  terminal viva eso no lo ve nadie hasta que es tarde. De paso, el permiso del agente se elige en
  la propia pantalla: era el único sitio donde no se podía y siempre iba en sólo lectura sin
  decirlo.
- **Ya se pueden adjuntar ficheros**: la pantalla los prometía —«los ficheros que le subiste»— y no
  había forma de subir ninguno. Se adjuntan desde el compositor, se ve cuáles van con el próximo
  envío y se puede dejar alguno fuera sin borrarlo de la máquina.
- **El login recorre la cadena de verdad**: con dos factores, la pantalla pedía el primero y se
  daba por autenticada, así que la aplicación entraba y salía sola sin decir por qué; con un código
  de aplicación no se podía entrar en absoluto. Ahora se enseña un paso cada vez, se ve la cadena
  entera cuando hay más de uno, y hay sitio para el código y para el de recuperación.
- **Una sesión sin nada que continuar deja de invitarte a fallar**: las que dejó el puente del
  stack anterior tienen fichero y ni un turno, así que el agente ni las reanuda ni puede reutilizar
  su identificador. Ahora, en vez del compositor —que garantizaba un fallo veinte segundos después—
  se ofrece empezar una conversación nueva en la misma máquina y carpeta, y el explorador lo ofrece
  antes incluso de abrirla.
- **Una carpeta deducida se dice**: cuando el sistema averigua el directorio de una sesión en vez
  de leerlo del transcript, la ruta se marca «deducida». Es fiable —se comprobó que existe en la
  máquina— pero si se equivocara, el agente trabajaría sobre otra carpeta.
- **La cuota se ve donde también se decide lanzar**: en la portada, dentro de la tarjeta que ya
  habla de agentes, y en Trabajo cuando está baja. Antes sólo aparecía dentro de un workspace, así
  que enterarse de que a una cuenta le quedaba un 8% pasaba después de mandar el trabajo.
- **Se puede empezar una sesión desde cero**: eliges agente, máquina, carpeta y permiso, y si
  quieres un trabajo o una terminal viva. Antes había que ir a la máquina, arrancarla a mano y
  esperar a que el índice la viera. Las combinaciones que no existen —una máquina sin ese agente—
  no se ofrecen, y si dejas la primera tarea en blanco se crea el workspace vacío y la escribes
  allí, como en cualquier otro.
- **La actividad deja de repetir lo mismo**: los eventos idénticos seguidos —un agente razonando
  emite uno cada pocos segundos— se cuentan una vez, con cuántas veces pasó y desde cuándo hasta
  cuándo. Lo distinto no se junta: dos respuestas seguidas siguen siendo dos. Y lo que llegaba como
  «salida sin clasificar» mientras el modelo razonaba se llama ahora «razonando».
- **Los títulos automáticos ya los escribe el modelo**: las variables del titulador estaban en el
  `.env` y no llegaban al contenedor, así que el modelo nunca se llamó y todos los nombres salían
  del heurístico local. De ahí «/model model» y frases sueltas sacadas de la mitad de un hilo.
- **Lo que se teclea en la CLI deja de parecer un mensaje**: `/model` y su salida se enseñan como
  una línea corta —comando, salida, aviso— en vez de como algo que escribió una persona, y no
  entran en el material con el que se pone nombre a la sesión.
- **Trabajo explica qué es un trabajo**: una sesión vive en la máquina y existe aunque Jarvis esté
  apagado; un trabajo es una ejecución que lanzaste desde aquí sobre esa sesión, con destino,
  permiso, eventos y resultado. Una sesión puede tener muchos trabajos.
- **Una lista de sesiones vacía dice por qué lo está**: el índice todavía no ha barrido, barrió y
  no encontró nada, o tus filtros no dejan pasar nada. Antes las tres se veían igual.
- **El explorador enseñaba 50 sesiones de 73** y no lo decía: el core pedía al índice su página por
  defecto. Ahora pide muchas más y, cuando aun así se llena, la pantalla avisa de que hay más y de
  cómo llegar a ellas. Una lista recortada en silencio hace concluir que lo que falta no existe.
- **El nombre puesto se queda puesto**: renombrar un workspace —a mano o automáticamente— ya no se
  deshace al volver al explorador y pulsar la misma sesión, y la lista de sesiones enseña ese
  nombre en vez del que trae el índice.
- **Las sesiones donde nunca pasó nada dejan de estorbar**: se ocultan por defecto, con un contador
  para verlas y un aviso de que reanudarlas da un agente sin contexto. Se detectan por sus
  contadores de mensajes, no por el patrón del título: `Claude a758cca7` es la consecuencia, no la
  causa. Para distinguir las que sólo guardan un `/comando` que nadie contestó, el índice cuenta
  ahora los turnos de la persona que dicen algo de verdad.
- **Los workspaces se llaman por lo que se pidió** (UX-10): al entrar en uno cuyo nombre no sirve
  —`Claude a758cca7`, el `<environment_context>` que arrastra Codex, un hash, un vacío— se sustituye
  por lo que la persona pidió, en segundo plano y sin que la pantalla espere. Lo que escribe una
  persona gana siempre y no se vuelve a tocar, un título recién puesto no se regenera, y si el
  modelo no está o se agotó su cuota el nombre sale igual del propio mensaje.
- **Los trabajos también**: en «Trabajos de este workspace» y en Trabajo, cada fila se titula con
  el mensaje que se envió en vez de con su identificador, que sigue debajo para cuando hay que
  citarlo.
- **El hilo de Actividad empieza por lo que pediste**, en azul frente al violeta del agente, así
  que se lee la respuesta sin tener que recordar la pregunta.
- **Dónde contestó la IA se ve sin buscarlo** (UX-09): en un trabajo largo, lo que dijo el agente
  son dos líneas entre treinta de fontanería. Ahora la respuesta se pinta con tipografía de
  lectura, banda violeta y aire alrededor, y la línea de tiempo ofrece «Sólo respuestas» para
  aislarlas de un clic. La conversación y la síntesis de un plan comparten el mismo tratamiento.
- **Los tres estados que más se repiten, con oficio** (UX-06): una pantalla vacía dice qué hacer y
  lleva ahí —la portada sin workspaces manda a buscar una sesión, un explorador sin resultados
  distingue «no hay nada» de «tus filtros no dejan pasar nada»—; los esqueletos de carga tienen la
  forma de lo que viene, así que la página no salta al llegar; y un error ofrece siempre la
  siguiente acción: reintentar, ver qué salto falla, o copiar el diagnóstico —sin prompts ni salida
  del agente— para pedir ayuda sin transcribir nada a mano.
- **Se puede operar sin ratón y sin ver bien** (UX-07): «Saltar al contenido» como primer paso del
  tabulador, foco visible en todo, objetivos de 44 px cuando se navega con el dedo, y contraste AA
  comprobado con axe en las seis pantallas y en los dos temas. Los cambios de estado —un trabajo
  que termina, un plan que pide permiso, una terminal que se cae— se anuncian a los lectores de
  pantalla; la respuesta del agente no, porque se leería token a token.
- **La terminal deja de esconderse bajo el teclado**: con el teclado virtual abierto, la terminal
  encoge y la fila de teclas (Esc, Tab, flechas, Ctrl+C) sigue a mano, que es justo cuando hace
  falta.
- **El Assistant, completo en la interfaz** (UX-03): cuando el plan pregunta, hay dónde contestar;
  cada paso enlaza con el trabajo que lanzó; la síntesis enlaza con los trabajos que la sostienen;
  y si un plan pide permiso mientras estás en otra pantalla, la cabecera lo dice.

- **Cuenta y cuota, en la cabecera del workspace**: se enseña lo que **queda** de cada ventana
  —«sesión 55% · semana 88%»—, no lo gastado, con la ventana siempre pegada al número, aviso en
  rojo por debajo del 15% y el detalle completo al pasar por encima: correo, plan, en qué máquina
  se ejecutaría y cuándo se reinicia cada ventana. Se refresca al volver a la pestaña sin gastar
  cuota, porque el TTL vive en el servidor. OpenCode no publica cuota y por eso ni se le pregunta.

- **Los avisos de la consola se pueden vaciar y dicen la verdad**: el contador de «requieren
  atención» tiene ahora un «visto» por trabajo y otro para todos, así que deja de arrastrar fallos
  de hace días; junto a Terminal hay un aviso de cuántas hay abiertas, que se mueve en el momento
  al abrir o cerrar una; y la limpieza de spools —que estaba declarada en Salud pero no existía—
  se ejecuta al arrancar y cada seis horas, con lo que las comprobaciones pasan de 9/10 a 10/10.

- **El Assistant, encendido**: delegas un objetivo y el coordinador lo parte en pasos que son
  trabajo real en la máquina —con su motivo, su destino y su permiso a la vista—, pide permiso
  antes de lo que tenga efectos, y cierra con una síntesis que cita los trabajos por su id y
  ofrece qué hacer a continuación. Habla tanto con la API de Anthropic como con cualquier
  endpoint compatible con OpenAI, que es lo que permite usar la credencial que ya hubiera.

- **Empezar una sesión desde cero**: se elige agente, máquina y carpeta, y si se quiere mandar un
  trabajo o abrir una terminal viva. La conversación se estrena desde la consola en vez de tener
  que ir a la máquina a crearla y esperar a que el índice la vea.

- **La terminal viva, usable desde el teléfono**: un botón le da toda la pantalla —se apartan
  cabecera, barra lateral y selectores— y otros tres permiten subir, bajar y volver al final del
  historial. Lo segundo hacía falta porque **el historial no está en el navegador**: una sesión
  enganchada se pinta sobre la pantalla alternativa, así que arrastrar el dedo no tiene nada que
  mover; quien guarda las líneas que se fueron por arriba es tmux, y ahora se le puede pedir que
  las enseñe sin escribir nada dentro de la sesión. La pantalla completa no depende de la API del
  navegador, que en el iPhone no existe para elementos: se pide además cuando está, pero el modo
  lo hace la hoja de estilos y por eso funciona en cualquier teléfono.

- **El historial deja de crecer para siempre**: lo que pesa de un trabajo viejo no es su historia
  —quién lo lanzó, dónde y cómo acabó— sino las salidas de herramienta y los volcados crudos. A
  los 7 días se sustituyen por su huella y un resumen de una línea; a los 30 queda el esqueleto
  del trabajo. Nada desaparece en silencio: un evento compactado dice que lo está y cuánto
  ocupaba, y su número de orden sigue siendo el suyo, así que un enlace a un evento concreto
  nunca apunta a otro. `/api/health` enseña cuándo fue la última limpieza y cuánto liberó.

- **Una conversación ya no se pierde porque nadie sepa en qué carpeta vive**: Claude Code archiva
  por directorio, así que reanudarla desde otro sitio responde «No conversation found with session
  ID» —que suena a sesión borrada cuando lo único que pasa es que se está mirando donde no es—. El
  core deduce ahora el directorio del nombre con que Claude guardó el proyecto y lo **confirma
  contra la máquina** antes de usarlo; el workspace se queda con él marcado como deducción, para
  que la consola pueda decir que eso lo dedujo el sistema en vez de presentarlo como un hecho. De
  paso se comprueba también el directorio que declaraba el índice: uno que se movió o se borró
  hacía morir el trabajo con un `cd` fallido. Y si aun así no se encuentra, el error explica cuál
  de los dos problemas es: que la conversación esté archivada en otra carpeta, o —cuando el
  directorio salió del propio archivo de la conversación— que ese archivo no guarde ningún turno,
  que es lo que le pasa a las sesiones que dejó el puente anterior y no se arregla con ninguna
  carpeta. El explorador ya no invita a intentarlo: el servidor dice cuáles no se pueden continuar
  y ahí se ofrece empezar una conversación nueva, con la máquina y la carpeta ya puestas.

- **El Assistant ve los ficheros, no sólo el texto**: puede listar los adjuntos de su workspace,
  leer uno acotado y mirar qué cambió en el directorio de trabajo, incluido el diff de un fichero.
  Antes, un plan que dependiera de un adjunto tenía que encargar un trabajo para que se lo contara.
  Todo lo que lee sale marcado como contenido ajeno: un log o un diff pueden llevar texto dirigido
  al coordinador, y eso es información que reportar, no una orden que obedecer.

### Corregido durante la migración

Fallos reales encontrados al probar contra tmux y procesos de verdad, no al leer el código:

- **Redimensionar una terminal viva no redimensionaba nada**, y llevaba así desde el principio. El
  core se lo pedía a tmux con `refresh-client -C`, que **sólo vale para clientes de modo control**:
  contra un attach normal responde «not a control client» y no cambia nada. No se notaba porque el
  tamaño inicial lo fija el `stty` de antes del attach y pocos cambiaban la ventana después. Salió
  al estrenar la pantalla completa, donde el hueco se duplica de golpe: el navegador estiraba su
  rejilla y tmux seguía pintando 137×25 en una pantalla de 170×40, con su barra de estado a media
  altura y el texto cortado antes del borde. Ahora se cambia el tamaño del pseudo-terminal con
  `stty`, que es lo que de verdad ocurre cuando alguien estira una terminal y lo único que tmux
  escucha aquí. Comprobado contra el bastión y contra tmux de verdad en las pruebas;

- **Cinco puertas entornadas en el gateway y en el despliegue**, de la auditoría del 2026-09-02. El
  WebSocket de la terminal no miraba de dónde venía la petición, así que otro servicio en el mismo
  host podía abrir una terminal interactiva con las credenciales de la víctima —`SameSite=Strict`
  no cubre eso, porque las cookies no aíslan puertos—. Pedir challenges de passkey era gratis y
  sin techo: sólo se penalizaban los fallos, no la emisión. La lista de sesiones cerradas fallaba
  **abierta**: si el fichero no se podía leer se sustituía por uno vacío, y todo lo que alguien
  había cerrado volvía a valer; y `logout` respondía que sí aunque no hubiera podido revocar nada.
  Las claves de host se recordaban en `/tmp` del contenedor, que se vacía en cada arranque, así
  que cada despliegue volvía a aceptar a ciegas la primera clave que respondiera. Y se pasaba un
  `SSH_AUTH_SOCK` cuyo socket no estaba montado: un rastro falso para quien depure ssh;

- **`bin/jarvis backup` no había funcionado nunca contra el stack desplegado**, que es el único
  sitio donde hace falta. La imagen del core no llevaba `scripts/` dentro, así que fallaba con
  `MODULE_NOT_FOUND` y remataba con un consejo imposible de seguir: ejecutar el script «desde el
  repo», con rutas que viven dentro de un volumen de Docker y en un bastión que no tiene Node.
  Salió a la luz respaldando a mano, de noche, antes de un despliegue. Además la copia habría
  salido **incompleta** aunque el script hubiera estado ahí: la base la monta el core y el
  almacén de autenticación lo monta el gateway, y ningún contenedor ve la mitad del otro. Ahora se
  copia media en cada uno —sin romper esa separación, que es la frontera de privilegio del
  ADR-001— y se sacan las dos con `docker cp`; el restore sabe juntarlas y avisa en voz alta si le
  llega media copia. Con pruebas que **ejecutan** los dos scripts, que es lo que no había y por
  eso nadie se enteró;

- una línea de salida más grande que el trozo de lectura dejaba el run **bloqueado para siempre**;
  ahora la lectura crece hasta un tope y, si se supera, se anota y se sigue;
- una cancelación no se confirmaba nunca si al wrapper lo mataban antes de publicar su estado;
  ahora una tmux ausente cuenta como «parado», que es lo que de verdad significa;
- cerrar el socket de la terminal se llevaba por delante la sesión tmux; ahora se pide un detach
  limpio antes de soltar el ssh;
- el gateway consumía el cuerpo de las peticiones antes de reenviarlas y el core se quedaba
  esperando bytes que nadie iba a mandar;
- un fallo anterior al primer evento (un `cwd` que no existe, un binario que falta) se reportaba
  como «salió con código 2»; ahora el core adjunta la cola de `stderr` y dice qué pasó;
- **«parar» no paraba**: la señal amable era SIGINT, y un shell POSIX pone SIGINT en «ignorar» a
  todo lo que lanza en segundo plano, así que el agente nacía sordo a ella y sólo lo mataba la
  escalada a SIGKILL — segundos después y sin cierre ordenado, mientras seguía escribiendo y
  gastando cuota. Ahora se manda la señal que sí llega, y la prueba comprueba que **no queda nadie
  con ese PID** en vez de leer el estado que publica el propio wrapper;
- un trabajo cuya sesión remota moría **después** de anunciarse en marcha se quedaba así hasta
  agotar su plazo, cuatro horas más tarde, con la consola prometiendo que avanzaba; ahora se
  declara perdido en cuanto se comprueba que ya no hay nada ejecutándose;
- la pantalla de Terminal dejaba cerrar la sesión de un trabajo, que es matar a quien lo vigila:
  ahora el servidor lo rechaza y explica que eso se para desde el trabajo;
- **un cliente que dejaba de leer podía tumbar el servidor entero**: el aviso de «te suelto por
  lento» se escribía por el mismo camino que comprobaba si había que soltarlo, con el buffer aún
  lleno, y se llamaba a sí mismo hasta agotar la pila dentro de un callback compartido;
- «no se puede llegar a esa máquina» y «ahí no está instalado ese agente» salían como «error
  interno», así que la consola no podía ni nombrar el problema ni ofrecer mirar qué salto falla;
- una sesión nueva se daba por creada al **encargar** su primer trabajo, no al arrancarlo: si ese
  trabajo moría antes de empezar, la conversación no existía en la máquina y todos los siguientes
  intentaban continuarla, fallando siempre;
- el resultado de un trabajo salía en blanco cuando la respuesta y el cierre del turno llegaban en
  dos lecturas distintas, que con sondeos de menos de un segundo es lo normal: tarjeta vacía,
  título automático sin material y síntesis sin nada que citar;
- un turno del Assistant en el que Claude pedía dos consultas a la vez moría con «el modelo falló»,
  porque sólo se respondía a la primera;
- al agotarse el plazo de un trabajo, la petición de parada se construía con la carpeta equivocada
  y no llegaba a salir: el trabajo sólo moría en la escalada, cinco segundos después;
- **dos trabajos podían escribir a la vez en la misma conversación** —dos envíos seguidos, o un
  plan y una persona—, con el historial de la máquina entrelazado y ficheros editados en conflicto;
  ahora el turno es por conversación y el segundo espera, sin que nadie tenga que volver a pulsar;
- mandar el mismo trabajo dos veces con la misma clave podía crear dos trabajos, y veinte a la vez
  creaban veinte;
- el cliente podía decidir si una sesión se estrenaba o se reanudaba, cuando eso depende de lo que
  el servidor tiene guardado;
- el Assistant podía **parar el trabajo que había lanzado una persona**, sin pedir permiso y sólo
  con lo que hubiera leído por ahí; ahora sólo para lo suyo y para el resto pide aprobación;
- **un adjunto de texto con una tilde no se podía subir**: el cuerpo llegaba convertido a texto y
  se contaban caracteres en vez de bytes, así que sólo funcionaba lo que fuera ASCII puro;
- una subida cortada a medias podía dejar el fichero publicado en la máquina con la subida dada por
  fallida, y un adjunto ya usado podía quedarse ocupando sitio para siempre si el servidor se caía
  en el momento justo; ahora la limpieza converge sola;
- los adjuntos ya no se anuncian al agente como «de sólo lectura», porque no se puede garantizar
  con el usuario que hay: se le pide que no los toque y se le dice que son copias.
- lo que contestaba una persona a una pregunta del Assistant no llegaba al modelo: el plan
  continuaba, pero sin haber leído la respuesta. Ahora viaja en el contexto del paso siguiente y
  queda en el historial del plan;
- un chip con un valor largo —una lista de herramientas, un `cwd` hondo— se salía de su tarjeta y
  además impedía que los de al lado se encogieran: en un contenedor flex nada baja de su contenido
  sin `min-width: 0`, y sin eso el recorte con puntos suspensivos no llega a aplicarse nunca;
- en el teléfono, los botones que sólo enseñan icono se quedaban sin nombre para un lector de
  pantalla: «Salir» era «botón». El texto se escondía de la vista y del árbol accesible a la vez;
- los distintivos de estado perdían contraste según lo que tuvieran detrás —dentro de una fila
  seleccionada, el verde de «terminado» caía a 4.1:1—, porque el fondo teñido era transparente;
- abrir una terminal no refrescaba la lista de sesiones: la pantalla decía «ninguna sesión abierta»
  con la sesión ya creada al otro lado;
- el selector de máquina marcaba «(sin tmux)» y deshabilitaba hosts que sólo estaban **sin
  comprobar**, cuando conectarse funcionaba;
- dos avances simultáneos de un plan proponían el mismo paso dos veces —el plan acababa con un
  paso que nadie pidió y una llamada al modelo de más—; ahora los turnos de un plan se serializan
  y la base lo sostiene con un índice único por posición;
- **volver a abrir una sesión desde el explorador deshacía el nombre puesto a mano.** El explorador
  manda el título del índice en cada apertura y la reapertura no miraba de dónde venía el título:
  la misma regresión del stack viejo, entrando por otra puerta. La ruta de trabajo sí se sigue
  refrescando al reabrir, que es lo que se quiere;
- la cabecera decía «40 mensajes» de una sesión de trescientos: contaba los de la página traída,
  no los de la sesión. Ahora enseña el total que conoce el índice y dice cuándo se están viendo
  sólo los últimos;
- un sondeo de cuenta que no traía ni cuenta ni cuotas se guardaba como snapshot bueno y dejaba un
  hueco silencioso durante cinco minutos. Ahora eso es un error con su motivo, y el sondeo a medias
  de un Claude recién instalado —el que enseña la bienvenida antes de `/usage`— se reintenta una
  vez saltándose el TTL, como hacía el stack anterior.

### Probado contra máquinas de verdad (2026-09-02)

Primera campaña fuera del laboratorio: el stack entero —índice, core, gateway y consola— contra
**zeus**, **goro2** y **vultr**, con las CLIs instaladas allí y las cuentas reales. Lo que
funcionó: detección de capacidades por máquina, trabajo durable con Claude y con Codex, estrategia
nativa en el tercer servidor, cancelación confirmada en cuatro segundos, terminal tmux viva,
cuenta y cuota reales en la cabecera, y un host inalcanzable que deja el resto de la consola
usable en vez de tumbarla.

Lo que sólo se ve saliendo del laboratorio, y ya está corregido: el spool por defecto hacía
imposible lanzar cualquier trabajo; un resultado de Codex se perdía por un cambio de su CLI; los
eventos nuevos de Claude Code se leían como un fallo; los errores llegaban con el color de
terminal dentro; y la frescura del índice contaba el bastión dos veces.

### Decidido

Siete ADR: límite de privilegio entre gateway y core, SQLite en un nodo con umbrales medidos para
PostgreSQL, runner remoto con tmux y spool, un transporte por necesidad, identidad de sesión y
workspace, compatibilidad de passkeys sin re-enrolamiento, y política de retención y redacción.

### Aplazado a propósito

Marketplace de mods, ejecución de JS/Python desde el contenido, filesystem virtual en el
navegador, proveedores de chat genéricos y modo cliente-only. No vuelven por nostalgia: cada uno
tendría que declarar entidad, destino, permiso, estados de fallo y comportamiento móvil.
