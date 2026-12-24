/** El micrófono: se abre, da trozos de sonido y se cierra. Aquí no se decide nada sobre lo que se oye. */
import { DICTATION_RATE } from '@jarvis/contracts/dictation';

export interface Microphone { rate: number; close: () => void }

export interface OpenMicrophone { onBlock: (samples: Float32Array) => void; onLost: () => void }

/** Lo que impide abrirlo, dicho para quien puede arreglarlo. */
export class MicrophoneError extends Error { override name = 'MicrophoneError'; }

const WHY: Record<string, string> = {
  NotAllowedError: 'El navegador no deja usar el micrófono. Dale permiso en los ajustes de este sitio y prueba otra vez.',
  NotFoundError: 'No hay ningún micrófono conectado.',
  NotReadableError: 'Otro programa está usando el micrófono.',
};

export async function openMicrophone({ onBlock, onLost }: OpenMicrophone): Promise<Microphone> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new MicrophoneError('El micrófono sólo funciona entrando por https.');
  }
  // Antes de esperar a nada: en el iPhone el audio sólo arranca dentro del toque que lo pide.
  const context = new AudioContext();
  let stream: MediaStream | null = null;
  const close = (): void => {
    for (const track of stream?.getTracks() ?? []) { track.onended = null; track.stop(); }
    if (context.state !== 'closed') void context.close();
  };
  try {
    [stream] = await Promise.all([
      navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
      context.audioWorklet.addModule('/dictation-worklet.js'),
      context.resume(),
    ]);
    const ear = new AudioWorkletNode(context, 'ear', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    ear.port.onmessage = (event: MessageEvent<Float32Array>) => onBlock(event.data);
    context.createMediaStreamSource(stream).connect(ear);
    // Una llamada, unos cascos que se desconectan: el micrófono se va sin que nadie toque nada.
    for (const track of stream.getAudioTracks()) track.onended = onLost;
    return { rate: context.sampleRate, close };
  } catch (error) {
    close();
    const name = error instanceof Error ? error.name : '';
    throw new MicrophoneError(WHY[name] ?? 'No se pudo abrir el micrófono.', { cause: error });
  }
}

/** De lo que dé cada micrófono a lo que espera el modelo: 16 kHz, 16 bits, sin que el cambio meta ruido. */
export async function toPcm(samples: Float32Array, rate: number): Promise<Int16Array<ArrayBuffer>> {
  const length = Math.max(1, Math.round((samples.length * DICTATION_RATE) / rate));
  const offline = new OfflineAudioContext(1, length, DICTATION_RATE);
  const buffer = offline.createBuffer(1, samples.length, rate);
  buffer.getChannelData(0).set(samples);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  const heard = (await offline.startRendering()).getChannelData(0);
  return Int16Array.from(heard, (value) => Math.round(Math.max(-1, Math.min(1, value)) * 32767));
}
