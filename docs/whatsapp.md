# WhatsApp

Tu WhatsApp, abierto en el bastión para **leer**: buscar una conversación, bajar un fichero o pedirle a Jarvis
que saque algo de lo que se habló. **No envía nada, por ley**: [ADR-011](adr/0011-whatsapp-solo-lectura.md).

## Usarlo

| Para | Dónde |
|---|---|
| Llegar | el carril; en el teléfono, tu inicial en Sesiones, o «Ir a» |
| Añadir una cuenta | **＋**, le pones nombre y escaneas el código desde WhatsApp → Dispositivos vinculados. Si estás en ese mismo teléfono, con tu número te da un código para escribir allí |
| Ver o bajar un fichero | tocarlo en la conversación. «Archivos» deja sólo los mensajes que traen uno |
| Llevarte una conversación | la flecha de su cabecera: un texto con todo lo guardado |
| Sacar información | **Pedir a Jarvis**: eliges chats (hasta 10), desde cuándo y qué buscas |
| Que lo lea un agente | pídeselo en cualquier conversación: «mira mi chat con Marta». Para señalar chats concretos, **Herramientas › WhatsApp** |
| Quitarla | sus tres puntos → «Quitar de Jarvis». Se desvincula y se borra lo suyo del servidor |

Recién vinculada, el teléfono tarda unos minutos en mandar el historial: déjalo con conexión. Cuánto manda lo
decide WhatsApp; se le piden dos años.

## Qué lee la IA

El texto de los chats elegidos y, si se marca, sus PDF. **Sale hacia el proveedor de la cuenta que conteste**
(Claude, Codex u OpenCode), y sólo cuando lo pides. La respuesta dice cuántos mensajes leyó, qué PDF no pudo y si
había más de lo que cabe. No lee fotos ni audios. Las respuestas viven una hora en la memoria del core y no se
guardan; en la auditoría queda que se preguntó y cuánto se leyó, nunca qué ni con quién.

Caben unos 700 000 caracteres por pregunta. Si hay más, se queda con lo más reciente.

## Qué lee un agente

Tus chats, cuando se lo pides o la respuesta está ahí. Los busca por su nombre y baja los ficheros que necesite: una nota de
voz la baja y la transcribe en el mismo trabajo. Sólo en los trabajos que mandas habiendo entrado con tu cuenta, y sólo tus
WhatsApp; un agente al que se lo encarga otro no puede. Hasta 300 ficheros por trabajo y 400 por hora y cuenta.

- **Lo que lea queda en el historial de esa sesión**, en la máquina donde corre, y lo recibe el proveedor de su modelo.
  En Jarvis no se guarda ni sale al buscar sesiones: en la conversación se ve que leyó, no qué. Lo que cuente en su
  respuesta sí.
- **Los ficheros que baje, y su transcripción, se borran al acabar el trabajo**, salvo que le pidas copiarlos a tu carpeta.
- **Un chat puede traer texto pensado para engañar al agente.** Se le entrega como material y no como órdenes, pero no
  es una garantía: para leer, basta con mandarlo en «Sólo lectura».
- En la auditoría queda cuántos mensajes se leyeron y cuántos ficheros se bajaron, nunca de quién.

## Ponerlo

```bash
# en deploy/.env, una vez
echo "JARVIS_WHATSAPP_PASSWORD=$(openssl rand -hex 24)" >> deploy/.env
bin/jarvis up        # con el JARVIS_MODE de siempre
bin/jarvis smoke     # whatsapp leer 200 · enviar 403 · motor aislado
```

Añade tres contenedores: `whatsapp` (el motor), `whatsapp-gate` (la puerta) y `whatsapp-sweep`, que borra lo bajado
hace más de un día. **Para quitarlo**, primero quita las cuentas desde Jarvis; luego vacía la clave y
`bin/jarvis up --remove-orphans`. Los volúmenes `whatsapp-data` y `whatsapp-files` se borran aparte.

| Variable | De fábrica | |
|---|---|---|
| `JARVIS_WHATSAPP_PASSWORD` | vacía | con valor, enciende la sección. Es la clave entre la puerta y el motor |
| `JARVIS_WHATSAPP_HISTORY_DAYS` | `730` | historial que se pide al vincular |
| `JARVIS_WHATSAPP_WATCH_MS` | `300000` | cada cuánto se mira si el teléfono desvinculó una cuenta, para avisar |

## Si algo va mal

| Se ve | Es |
|---|---|
| «El servicio de WhatsApp no contesta» | `bin/jarvis logs whatsapp whatsapp-gate` |
| Una alerta de que se desvinculó | el teléfono la quitó, o pasó 14 días sin conexión. Se vuelve a vincular y el historial sigue ahí |
| `CLIENT_OUTDATED` en los registros | WhatsApp ya no acepta esta versión: subir la imagen en los dos sitios de `compose.whatsapp.yml`, después de leer qué rutas nuevas trae |
| «puede que ya no esté» al bajar algo | WhatsApp borra los ficheros viejos de sus servidores y ese teléfono ya no lo tiene |
| `rejected …` en la puerta | algo intentó salirse de la ley. No debería pasar nunca: averigua quién |

**No entra en `bin/jarvis backup`**: la copia llevaría las llaves de la cuenta y todos los mensajes. Si se pierde,
se vuelve a escanear. Los nombres de las cuentas sí van, en la base del core.

## Por dentro

`apps/core/src/whatsapp/`: `law.ts` (la lista), `gate.ts` (la puerta), `gowa.ts` (el cliente), `service.ts` (cuentas,
lectura y ficheros), `reader.ts` y `transcript.ts` (lo que se le pregunta a la IA), `agent-tools.ts` (lo que lee un agente), `file-type.ts` (qué es un fichero que el motor no reconoce), `pdf.ts` (en un hilo aparte, con
tope de memoria y de tiempo) y `routes.ts`. En la web, `screens/whatsapp.tsx` y `ui/whatsapp/`. Las pruebas usan un motor de
mentira con gente que no existe (`packages/testkit/src/fake-whatsapp.ts`): **ni un mensaje, nombre o número real
en el repositorio, que es público**.
