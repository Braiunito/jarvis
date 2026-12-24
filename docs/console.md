# La consola

Qué promete la interfaz y con qué reglas está hecha. No es una guía de uso —eso se ve usándola—
sino el sitio donde viven las decisiones que se tomaron una vez y no conviene volver a discutir
desde cero, con el porqué de cada una.

## Qué se quiere que parezca

Una **sala de control**: se mira de un vistazo, se toca poco y lo que se mueve es lo que importa. El
color fuerte está reservado —actividad, estados y tus mensajes, en morado—; todo lo demás es verde
espuma y tinta. Los valores viven en `styles/tokens.css`, claro y oscuro en la misma línea.

**La cinta** es la pieza que se repite: cada trabajo es una tira donde un tramo es una cosa que hizo
el agente —leer, editar, ejecutar, buscar en la web, encargar a otro agente—, con su color y su ancho
según lo que tardó, y un rombo donde algo falló. La misma cinta sale en la lista, en la conversación,
sobre la caja de escribir y en Trabajo: se aprende una vez. Se calcula en `ui/activity.ts` a partir de
los eventos, y la palabra que la acompaña dice lo mismo que el color.

## Cinco destinos, Sesiones es la portada, y Salud es el escudo

| | |
|---|---|
| **Sesiones** | retomar: las conversaciones de las máquinas, lo que está en marcha arriba |
| **Trabajo** | vigilar lo que se mandó y cómo acabó |
| **Sala** | varias máquinas trabajando juntas |
| **Terminal** | intervenir a mano |
| **Alertas** | lo que pasó mientras no se miraba |
| **WhatsApp** | leer las conversaciones propias y sacar algo de ellas; sólo si está puesto, y [nunca envía](whatsapp.md) |
| **Salud** (el escudo) | diagnosticar cuando algo va raro; también la cuota y los datos del sistema |

WhatsApp es el sexto y por eso **no está en la barra del teléfono**: con seis no caben los nombres. Allí se entra por
la cuenta o por «Ir a»; en ancho, por el carril.

Hubo una portada de cifras y una sección de Asistente. Se quitaron el 2026-11-07: la portada
repetía lo que ya dicen estas pantallas, y el asistente se usaba poco para lo que pesaba.

**A Salud se entra por el escudo**, y es la única entrada (sólo un error de conexión y la paleta
enlazan a ella). El escudo dice el estado de todo sin abrir nada: callado con todo en orden, tachado
si se entra por HTTP o sin autenticación, con exclamación si algo falla.

**En el escritorio**, carril de 68 px, lista de sesiones siempre a la vista desde 1080 px, y el
contenido. Al abrir una sesión la lista no se va: saltar de una a otra es un toque.

**En el teléfono**, barra abajo con Sesiones en el centro, que es donde cae el pulgar. Dentro de una
conversación, una sala o una terminal **la barra desaparece**: ahí se escribe, y cada fila cuenta. Se
vuelve con la flecha o con el gesto del teléfono, y se vuelve a donde se estaba.

## Menos a la vista, un toque más

Se enseña lo mínimo para reconocer algo y el resto está a un toque.

- **Una sesión se abre con un toque**, no con carpeta, sesión y «Abrir». Cada fila dice el título, la
  carpeta y la máquina, y lo último que se habló; lo demás está en sus tres puntos.
- **Una conversación se lee entera.** Tus mensajes, completos y en morado; lo que hizo el agente, en
  su orden: lo que fue diciendo, y entre frase y frase los pasos, agrupados si son muchos. Los turnos
  viejos se quedan en la cinta y la respuesta; el último viene abierto.
- **«Trabajando» va siempre al final**, pegado a la caja de escribir, con lo que hace ahora mismo,
  cuánto lleva, cuántos esperan detrás y «Parar».
- **Transcript y trabajos van en el mismo hilo**, sin repetirse: un trabajo lanzado desde Jarvis
  también acaba en el transcript de la máquina, y cuando un turno es el de un trabajo gana el
  trabajo, que dice lo mismo y además trae el proceso (`ui/turns.ts`).
- **Todo lo que se elige o se consulta sale en una hoja** (`ui/sheet.tsx`): desde abajo en el
  teléfono, junto a lo que la abrió en el escritorio. Es un `<dialog>` de verdad: Escape, el gesto de
  volver y tocar fuera la cierran, y el foco vuelve a su sitio. No hay otra clase de ventana.
- **Buscar es por trozos**: «vul» encuentra vultr. Va por dos caminos que se suman —la
  conversación en el índice, con cada palabra como prefijo, y la ficha de cada sesión (máquina,
  títulos, carpeta, modelo, id) como subcadena— porque el índice compara palabras enteras y la
  máquina ni siquiera está en su texto (`apps/core/src/sessions/search.ts`).
- **El modelo se ve y se elige, pero no compite con el permiso.** Van los dos junto a la caja de
  escribir. El permiso decide qué puede tocar el agente; el modelo, cómo de bien y cuánto cuesta.
