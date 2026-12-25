# Lo que un agente puede pedirle a Jarvis

Todo trabajo lanzado desde Jarvis lleva un servidor MCP llamado `jarvis` con estas herramientas. Las atiende el core,
que es quien tiene los permisos y las claves: en la máquina del agente no hay que instalar ni configurar nada.

| Herramienta | Para qué | Tope por trabajo |
|---|---|---|
| `ver_medio` | ver un vídeo o escuchar un audio ([media.md](media.md)) | 100 |
| `whatsapp_leer` | buscar un chat de la persona por su nombre y leerlo ([whatsapp.md](whatsapp.md)) | 1000 |
| `whatsapp_fichero` | bajar un fichero de uno de esos chats, de uno en uno | 300 |
| `sala_leer` | ver las salas abiertas, leer una y esperar una respuesta | 200 |
| `sala_escribir` | escribir en una sala, con el nombre de la conversación, y pedir un OK | 60 |
| `avisar` | una notificación al teléfono que lleva a la conversación | 5 |
| `encargar` | que otro agente haga una tarea y devuelva su informe | 10, y 3 a la vez |
| `entregar` | darle un fichero a la persona, con un botón para bajarlo en el chat | 50 |

`whatsapp_leer` y `whatsapp_fichero` aparecen siempre, pero sólo leen en un trabajo que mandó alguien que entró con su cuenta.

## Obligarle a usar una

El agente las usa por su cuenta cuando le hacen falta. Para cuando no se da cuenta, el botón **Herramientas** de la caja
de escribir: lo que se marque ahí lo tiene que usar en ese mensaje, y al mandarlo se apaga. Ninguna CLI deja imponer una
herramienta desde fuera, así que se le dice en el mensaje (`tools/asked.ts`, y `media/` y `whatsapp/` para las suyas).
Si en esa máquina no están, se le dice que lo cuente en vez de callárselo.

En WhatsApp se eligen los chats que tiene que leer. Los demás los puede abrir igual.

## Encargar a otro agente

`encargar` lanza un trabajo de verdad (`runs/delegate.ts`) con Claude, Codex u OpenCode, en la misma máquina o en otra, y
espera su informe. Es de usar y tirar: empieza de cero, no deja sesión en la máquina, no sale en Trabajo ni en las
cuentas, y no avisa al teléfono.

- **No puede más que quien lo lanza.** Si no se dice nada, sólo mira. En otra máquina, como mucho edita.
- **No encarga a otros**: no recibe las herramientas de Jarvis.
- **Se para con quien lo lanzó**, y tiene 45 minutos.
- **Nunca ve WhatsApp.** En una conversación donde se han leído chats, `encargar` se niega: lo leído sigue en la cabeza
  del agente y acabaría en el encargo. Por eso no se pueden marcar las dos cosas a la vez.
- **Si el core se reinicia**, se reencuentra al que ya estaba trabajando (`runs.delegated_call`) en vez de lanzar otro.

Lo que hace se copia, recortado, al registro de quien lo encargó, colgado de la herramienta. Así se ve igual que los
agentes que lanza cada CLI por dentro.

## Entregar un fichero

`entregar` (`apps/core/src/files/`) copia el fichero desde la máquina donde esté y devuelve un enlace a `/api/files/…`, que el
chat pinta como botón. Va por la misma dirección que la consola, con su certificado, y lo baja quien pueda abrir la consola:
con el modo sin contraseña puesto, también cualquiera en la red de casa. Un enlace a la red de casa no abre fuera de ella, y el navegador del teléfono puede bloquear su descarga.

- **Es una copia**, de hasta 2 GB. Vive 30 días en `files/`, junto a la base, y entre todas ocupan 20 GB como mucho: si no
  caben, se van las más viejas. No entra en `bin/jarvis backup`. Se cambia de sitio con `JARVIS_FILES_ROOT`.
- **Siempre se baja, nunca se abre en la página**: lo escribió un agente, y aquí no se sirve nada que se ejecute.
- **Lo bajado de WhatsApp no se entrega**: no se guarda en Jarvis. Se baja en la sección WhatsApp.

## Cómo se ven los agentes

Una fila por agente: qué se le pidió, qué hace ahora, cuánto lleva y cómo acabó. Dentro, sus pasos y su informe. Cada CLI
lo cuenta a su manera, y los adaptadores lo dejan igual: los pasos llevan `parent`, y lo que dice va como `subagent_text`,
que nunca se confunde con la respuesta del trabajo.

