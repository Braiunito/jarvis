# Dictar por voz

En la caja de escribir hay un micrófono. Se toca, se habla y el texto va cayendo donde estaba el cursor, una frase por
pausa. Se para con otro toque, con Escape o solo, tras 45 segundos sin oír a nadie. **Enviar** mientras se dicta cierra
el micrófono, espera a lo último que se ha dicho y lo manda.

No corrige ni resume: escribe lo que se dijo. Para dejarlo limpio está **Ordenar el mensaje con IA**, al lado.

## Lo que promete

- **La voz no sale de casa.** La oye un modelo que corre en el bastión, en una red sin salida a internet.
- **No se guarda ni se apunta**, ni el audio ni el texto. Lo dicho sólo queda si se manda el mensaje.
- **No se pierde por un corte.** Una frase que no llega se queda en la página y se repite con la siguiente o al pedirlo.
- **No estorba si no se usa.** Sin dictar ocupa unos 22 MB de memoria. Al abrir el micrófono carga el modelo, mientras se
  dice la primera frase, y lo suelta a los 15 minutos sin uso.

Hace falta entrar por https: ningún navegador da el micrófono a una página sin cifrar.

## Ponerlo

En `deploy/.env`, y luego `bin/jarvis up`:

```bash
JARVIS_DICTATION=on
JARVIS_DICTATION_WORDS=Zeus,NombreDeUnCliente   # opcional: lo que se dice mucho y ningún modelo conoce
```

La primera vez baja 670 MB de modelo al construir la imagen, que ocupa 0,9 GB (`docker images` en zeus la cuenta como
1,5). Mientras se dicta usa unos 1,2 GB de memoria y cuatro hilos. `bin/jarvis smoke` comprueba que el modelo carga y
contesta. Si el proxy de delante pone su propia `Permissions-Policy`, tiene que dejar `microphone=(self)`.

Las palabras que ya trae están en `apps/dictation/vocabulary.txt`. Pocas y buenas: cada una tira un poco hacia sí de todo
lo que se le parece.

## Cómo va

```
micrófono ─ worklet ─ corte por pausas ─ 16 kHz ─→ gateway ─→ core ─(red dictation)─→ dictation ─ proceso con el modelo
```

| Pieza | Qué hace |
|---|---|
| `apps/web/public/dictation-worklet.js` | junta el sonido en trozos de 20 ms |
| `apps/web/src/ui/dictation/phrases.ts` | decide dónde cortar; ante la duda, no tira nada |
| `apps/web/src/ui/dictation/use-dictation.ts` | el micrófono, la cola de frases en orden y los reintentos |
| `apps/core/src/dictation/routes.ts` | `GET /api/dictation`, `POST /api/dictation/warm` y `POST /api/dictation` (PCM de 16 bits, mono, 16 kHz, 30 s) |
| `apps/dictation/server.py` | un servidor mínimo y un proceso hijo con el modelo, que se apaga solo y se levanta si se cae |

## Por qué este modelo

Medido el 2026-12-24 con 30 grabaciones reales en español de FLEURS (749 palabras) y frases técnicas con voz sintética,
en un portátil con cuatro hilos:

| Modelo | Disco | Memoria | Error | Lo técnico |
|---|---|---|---|---|
| **Parakeet TDT 0.6B v3** (int8) | 640 MB | 1,2 GB | **3,3 %** | bien, y con la lista de palabras escribe «GitHub», «Codex» y «Claude» |
| Fast Conformer ES (int8) | 131 MB | 0,5 GB | 4,7 % | «Docker» sale «tocar»; «pull request», «purp que esté» |
| Nemotron 3.5 en directo (int8) | 650 MB | 1 GB | 5,9 % | cuatro veces más lento |

El pequeño es más rápido, pero falla justo en lo que se le dicta a un agente. Cohere Transcribe 2.0 Nano no llegó a dar texto
con sherpa-onnx 2.0.4. Partir por pausas no empeora el acierto: 4,5 % por frases frente a 4,1 % de una vez, en doce de
esas grabaciones.

En zeus, que no tiene gráfica útil y anda siempre ocupado, dictando desde el navegador contra producción cada frase de
cinco a ocho segundos tardó 0,6 s. Encadenando frases sin respiro sube a 1,2 s. Con más de cuatro hilos va peor.

El modelo es de NVIDIA (CC-BY-4.0), convertido a ONNX por sherpa-onnx, y está fijado por revisión y por huella en
`apps/dictation/model.py`.