- **Cada respuesta del agente se copia de un toque**, con el Markdown tal cual, y desde cada una se
  puede bifurcar la conversación.

## Lo que no escribió nadie no se enseña

Las CLIs y sus herramientas meten texto en la conversación con el papel de la persona: recordatorios
del sistema, avisos de tareas, instrucciones de una skill, el contexto que añade el propio Jarvis. En
el transcript de la máquina está todo mezclado; en la consola, no. `packages/contracts/src/human-text.ts`
es el **único sitio** que lo decide, y lo usan el core —títulos, resúmenes, búsqueda, alertas— y la web.

Quita las envolturas conocidas y, sobre todo, su forma (`<algo-asi>…</algo-asi>` abriendo el mensaje),
para que una nueva no haga falta conocerla. Lo que alguien escribe **sobre** una etiqueta se respeta:
un trozo de HTML pegado en medio de una frase es suyo.

## Sesión y trabajo no son lo mismo

Es la confusión más frecuente.

Una **sesión** vive en la máquina: la crea el agente —Claude, Codex, OpenCode— la primera vez que
alguien le habla, sigue existiendo aunque Jarvis esté apagado, y se puede continuar desde la
terminal sin pasar por aquí.

Un **trabajo** es una ejecución lanzada desde Jarvis sobre una de esas sesiones: tiene destino,
permiso, línea de eventos y resultado. Vive en Jarvis, y es lo que se puede parar, reintentar y
auditar. Una sesión puede tener muchos trabajos; un trabajo pertenece siempre a una sesión.

## Lo que el producto promete antes de pulsar

- **El destino y el permiso se ven antes de Enviar.** Mandar trabajo a la máquina equivocada es el
  error caro de este producto; que la etiqueta y la ejecución digan lo mismo es media defensa, y la
  otra media es que se vea.
- **El permiso se dice en castellano y por lo que puede hacer**: «sólo lectura», «puede editar»,
  «sin restricciones». Nunca por el nombre de la bandera de la CLI.
- **El borrador no se pierde** por navegar, fallar ni recargar, y sólo se borra cuando el servidor
  confirma que el trabajo existe.
- **Lo que escribió el agente remoto y lo que hizo Jarvis nunca se mezclan** sin decirlo.

## Reglas de la interfaz

Cada una salió de un fallo concreto. Están aquí para que no se deshagan por parecer mejoras.

**El JSON no se enseña si se puede contar.** Un evento del agente que sabemos interpretar se cuenta
en una línea; uno que es un objeto plano se pinta como chips de campo y valor; el volcado crudo
queda a un clic. Un tipo de evento nuevo no puede romper la pantalla ni obligar a leer llaves.

**Lo repetido se cuenta una vez.** Los eventos idénticos y consecutivos se agrupan con su `×N` y su
rango de horas. Lo distinto no se junta nunca, aunque llegue seguido: dos respuestas son dos cosas
que el agente dijo, y fundirlas escondería información.

**Dónde contestó la IA se ve sin buscarlo.** La respuesta va sin caja, a todo el ancho y con su
markdown; lo que hizo, en líneas pequeñas con su icono. El resultado con el que Claude cierra un turno
repite su último mensaje: el texto se lee una vez.

**Lo que está pasando se ve mientras pasa.** Cada paso aparece al empezar y se cierra al acabar, en
Claude y en Codex. El trabajo que espera su turno se escucha también, y con algo pendiente se vuelve a
preguntar: un flujo cortado no puede dejar la conversación diciendo «En cola» con el agente trabajando.

**Un flujo cortado se reabre solo.** `EventSource` no reintenta si el servidor contesta con un error
—un 502 en pleno despliegue—: se queda cerrado para siempre y la pantalla, quieta. Se reabre con espera
creciente (`api/run-stream.ts`, `ui/room/use-room-live.ts`).

**Un valor que sale de otros se calcula, no se corrige después.** La máquina elegida al empezar una
sesión se arreglaba con un efecto; si la lista llegaba justo al abrir la hoja, quedaba sin ninguna y
sin poder empezar.

**Abrir una conversación no espera a la otra máquina.** Leerla allí es un SSH: varios segundos. El core
guarda en memoria la última lectura de cada una y la web la pide primero (`&cached=1`); viene fechada
(`cachedAt`), la cabecera dice «actualizando…» y se cambia por la de verdad en cuanto llega. Al acabar un
trabajo se deja leída, que es cuando se va a abrir.

**El icono sale de un solo dibujo**, `public/favicon.svg`: `node scripts/icons.mjs` rehace los PNG y el
`.ico`, y al cambiarlo se sube `?v=` donde se nombra, porque un navegador no vuelve a mirar el que ya tiene.

**Un estado se distingue por forma, no sólo por color.** Todos los distintivos llevan icono además
de color, para que «terminado» y «falló» se diferencien sin ver bien el verde y el rojo.

**Un vacío dice qué hacer.** «No hay nada» es media información; la otra media es si eso es normal
y qué falta para que deje de estarlo. Una lista de sesiones vacía distingue tres cosas que se veían
igual: el índice aún no ha barrido, barrió y no encontró nada, o los filtros no dejan pasar nada.