| | Qué se ve |
|---|---|
| Claude | todo: encargo, pasos, informe y final |
| Codex | pasos, informe y final. El encargo no: el protocolo no lo cuenta |
| OpenCode | el encargo. Si va en segundo plano, no cuenta cómo acaba, y así se dice |
| `encargar` | todo, sea quien sea |

## Herramienta, instrucción o skill

| Va como | Si | Lo que cuesta |
|---|---|---|
| **Herramienta** (`apps/core`) | la hace Jarvis: necesita sus datos, sus claves, otra máquina, o un tope que no dependa de que el agente se porte bien | casi nada hasta que se usa: Claude y Codex cargan su descripción cuando la buscan |
| **Instrucción** (`tools/instructions.ts`) | hay que saberlo siempre, y es corto: que existen los visuales, cuándo usar cada herramienta | unos 400 tokens, una vez por conversación |
| **Skill** (`skills/`) | es un procedimiento largo que se sigue desde una terminal, con o sin Jarvis | una línea, y el resto si se abre |

Con esa regla, `jarvis-media` y `jarvis-machine-room` siguen siendo skills: la primera es lo mismo que `ver_medio` para
una terminal suelta, y la segunda deja a una sesión **escuchando** una sala, que es un oficio y no una llamada.

## Dónde se dice lo fijo

Antes iba al final de cada mensaje y se quedaba en el historial para siempre: unos 600 tokens por mensaje, repetidos.
Ahora va en las `instructions` del servidor MCP, que Claude y Codex ponen en el contexto una vez, también al retomar una
conversación. **OpenCode no las lee**, así que a él se le siguen mandando con el mensaje; lo mismo a cualquier agente en
una máquina sin Python, y entonces sólo lo de los visuales.

- Las CLI cortan ese texto: a 4.096 caracteres, y las viejas a 2.048. Una prueba falla si lo pasa. Lo importante, primero.
- No se usa `alwaysLoad`: pondría las ocho descripciones enteras en el contexto de todas las conversaciones, y con
  nombrarlas en las instrucciones basta para que el agente las busque.

## Cómo va (TOOLS-01)

1. Al lanzar el trabajo, el core deja en su spool `tools.py` y `tools.json` y se los da a la CLI, con permiso para ese
   servidor y ningún otro. En sólo lectura, la CLI deja usar las que se declaran de lectura.
2. El agente llama a una. El servidor apunta la petición en `asks.ndjson` y espera; de los ficheros que nombra dice la
   ruta completa y cuánto pesan.
3. El core lee lo nuevo con el sondeo de siempre, lo atiende y deja la respuesta en `answers/<id>.json`. El servidor la
   entrega y la borra.

No hay puertos nuevos. Si el core se reinicia a mitad, repite lo que se puede repetir (leer, ver un vídeo, y escribir en
la Sala, que reconoce el mensaje repetido, y encargar); de lo demás contesta que se compruebe antes de volver a hacerlo. Si se para
el trabajo, se para también lo que se estaba atendiendo. Una respuesta que no llega por un corte de red se reintenta
mientras el trabajo siga: sin eso, el agente la esperaría hasta una hora.

**Lo privado no se guarda en Jarvis.** Lo que sale de un chat va entre marcas, y el core lo sustituye por una nota antes
de escribirlo en su base, en la conversación o en una alerta. aiSessions hace lo mismo antes de indexar una sesión. Sí queda en el historial de la CLI, en su máquina, como
todo lo que lee un agente; y lo que cuente en su respuesta se ve como cualquier respuesta.

## Añadir una

Un `AgentTool` (`apps/core/src/tools/service.ts`): nombre, descripción, esquema, tope, si se puede repetir, y qué hace.
Se pone al final de la lista en `services.ts` —cambiar el orden tira la caché de todas las conversaciones—, se nombra en
`JARVIS_TOOLS` (`packages/contracts/src/tools.ts`) y se cuenta en `ui/activity.ts` con las palabras de la consola. Lo que
devuelva y no deba guardarse, con `privateBlock`; y el fichero que no deba quedarse, bajo `PRIVATE_MEDIA`, que el runner
borra al acabar.
