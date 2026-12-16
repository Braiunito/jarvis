import type { TranscriptMessage } from '@jarvis/contracts';
import { parsePrompt } from './turns.js';
import { stripForkPreview } from './fork-metadata.js';

/** Index previews can end in the middle of an injected block. Never display that partial block. */
export function sessionText(value: string | null | undefined): string | null {
  let text = stripForkPreview(value ?? '');
  if (/^\s*\[jarvis attachments\]/i.test(text)) return null;
  // Pasted blocks can contain an ordinary question or the room installation boilerplate.
  // Previews can end before the closing tag; never expose the wrapper as a title.
  text = text.replace(/^\s*<pasted[_-]content\b[^>]*>\s*/i, '').replace(/<\/pasted[_-]content>\s*$/i, '');
  if (/^\s*<pasted[_-]content\b/i.test(text) || /^\s*quiero conectar esta sesi[oó]n a mi sala(?: de m[aá]quinas)?\b/i.test(text)) return null;
  text = parsePrompt(text).text;
  text = text.replace(/<(environment_context|jarvis_canvas_instructions|jarvis_room_instructions)\b[^>]*>[\s\S]*$/i, '');
  text = text.replace(/<\/?(?:environment_context|jarvis_canvas_instructions|jarvis_room_instructions)(?:\s[^>]*)?[^>]*$/i, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text || /^(?:<environment(?:_context)?|<jarvis_(?:canvas|room)|\[jarvis attachments\]|<command-|<local-command|Caveat:|\[Request interrupted)/i.test(text)) return null;
  return text;
}

/** Prefer the most recent actual question, falling back to an assistant response. */
export function latestSessionText(messages: TranscriptMessage[]): string | null {
  for (const role of ['user', 'assistant'] as const) {
    for (const message of [...messages].reverse()) {
      if (message.role !== role || message.kind !== 'text') continue;
      const text = sessionText(message.text);
      if (text) return text;
    }
  }
  return null;
}
