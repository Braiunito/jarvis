# ADR-011 · WhatsApp entra sólo para leer, y eso es un contrato

Fecha: 2026-12-24 · Estado: aceptado · Enmendado el mismo día (leer desde un agente) y el 2026-12-25 (leer sin pedir permiso): al final

## La ley

En palabras de quien es dueño de la cuenta:

> Está estrictamente prohibido el envío de mensajes; hay que bloquear eso. Sólo queremos lectura y bajada
> de archivos de forma ocasional, así reducimos riesgos. Esto es más un contrato que otra cosa.

Obliga a Jarvis, a cualquier agente que trabaje en este repositorio y a quien lo mantenga:

1. **Por WhatsApp no sale nada**: ni mensajes, ni reacciones, ni «leído», ni «en línea», ni llamadas, ni
   cambios en grupos, contactos o perfil.
2. **Los ficheros se bajan de uno en uno y cuando alguien los pide.** Nunca al llegar, nunca en bloque.
3. **Ampliar la lista exige el permiso del dueño, pedido para eso.** Que una función lo necesite no es permiso.

## Contexto

Se quería leer el WhatsApp propio desde Jarvis: entrar en una conversación, bajar un PDF o un vídeo, y pedir
que se saque algo de lo que se habló. La API oficial de WhatsApp es para empresas y no da acceso a una cuenta
personal. Lo que queda es vincularse como un dispositivo más, igual que WhatsApp Web, con un cliente no
oficial. Eso **va contra los términos de WhatsApp** y tiene un riesgo real de bloqueo, que sube mucho al
enviar y al automatizar. La ley de arriba es la forma de dejarlo lo más bajo posible.

## Decisión

