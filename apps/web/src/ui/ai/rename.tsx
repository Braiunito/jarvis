/**
 * Renombrar con IA lo que se ve en una lista: las sesiones en su pantalla, los trabajos en la suya.
 *
 * Actúa sobre lo que dejan ver el filtro y el buscador, y no sobre las dos listas a la vez: así «lo que
 * veo» y «lo que cambia» son siempre lo mismo. Se enseña el antes y el después, y se puede deshacer.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { AI_NAMES_MAX, type AiNamesRequest } from '@jarvis/contracts/ai';
import { useAi, useAiTask, useSaveAiSettings } from '../../api/ai.js';
import { Choices } from '../choices.jsx';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { AI_NAME } from '../labels.js';
import { sessionText } from '../session-text.js';
import { catchFocus, Sheet } from '../sheet.jsx';
import { EngineChoice } from './engine-choice.jsx';

/** Lo que se ve en la lista. `named`: quién le puso el nombre, si no es el que trajo. */
export interface Nameable { ref: NonNullable<AiNamesRequest['sessions']>[number] | string; named: 'user' | 'ai' | undefined }

const WORDS = {
  sessions: { one: 'sesión', many: 'sesiones', title: 'Renombrar sesiones' },
  runs: { one: 'trabajo', many: 'trabajos', title: 'Renombrar trabajos' },
} as const;

export function RenameButton({ kind, items, compact = false }: { kind: keyof typeof WORDS; items: Nameable[]; compact?: boolean }): JSX.Element {
  const [open, setOpen] = useState(false);
  const { running } = useAiTask(`names:${kind}`);
  const label = running ? 'Renombrando…' : WORDS[kind].title;
  return <>
    <button type="button" className={compact ? 'icon-btn' : 'btn small ghost phone-icon'} aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Glyph icon={running ? ACTION_ICON.timer : ACTION_ICON.aiWrite} size={18} />{compact ? null : <span>{running ? 'Renombrando…' : 'Renombrar'}</span>}
    </button>
    <RenameSheet kind={kind} items={items} open={open} onClose={() => setOpen(false)} />
  </>;
}

function RenameSheet({ kind, items, open, onClose }: { kind: keyof typeof WORDS; items: Nameable[]; open: boolean; onClose: () => void }): JSX.Element {
  const words = WORDS[kind];
  const count = (n: number): string => `${n} ${n === 1 ? words.one : words.many}`;
  const task = useAiTask(`names:${kind}`);
  const ai = useAi(open);
  const save = useSaveAiSettings();
  const [scope, setScope] = useState<'missing' | 'all' | null>(null);

  const yours = items.filter((item) => item.named === 'user').length;
  const all = items.filter((item) => item.named !== 'user');
  const missing = all.filter((item) => !item.named);
  const picked = scope ?? (missing.length ? 'missing' : 'all');
  const targets = (picked === 'missing' ? missing : all).slice(0, AI_NAMES_MAX);

  const names = task.job?.names;
  const done = !task.running && names && !task.error;
  const start = (): void => {
    const refs = targets.map((item) => item.ref);
    task.start('names', { engine: ai.data?.settings.engine ?? 'auto', [kind]: refs });
  };
  const close = (): void => { onClose(); if (!task.running) { task.clear(); setScope(null); } };

  const footer = task.running ? <button type="button" className="btn" onClick={close}>Seguir con otra cosa</button>
    : done ? <>
      {names.changes.length && !names.undone ? <button type="button" className="btn" onClick={task.undo}><Glyph icon={ACTION_ICON.undo} />Deshacer</button> : null}
      <button key="done" ref={catchFocus} type="button" className="btn primary" onClick={close}>Listo</button>
    </> : <button type="button" className="btn primary" disabled={!targets.length} onClick={start}><Glyph icon={ACTION_ICON.aiWrite} />Renombrar {count(targets.length)}</button>;

  return (
    <Sheet open={open} onClose={close} title={words.title} footer={footer}
      description={done || task.running ? undefined : 'Un nombre corto que diga de qué iba, para reconocerlo de un vistazo.'}>
      {task.error ? <p className="notice danger" role="alert">{task.error}</p> : null}
      {task.running ? (
        <div className="ai-progress" role="status">
          <progress value={task.job?.total ? task.job.done : undefined} max={task.job?.total || undefined} aria-label="Cuántas van" />
          <p>{task.job?.total ? `${task.job.done} de ${task.job.total}` : 'Reuniendo lo que se pidió'}{task.job?.engine ? `, con ${AI_NAME[task.job.engine]}` : ''}…</p>
          <p className="muted">Puedes cerrar esto: sigue solo y la lista se pone al día al terminar.</p>
        </div>
      ) : done ? <>
        <p role="status">{names.undone ? 'Deshecho. Todo se llama como antes.'
          : names.changes.length ? `${count(names.changes.length)} con nombre nuevo${task.job?.engine ? `, con ${AI_NAME[task.job.engine]}` : ''}.` : 'No ha cambiado ningún nombre.'}
        {!names.undone && names.skipped ? ` ${count(names.skipped)} sin cambios: no había de dónde sacar un nombre mejor.` : ''}</p>
        {names.undone ? null : <ul className="ai-changes">
          {names.changes.map((change) => <li key={change.key}><strong>{change.after}</strong><span className="truncate">{sessionText(change.before) ?? 'Sin nombre'}</span></li>)}
        </ul>}
      </> : <>
        <Choices legend="Cuáles" hideLegend value={picked} onChange={setScope} options={[
          { value: 'missing', label: `Sin nombre propio: ${missing.length}`, help: kind === 'runs' ? 'Se llaman como lo que pediste.' : 'Se llaman como su primer mensaje o su identificador.', disabled: !missing.length },
          { value: 'all', label: `Todo lo que se ve en la lista: ${all.length}`, help: `También lo que ya nombró la IA.${yours ? ` ${yours === 1 ? 'El que escribiste tú no se toca.' : `Los ${yours} que escribiste tú no se tocan.`}` : ''}`, disabled: !all.length },
        ]} />
        {(picked === 'missing' ? missing : all).length > AI_NAMES_MAX ? <p className="field-help">De una vez, las {AI_NAMES_MAX} más recientes.</p> : null}
        <EngineChoice />
        <label className="check-line"><input type="checkbox" checked={ai.data?.settings.autoNames ?? false} disabled={!ai.data} onChange={(event) => save.mutate({ autoNames: event.target.checked })} />Poner nombre solo a lo que vaya terminando</label>
        <p className="field-help">Usa tu suscripción abierta en {ai.data?.host ?? 'el bastión'}. No crea ninguna sesión ni ningún trabajo.</p>
      </>}
    </Sheet>
  );
}
