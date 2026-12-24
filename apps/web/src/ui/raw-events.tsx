/**
 * El registro de un trabajo tal y como llegó, para cuando hay que depurar.
 *
 * El recorrido ya cuenta lo que pasó; esto es lo de debajo: cada evento con su número, su hora y su
 * JSON entero a un toque. El número (`seq`) es la identidad durable de un evento, así que tiene que
 * poder citarse.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { JsonView } from 'react-json-view-lite';
import type { RunEvent } from '@jarvis/contracts';
import { useCopy } from './bits.jsx';
import { ACTION_ICON, Glyph } from './icons.jsx';
import { EVENT_KIND } from './labels.js';
import { Sheet } from './sheet.jsx';

const PAGE = 80;

/** Los colores son los nuestros: no se importa el CSS de la librería. */
const JSON_STYLES = {
  container: 'jsonview',
  basicChildStyle: 'json-row',
  label: 'json-label',
  clickableLabel: 'json-label clickable',
  nullValue: 'json-null',
  undefinedValue: 'json-null',
  numberValue: 'json-number',
  stringValue: 'json-string',
  booleanValue: 'json-bool',
  otherValue: 'json-other',
  punctuation: 'json-punct',
  expandIcon: 'json-toggle expand',
  collapseIcon: 'json-toggle collapse',
  collapsedContent: 'json-collapsed',
  childFieldsContainer: 'json-children',
  ariaLables: { collapseJson: 'plegar', expandJson: 'desplegar' },
  stringifyStringValues: false,
};

/** Un vistazo a lo que trae: el primer texto que tenga, o los nombres de sus campos. */
export function glimpse(event: RunEvent): string {
  const payload = event.payload as Record<string, unknown>;
  const tool = payload['tool'] as Record<string, unknown> | undefined;
  const text = [payload['text'], payload['message'], payload['note'], tool?.['name'], payload['to'], payload['model'], payload['reason']]
    .find((value) => typeof value === 'string' && value.trim() !== '') as string | undefined;
  return (text ?? Object.keys(payload).join(', ')).replace(/\s+/g, ' ').slice(0, 160);
}

export function RawEvents({ events }: { events: RunEvent[] }): JSX.Element {
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<RunEvent | null>(null);
  const [copied, copy] = useCopy();
  return <>
    <ol className="raw-events">
      {events.slice(0, shown).map((event) => (
        <li key={event.seq}>
          <button type="button" onClick={() => setOpen(event)} aria-label={`Evento ${event.seq}, ${EVENT_KIND[event.type] ?? event.type}: ver en crudo`}>
            <span className="num faint">{event.seq}</span>
            <span className="raw-kind">{EVENT_KIND[event.type] ?? event.type}</span>
            <span className="truncate faint">{glimpse(event)}</span>
            <time className="num faint">{new Date(event.at).toLocaleTimeString('es-ES')}</time>
          </button>
        </li>
      ))}
    </ol>
    {events.length > shown ? <button type="button" className="steps-more" onClick={() => setShown(shown + PAGE * 3)}>{events.length - shown} eventos más</button> : null}
    <Sheet open={open !== null} onClose={() => setOpen(null)} className="wide" title={open ? `Evento ${open.seq}` : ''}
      description={open ? `${EVENT_KIND[open.type] ?? open.type}, ${new Date(open.at).toLocaleString('es-ES')}` : undefined}
      actions={<button type="button" className="btn small ghost" onClick={() => copy(JSON.stringify(open?.payload ?? null, null, 2))}>
        <Glyph icon={copied ? ACTION_ICON.approve : ACTION_ICON.copy} size={15} />{copied ? 'Copiado' : 'Copiar'}</button>}>
      {open ? <div className="json-box" tabIndex={0} role="region" aria-label="JSON del evento"><JsonView data={open.payload as object} style={JSON_STYLES} shouldExpandNode={(level) => level < 2} /></div> : null}
    </Sheet>
  </>;
}
