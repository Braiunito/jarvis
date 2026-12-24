/**
 * El oído del dictado: junta lo que da el micrófono en trozos de unos 20 ms y los pasa a la página.
 *
 * Va suelto en `public/` porque un worklet se carga por su URL y la política de la página no admite
 * código que no venga de un fichero propio.
 */
/* global AudioWorkletProcessor, registerProcessor, sampleRate */
class Ear extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 50);
    this.block = new Float32Array(this.size);
    this.at = 0;
  }

  process([input]) {
    const samples = input && input[0];
    if (!samples) return true;
    for (let i = 0; i < samples.length; i += 1) {
      this.block[this.at] = samples[i];
      this.at += 1;
      if (this.at === this.size) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(this.size);
        this.at = 0;
      }
    }
    return true;
  }
}
registerProcessor('ear', Ear);
