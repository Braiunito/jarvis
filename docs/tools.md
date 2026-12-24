# Lo que un agente puede pedirle a Jarvis

Todo trabajo lanzado desde Jarvis lleva un servidor MCP llamado `jarvis` con estas herramientas. Las atiende el core,
que es quien tiene los permisos y las claves: en la máquina del agente no hay que instalar ni configurar nada.

| Herramienta | Para qué | Tope por trabajo |
|---|---|---|
| `ver_medio` | ver un vídeo o escuchar un audio ([media.md](media.md)) | 20 |
| `whatsapp_leer` | leer los chats que la persona permitió para ese mensaje ([whatsapp.md](whatsapp.md)) | 60 |
| `whatsapp_fichero` | bajar un fichero de uno de esos chats, de uno en uno | 10 |
| `sala_leer` | ver las salas abiertas, leer una y esperar una respuesta | 200 |
| `sala_escribir` | escribir en una sala, con el nombre de la conversación, y pedir un OK | 60 |
| `avisar` | una notificación al teléfono que lleva a la conversación | 5 |

`whatsapp_leer` y `whatsapp_fichero` aparecen siempre, pero sin permiso no leen nada: contestan cómo pedirlo.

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
- No se usa `alwaysLoad`: pondría las seis descripciones enteras en el contexto de todas las conversaciones, y con
  nombrarlas en las instrucciones basta para que el agente las busque.

## Cómo va (TOOLS-01)

1. Al lanzar el trabajo, el core deja en su spool `tools.py` y `tools.json` y se los da a la CLI, con permiso para ese
   servidor y ningún otro. En sólo lectura, la CLI deja usar las que se declaran de lectura.
2. El agente llama a una. El servidor apunta la petición en `asks.ndjson` y espera; de los ficheros que nombra dice la
   ruta completa y cuánto pesan.
3. El core lee lo nuevo con el sondeo de siempre, lo atiende y deja la respuesta en `answers/<id>.json`. El servidor la
   entrega y la borra.

No hay puertos nuevos. Si el core se reinicia a mitad, repite lo que se puede repetir (leer, ver un vídeo, y escribir en
la Sala, que reconoce el mensaje repetido); de lo demás contesta que se compruebe antes de volver a hacerlo. Si se para
el trabajo, se para también lo que se estaba atendiendo.

**Lo privado no se guarda en Jarvis.** Lo que sale de un chat va entre marcas, y el core lo sustituye por una nota antes
de escribirlo en su base, en la conversación o en una alerta. aiSessions hace lo mismo antes de indexar una sesión. Sí queda en el historial de la CLI, en su máquina, como
todo lo que lee un agente; y lo que cuente en su respuesta se ve como cualquier respuesta.

## Añadir una

Un `AgentTool` (`apps/core/src/tools/service.ts`): nombre, descripción, esquema, tope, si se puede repetir, y qué hace.
Se pone al final de la lista en `services.ts` —cambiar el orden tira la caché de todas las conversaciones—, se nombra en
`JARVIS_TOOLS` (`packages/contracts/src/tools.ts`) y se cuenta en `ui/activity.ts` con las palabras de la consola. Lo que
devuelva y no deba guardarse, con `privateBlock`; y el fichero que no deba quedarse, bajo `PRIVATE_MEDIA`, que el runner
borra al acabar.
