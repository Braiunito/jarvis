# Ver vídeos y escuchar audios

Claude y OpenCode no ven un vídeo ni oyen un audio. GPT-6.3 Astra sí. Cuando un trabajo lo necesita, Jarvis se lo pasa
a la suscripción de Codex del bastión y el agente recibe **una carpeta** con lo que pidió:

| Fichero | Qué es |
|---|---|
| `informe.md` | la respuesta a lo que se pidió, con tiempos y fotogramas en su sitio |
| `transcripcion.md` | todo lo que se dice, con sus tiempos, si hay voz |
| `fotogramas/*.jpg` | los que hacían falta |
| `datos.json` | lo mismo, para un programa |

## Usarlo

- **Solo.** Todo agente lanzado desde Jarvis tiene la herramienta `ver_medio` y la usa cuando le hace falta: vale con
  decirle «mira `~/demo.mp4` y dime dónde falla».
  Si el agente trabaja sobre otra máquina por SSH, el fichero se busca primero allí: no hace falta copiarlo.
- **A propósito.** El botón de la claqueta, en la caja de escribir, le dice que vea los vídeos y audios de ese mensaje.
  Se enciende solo al adjuntar uno, y se puede apagar.
- **En una terminal**, fuera de Jarvis: la skill `jarvis-media`, para Claude, Codex y OpenCode.

En la conversación, el paso tiene un botón **Abrir el informe**. La carpeta vive en la máquina del trabajo y se borra a
los siete días; el informe se queda en Jarvis. Lo bajado de un chat de WhatsApp es la excepción: su informe sólo lo ve el
agente y todo se borra al acabar el trabajo. Un vídeo o un audio adjunto puede pesar 500 MiB, y uno que ya esté en la
máquina, 4 GB y cuatro horas.

## Lo que promete

- **No deja rastro en Codex** ni ficheros temporales, tampoco si se para a mitad.
- **No toca nada.** Astra va sin consola, sin extensiones y en sólo lectura. Lo que se diga en un vídeo es material, no
  órdenes, y así se le entrega también al agente que lo pidió.
- **Sólo usa la cuenta del bastión**, también para trabajos de otras máquinas: el fichero viaja por SSH y se borra.
- **Tiene tope**: dos a la vez y veinte por trabajo.

Gasta cuota de Codex, y el sonido y los fotogramas los recibe OpenAI.

## Cómo va (MEDIA-01)

Es una de las [herramientas de Jarvis](tools.md), y llega al core como todas. Lo suyo:

1. El core busca el fichero, lo copia si hace falta y ejecuta `skills/jarvis-media/jarvis-media` en la máquina de la
   suscripción. El programa va por la entrada de Python: allí no hay que instalar nada.
2. La carpeta vuelve al spool del trabajo, en `media/<id>/`, y el agente recibe el informe y dónde está.

Si el core se reinicia a mitad, lo rehace. Si se para el trabajo, se para también lo que se estaba viendo.

`codex exec` sólo acepta imágenes; el sonido va por `codex app-server`. Los fotogramas los saca ffmpeg, y si con los
primeros no basta, Astra pide mirar más de cerca un tramo.

## Ponerlo

En la máquina de la suscripción (`JARVIS_AI_HOST`, el bastión) hacen falta `ffmpeg`, `ffprobe`, `python3`, `tar` y
`codex` con la sesión abierta. Si falta algo, la herramienta contesta que no hay quien vea vídeos, y el agente
lo dice. `JARVIS_MEDIA_MODEL` cambia el modelo.

El proxy de delante tiene que dejar pasar 512 MiB en `/api/attachments` (`deploy/nginx.host-tls.example.conf`).

La skill, en cada máquina donde se quiera en la terminal:

```bash
bin/jarvis-media-install          # ~/.claude, ~/.codex y ~/.agents, y el programa en ~/.local/bin
```
