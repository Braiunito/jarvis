#!/usr/bin/env node
/** El motor de WhatsApp de mentira, suelto. Quien pide un código lo «escanea» a los tres segundos. */
import { sampleChats, startFakeWhatsapp } from '@jarvis/testkit';

// Nadie controla cómo se llama un grupo ni un fichero ajeno: uno larguísimo no puede ensanchar la pantalla.
const at = new Date(Date.now() - 86_400_000).toISOString().replace(/\.\d+Z/, 'Z');
const long = {
  jid: '120363000000000002@g.us', name: `Familia Ejemplo de los domingos en la quinta de la abuela ${'y los primos '.repeat(6)}`.trim(),
  messages: [
    { id: 'L2', from: '5490000000013@s.whatsapp.net', name: 'Eva Prueba con un nombre que tampoco se acaba nunca ni aunque quiera', at, media: 'document', file: `${'acta_de_la_reunion_'.repeat(8)}final.pdf`, bytes: 5000 },
    { id: 'L1', from: '5490000000013@s.whatsapp.net', name: 'Eva Prueba con un nombre que tampoco se acaba nunca ni aunque quiera', at, text: `https://ejemplo.invalid/${'ruta-sin-espacios'.repeat(14)}` },
  ],
};
const fake = await startFakeWhatsapp({ port: Number(process.env.JARVIS_FAKE_WHATSAPP_PORT || 8766), scanAfterMs: 3000, chats: [...sampleChats(), long] });
console.log(`fake whatsapp on ${fake.url}`);