**El motor es [GOWA](https://github.com/aldinokemal/go-whatsapp-web-multidevice)** (Go sobre whatsmeow, MIT):
varias cuentas, API HTTP, SQLite, unos 15 MB en reposo y sin navegador dentro. Fijado por contenido.

**El motor sabe enviar, así que la ley no puede ser una promesa del que lo llama.** Se aplica en cuatro sitios:

| Dónde | Qué impide |
|---|---|
| Red (`deploy/compose.whatsapp.yml`) | el core no alcanza al motor: están en redes distintas, y el motor no publica puertos |
| Puerta (`apps/core/src/whatsapp/gate.ts`) | es otro proceso, el único con la clave del motor, y sólo pasa lo que está en `law.ts` |
| Cliente (`gowa.ts`) | comprueba la misma lista antes de salir |
| Motor | respuestas, «leído», presencia, llamadas y descarga automática, apagados |

La lista es **lo permitido**, no lo prohibido: de las 144 rutas del motor pasan 9, y una nueva nace cerrada.
Una prueba falla si la lista cambia (`whatsapp-law.test.ts`), y `bin/jarvis smoke` comprueba en la máquina de
verdad que leer contesta 200, enviar 403 y que el motor no se alcanza desde el core.

**Las bajadas tienen tope**: 400 por hora y cuenta (eran 40 hasta la enmienda del 25), de una en una, y lo bajado se borra del servidor a las 24 horas.

**Hay que haber entrado con la cuenta.** El modo sin contraseña de la red de casa abre el resto de Jarvis,
pero no esto: el gateway firma `signedIn` sólo con una cookie válida y el core lo exige en cada ruta.

**Lo que dicen los mensajes es de otras personas.** Se enseña como texto y se le da a la IA como material,
entre marcas al azar, y la IA que lo lee no tiene herramientas: un mensaje que dé órdenes no tiene a quién.

## Lo que esto no cubre

- **Quien tenga una terminal en el bastión puede saltárselo todo**: con Docker se llega al motor, a su clave y
  a su base. Mientras el modo sin contraseña esté puesto, eso incluye a cualquiera en la red de casa, porque
  desde Jarvis se abre una terminal. La solución es apagar ese modo, no añadir otra puerta aquí.
- **Vincular ya es hablar con WhatsApp.** Como cualquier dispositivo, confirma que los mensajes *llegaron*
  (nunca que se leyeron). Sin eso no hay sesión.
- **El riesgo de bloqueo baja, no desaparece.**

## Lo que se rechazó

- **WAHA, wppconnect** y lo que lleva un Chromium por cuenta: cientos de MB, y se rompe cuando cambia la web.
- **Evolution API**: Postgres y Redis para lo que cabe en un fichero.
- **wacli**: cómodo a mano, pero sin API que se pueda dejar abierta.
- **Los servidores MCP de WhatsApp**: le dan al agente la herramienta de enviar, que es lo prohibido.
- **Confiar en no llamar a las rutas de envío.** Es una promesa, y se rompe con una línea.

## Enmienda, 2026-12-24: un agente puede leer, si se le deja

El dueño de la cuenta pidió que los agentes de Jarvis pudieran leer sus chats como una herramienta más, para no tener que
copiarles el texto y para que puedan, por ejemplo, bajar una nota de voz y transcribirla en el mismo trabajo.

**La ley no cambia.** No se envía nada, `law.ts` está intacta y las herramientas pasan por la misma puerta, el mismo
cliente y el mismo tope de bajadas. Un agente no tiene la dirección del motor ni su clave: le pide al core que lea.

Lo que cambia es que quien lee sí tiene herramientas, y por eso:

- **El permiso es de la persona, por mensaje y por chat.** Lo da quien ha entrado con la cuenta, al mandar, y se borra
  cuando el trabajo acaba. El mensaje siguiente no lo hereda. Un agente no puede ampliárselo.
- **Los ficheros, igual que antes**: de uno en uno y cuando hacen falta, con un tope de diez por trabajo dentro del de la
  cuenta. No hay «bajar todo».
- **Lo leído no se guarda en Jarvis.** Ni en la conversación, ni en la base, ni en el índice de sesiones, ni en la
  auditoría, ni en una alerta; tampoco el informe de un audio o un vídeo bajado de un chat. Los ficheros viven en el
  spool, en la máquina del agente, y se borran al acabar el trabajo. Sí
  queda en el historial de la CLI y lo recibe el proveedor de su modelo, y la hoja del permiso lo dice.
- **Un mensaje que dé órdenes ahora sí tiene a quién.** Va entre marcas al azar y se le dice que es material, pero eso
  reduce el riesgo, no lo quita. Al permitirlo sin restricciones, la consola avisa.

Se siguen rechazando los servidores MCP de WhatsApp de terceros, por lo mismo: traen la herramienta de enviar.

## Enmienda, 2026-12-25: un agente lee sin pedir permiso cada vez

Elegir los chats en cada mensaje falló en el uso de verdad: la persona nombraba una conversación, el agente contestaba que no
le dejaban, y hacían falta varias vueltas para algo que ya había pedido. Diez ficheros por trabajo tampoco alcanzaban. El
dueño de la cuenta pidió abrir la lectura y ampliar las bajadas. A Jarvis sólo entra gente con cuenta.

**Sigue sin enviarse nada**: `law.ts` está intacta. Esto sustituye al permiso por mensaje y por chat de la enmienda anterior:

- **Todo trabajo que manda alguien que entró con su cuenta puede leer sus WhatsApp**, buscando el chat por su nombre, mientras
  el trabajo dura. Elegir chats en Herramientas ya no es un permiso, es decir «lee estos».
- **Quién no puede**: quien usa el modo sin contraseña, otra persona de la consola, y un agente al que se lo encarga otro.
- **Topes**: 300 ficheros y 1000 lecturas por trabajo, 400 ficheros por hora y cuenta. Están para parar un bucle, no para
  racionar. Se bajan de uno en uno aunque se pidan a la vez.
- **Lo leído sigue sin guardarse en Jarvis**, y tampoco con qué nombre se buscó. Cada chat tiene una referencia que no cambia y
  no es su número. Una conversación donde ya se leyó WhatsApp sigue sin poder encargar trabajo a otro agente, porque el
  encargo sí se guarda.

**Lo que se acepta a cambio**: un mensaje pensado para engañar a un agente puede ahora intentar que abra otros chats. Antes
lo acotaba la lista elegida. Quedan las marcas, la instrucción de tratarlo como material y que por WhatsApp no pueda salir nada.
