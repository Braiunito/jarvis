import { expect, it } from 'vitest';
import type { TranscriptMessage } from '@jarvis/contracts';
import { latestSessionText, sessionText } from '../src/ui/session-text.js';

it('descarta notas técnicas completas y recortadas sin perder texto real', () => {
  expect(sessionText('<environment_context><cwd>/tmp</cwd>')).toBeNull();
  expect(sessionText('<environment_context><cwd>/tmp</cwd></environment_context> Hola mundo')).toBe('Hola mundo');
  expect(sessionText('Hola <environment_context><cwd>/tmp')).toBe('Hola');
  expect(sessionText('<jarvis_room_instructions>contenido interno')).toBeNull();
  expect(sessionText('[jarvis attachments] The core staged these user-provided files')).toBeNull();
  expect(sessionText('<pasted_content id="7c03"> Quiero conectar esta sesión a mi sala')).toBeNull();
  expect(sessionText('<pasted_content id="a"> Arregla el servidor</pasted_content>')).toBe('Arregla el servidor');
  expect(sessionText('Pregunta normal')).toBe('Pregunta normal');
});

it('recupera la última pregunta real y descarta notas y comandos', () => {
  const item = (role: TranscriptMessage['role'], text: string, kind: TranscriptMessage['kind'] = 'text'): TranscriptMessage => ({ role, text, kind, at: null, label: null, provenance: 'remote-transcript' });
  expect(latestSessionText([item('user', 'Primera pregunta'), item('user', 'Última pregunta'), item('assistant', 'Respuesta'), item('user', '<environment_context>interno'), item('user', '/model', 'command')])).toBe('Última pregunta');
  expect(latestSessionText([item('user', '<environment_context>interno'), item('assistant', 'Respuesta')])).toBe('Respuesta');
});