**Un error ofrece la siguiente acción**: reintentar, ver qué salto falla, o copiar el diagnóstico
—código, mensaje, petición y hora, sin prompts ni salida del agente— para pedir ayuda sin
transcribir nada a mano.

**Un esqueleto de carga tiene la forma de lo que viene**, para que la página no salte al llegar.

**Se ofrece lo que funciona en vez de avisar de lo que va a fallar.** Una sesión que el agente no
puede reanudar no enseña el compositor: enseña «empezar una conversación aquí», con la máquina y la
carpeta ya puestas. Un aviso que dice «esto va a fallar» y aun así deja pulsar Enviar es una trampa
con un cartel.

**Lo que no se ha comprobado no se afirma.** Un host sin sondear no se marca «sin tmux»; un
contador que aún no se ha calculado no se pinta como cero; una carpeta deducida se marca «deducida».

**`aria-live` anuncia transiciones, no tokens.** Se anuncia que el trabajo terminó; jamás el texto
que el agente va escribiendo, que se leería palabra a palabra.

## Accesibilidad

Comprobada con axe (WCAG 2.1 AA) en todas las pantallas, con una conversación desplegada, con sus hojas
abiertas y en la sala, en los dos temas, en escritorio y en teléfono: [`tests/e2e/a11y.spec.ts`](../tests/e2e/a11y.spec.ts).
La misma suite mide que nada se salga por la derecha a 360, 390, 768 y 1080 px.

- «Saltar al contenido» es el primer paso del tabulador;
- el foco se ve siempre, con una sola regla y no una por componente;
- 44 px de objetivo táctil cuando se navega con el dedo, decidido por tipo de puntero y no por
  ancho de pantalla;
- los distintivos se componen contra la tarjeta y no contra lo que haya detrás, para que su
  contraste no dependa de dónde estén;
- con el teclado virtual abierto, la terminal encoge y sus teclas siguen alcanzables, y en una
  conversación se sigue viendo lo último que se dijo. En iPhone el teclado tapa sin encoger la página:
  por eso se le añade ese alto (`ui/chat-keyboard.ts`).

Al medir contraste desde `getComputedStyle`, ojo: `color-mix()` se computa como `color()` u `oklab()`,
no como `rgb()`. Leerlo mal suspende colores que sí cumplen; las pruebas lo pintan en un lienzo y leen
el píxel.

## Nombres

El título de un workspace se arregla **al entrar**, no sólo al terminar un trabajo. Sólo se
renombra lo que no sirve —hashes, el `<environment_context>` que arrastra Codex, rutas, vacíos— y
un título escrito por una persona gana siempre. Hay ventana de frescura para que entrar dos veces
no cueste dos llamadas al modelo ni cambie el nombre mientras lo miras.

Y cuando se quieren todos de una vez, la varita de Sesiones y de Trabajo los pone con las suscripciones
abiertas en el bastión: [La IA de la casa](ai-service.md).

Mientras nadie les ponga nombre, los trabajos se titulan con el mensaje que se envió, no con su identificador: `rt40nhvqeujq` no le
dice nada a nadie. El identificador queda debajo, que es donde hace falta al citarlo.

## Dónde está cada cosa

```
apps/web/src/app.tsx          el armazón: carril o barra, lista de sesiones y contenido
apps/web/src/router.ts        rutas, volver a donde se estaba y la transición entre pantallas
apps/web/src/styles/          tokens.css primero; después una hoja por zona
apps/web/src/screens/         una pantalla por destino
apps/web/src/ui/              piezas compartidas
  sheet.tsx                   la hoja: diálogos, confirmaciones y preguntas, todo sale de aquí
  activity.ts, ribbon.tsx     de eventos a pasos, y la cinta que los pinta
  steps.tsx                   los pasos, uno a uno o agrupados
  composer.tsx                la caja de escribir, la misma en una conversación y en una sala
  turns.ts                    el hilo de una sesión en turnos: transcript y trabajos, sin repetir
  markdown.tsx                las respuestas del agente con formato, sin HTML crudo
  command-palette.tsx         «Ir a»: buscar una sesión, una terminal o una pantalla (Ctrl+K)
  bits.tsx                    vacíos, cargas y errores, con sus tres reglas
  icons.tsx, labels.ts        un icono por concepto y el vocabulario, cada uno en un solo sitio
  announce.tsx                la única región `aria-live` de la aplicación
  ai/                         renombrar, buscar y ordenar con IA
  whatsapp/                   vincular, leer una conversación y pedirle algo a Jarvis
  chat/, room/, terminal/     las piezas de cada una de las tres pantallas donde se escribe
apps/web/src/api/queries.ts   TanStack Query: los datos del servidor, sin store global
apps/web/src/api/run-stream.ts   los eventos de un trabajo en directo, por SSE
```

Las librerías de interfaz que entran y las que se descartaron, con su coste en bundle, están en
[ADR-008](adr/0008-ui-libraries.md).
