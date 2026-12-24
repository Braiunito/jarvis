#!/usr/bin/env node
/** El dictado de mentira, suelto. Tarda un poco, como el de verdad. */
import { startFakeDictation } from '@jarvis/testkit';

const fake = await startFakeDictation({ port: Number(process.env.JARVIS_FAKE_DICTATION_PORT || 8790), delayMs: 300 });
console.log(`fake dictation on ${fake.url}`);
