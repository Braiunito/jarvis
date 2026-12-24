import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { get, post, put } from '../../api/client.js';
import { askConfirm } from '../sheet.jsx';
import { fullTime, roomError } from './format.js';
import { hasChanges, lineDiff } from './line-diff.js';
import { Problem } from './problem.jsx';
import type { Room } from './types.js';

/**
 * Un documento compartido de la sala (reglas generales o contexto temporal) con un editor que no pisa a nadie.
 *
 * - Si el editor está limpio, contenido y versión se actualizan juntos cuando cambian en el servidor.
 * - Si hay un borrador, se conserva; el cambio ajeno se avisa y se puede comparar.
 * - Un texto escrito sobre una versión vieja no se guarda contra la nueva: primero se compara y se
 *   elige explícitamente conservar el borrador sobre la versión vigente o descartarlo.
 * - Los borradores son de cada sala y documento, y sobreviven a cambiar de sala dentro de la sesión.
 */
type Saved = { text: string; baseText: string; baseVersion: number };
const drafts = new Map<string, Saved>();
export const clearRoomDrafts = (): void => drafts.clear();

export function SharedDoc({ roomId, doc, label, placeholder, serverText, serverVersion, disabled, maxLength, onSave, children }: {
  roomId: string; doc: 'rules' | 'context'; label: string; placeholder: string; serverText: string; serverVersion: number; disabled: boolean; maxLength: number;
  onSave: (text: string, baseVersion: number) => Promise<void>; children?: ReactNode;
}): JSX.Element {
  const key = `${roomId}:${doc}`;
  const restored = drafts.get(key);
  const [text, setText] = useState(restored?.text ?? serverText);
  const [baseText, setBaseText] = useState(restored?.baseText ?? serverText);
  const [baseVersion, setBaseVersion] = useState(restored?.baseVersion ?? serverVersion);
  const [comparing, setComparing] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = text !== baseText;
  const outdated = serverVersion !== baseVersion;
  const latest = useRef({ roomId, serverVersion });
  latest.current = { roomId, serverVersion };

  useEffect(() => {
    // Llegó el documento del servidor. Con el editor limpio se actualiza todo junto; con un borrador, sólo se avisa.
    if (!dirty && (serverVersion !== baseVersion || serverText !== baseText)) { setText(serverText); setBaseText(serverText); setBaseVersion(serverVersion); }
  }, [serverVersion, serverText, dirty, baseVersion, baseText]);
  useEffect(() => {
    if (dirty) drafts.set(key, { text, baseText, baseVersion }); else drafts.delete(key);
  }, [key, text, baseText, baseVersion, dirty]);
  useEffect(() => { if (!outdated) { setReviewed(false); } }, [outdated]);

  const diff = lineDiff(serverText, text);
  const save = (): void => {
    if (saving || !dirty || outdated || disabled) return;
    setSaving(true); setError('');
    const savedFor = roomId;
    void onSave(text, baseVersion).then(() => {
      if (latest.current.roomId !== savedFor) return;
      setBaseText(text); setBaseVersion(baseVersion + 1);
    }).catch((e: unknown) => { if (latest.current.roomId === savedFor) setError(e instanceof Error ? e.message : 'No se pudo guardar.'); }).finally(() => setSaving(false));
  };
  const discard = (): void => { setText(serverText); setBaseText(serverText); setBaseVersion(serverVersion); setComparing(false); setError(''); };
  const askDiscard = async (): Promise<void> => { if (await askConfirm({ title: '¿Descartar lo que escribiste?', body: <p>Vuelve a quedar la versión {serverVersion}.</p>, confirm: 'Descartar', cancel: 'Seguir editando', danger: true })) discard(); };
  const keep = (): void => { setBaseText(serverText); setBaseVersion(serverVersion); setComparing(false); setError(''); };

  return <div className="stack room-doc" data-doc={doc}>
    {outdated ? <div role="alert" className="notice warn room-outdated"><div className="stack">
      <p><strong>Cambió a la versión {serverVersion} mientras lo editabas.</strong> Tu borrador parte de la {baseVersion}: compáralo antes de guardarlo.</p>
      <div className="row">
        <button type="button" className="btn small" onClick={() => { setComparing(true); setReviewed(true); }}>Comparar cambios</button>
        <button type="button" className="btn small" disabled={!reviewed} title={reviewed ? undefined : 'Compara primero los cambios'} onClick={keep}>Conservar mi borrador sobre la {serverVersion}</button>
        <button type="button" className="btn small ghost" onClick={discard}>Descartar mi borrador</button>
      </div></div>
    </div> : null}
    <textarea className="textarea room-doc-text" aria-label={label} value={text} onChange={(event) => setText(event.target.value)} maxLength={maxLength} disabled={disabled} placeholder={disabled ? '' : placeholder} />
    {children}
    <Problem text={error} />
    <div className="row">
      <button type="button" className="btn primary" disabled={disabled || saving || !dirty || outdated} onClick={save}>{saving ? 'Guardando…' : `Guardar ${doc === 'rules' ? 'las reglas' : 'el contexto'}`}</button>
      {dirty && !outdated ? <button type="button" className="btn" onClick={() => setComparing((value) => !value)} aria-pressed={comparing}>Comparar cambios</button> : null}
      {dirty ? <button type="button" className="btn ghost" onClick={() => void askDiscard()}>Descartar</button> : null}
      <span className="row-meta" aria-live="polite">{dirty ? 'Borrador sin guardar' : `Al día, versión ${serverVersion}`}</span>
    </div>
    {comparing ? <DiffView lines={diff} caption={`De la versión ${serverVersion} a tu borrador`} /> : null}
  </div>;
}

export function DiffView({ lines, caption }: { lines: ReturnType<typeof lineDiff>; caption: string }): JSX.Element {
  if (!hasChanges(lines)) return <p className="muted" role="status">{caption}: sin diferencias.</p>;
  // Sólo lo que cambia y una línea de contexto; los signos hacen legible el cambio sin depender del color.
  const changed = (index: number): boolean => lines[index] !== undefined && lines[index]!.kind !== 'same';
  const shown = lines.map((line, index) => ({ line, index })).filter(({ index }) => changed(index) || changed(index - 1) || changed(index + 1));
  return <figure className="room-compare"><figcaption className="field-label">{caption}</figcaption>
    <pre className="room-diff" aria-label="Diferencias">{shown.map(({ line, index }) => <span key={index} className={line.kind}>{line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '− ' : '  '}{line.text}{'\n'}</span>)}</pre></figure>;
}

type Version = { version: number; content: string | null; author: string; author_name?: string | null; kind: string; created_at: string };
const who = (version: Version): string => (version.author === 'user' ? 'Tú' : version.kind === 'consensus' ? 'Por acuerdo de los agentes' : version.author === 'system' ? 'Versión inicial' : version.author_name ?? 'Un agente');

/** El historial de un documento. Volver a una versión crea otra nueva: no se reescribe nada. */
export function DocHistory({ roomId, doc, currentVersion, disabled, onReverted }: { roomId: string; doc: 'rules' | 'context'; currentVersion: number; disabled: boolean; onReverted: () => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    void get<{ versions: Version[] }>(`/api/machine-room/${encodeURIComponent(roomId)}/docs/${doc}/history`).then((r) => { if (!cancelled) { setVersions(r.versions); setError(''); } }, () => { if (!cancelled) setError('No se pudo leer el historial.'); });
    return () => { cancelled = true; };
  }, [open, roomId, doc, currentVersion]);
  const revert = async (version: Version): Promise<void> => {
    if (!await askConfirm({ title: `¿Volver a la versión ${version.version}?`, body: <p>Se crea una versión nueva con ese contenido. Las demás siguen en el historial.</p>, confirm: 'Volver a esa versión' })) return;
    try { await post(`/api/machine-room/${encodeURIComponent(roomId)}/docs/${doc}/revert`, { to_version: version.version, expected_version: currentVersion }); onReverted(); } catch { setError('No se pudo volver: el documento cambió mientras tanto.'); }
  };
  return <details className="room-history" onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>Versiones anteriores</summary>
    <Problem text={error} />
    {versions === null ? (error ? null : <p className="muted">Leyendo…</p>) : <ol className="lines">{versions.map((version) => <li key={version.version} className="line">
      <span className="line-text"><strong>Versión {version.version}{version.version === currentVersion ? <span className="faint">, la de ahora</span> : null}</strong><small>{who(version)}, <time dateTime={version.created_at}>{fullTime(version.created_at)}</time>{version.content === null ? '. Contenido eliminado' : ''}</small></span>
      {version.content === null || version.version === currentVersion || disabled ? null : <button type="button" className="btn small" onClick={() => void revert(version)}>Restaurar</button>}
    </li>)}</ol>}
  </details>;
}

type Reach = { affected: number; rooms: Array<{ id: string; name: string; diverged: boolean }> };

/** Las reglas generales con su alcance explícito: esta sala, o todas las abiertas; la plantilla, aparte. */
export function RulesEditor({ room, onSaved }: { room: Room; onSaved: () => void }): JSX.Element {
  const [scope, setScope] = useState<'room' | 'all_open'>('room');
  const [template, setTemplate] = useState(false);
  const [reach, setReach] = useState<Reach | null>(null);
  const [failed, setFailed] = useState(false);
  const closed = Boolean(room.closed_at);
  useEffect(() => {
    if (scope !== 'all_open') { setReach(null); return undefined; }
    let cancelled = false;
    void get<Reach>(`/api/machine-room/${encodeURIComponent(room.id)}/rules/scope`).then((r) => { if (!cancelled) { setReach(r); setFailed(false); } }, () => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [scope, room.id, room.rules_doc_version]);
  const diverged = reach?.rooms?.filter((other) => other.diverged && other.id !== room.id) ?? [];
  const names = `${diverged.slice(0, 3).map((other) => other.name || other.id.slice(0, 8)).join(', ')}${diverged.length > 3 ? '…' : ''}`;
  return <SharedDoc roomId={room.id} doc="rules" label="Reglas generales" placeholder="Lo que todas las máquinas deben cumplir" serverText={room.rules} serverVersion={room.rules_doc_version ?? 1} disabled={closed} maxLength={16000}
    onSave={async (text, base) => {
      if (scope === 'all_open' && !await askConfirm({ title: '¿Cambiar las reglas de todas las salas abiertas?', confirm: 'Guardar en todas', danger: diverged.length > 0,
        body: <p>Se aplican a {reach?.affected ?? 'todas las'} salas abiertas{diverged.length ? `. ${diverged.length === 1 ? 'Una tiene reglas distintas y se sobrescribe' : `${diverged.length} tienen reglas distintas y se sobrescriben`}: ${names}` : ''}. Las cerradas no se tocan.</p> })) throw new Error('No se guardó nada.');
      try { await put(`/api/machine-room/${encodeURIComponent(room.id)}/rules`, { rules: text, scope, update_template: template, expected_version: base }); onSaved(); }
      catch (e) { throw new Error(roomError('No se pudieron guardar las reglas', e)); }
    }}>
    {closed ? null : <fieldset className="room-scope"><legend className="field-label">Al guardar, valen para</legend>
      <label className="check-line"><input type="radio" name="rules-scope" checked={scope === 'room'} onChange={() => setScope('room')} />Esta sala</label>
      <label className="check-line"><input type="radio" name="rules-scope" checked={scope === 'all_open'} onChange={() => setScope('all_open')} />Todas las salas abiertas{reach ? ` (${reach.affected})` : ''}</label>
      {scope === 'all_open' ? <p className="field-help" role="status">{failed ? 'No se pudo calcular a qué salas alcanza.' : !reach ? 'Calculando a cuáles alcanza…' : diverged.length ? `${diverged.length === 1 ? 'Una sala tiene' : `${diverged.length} salas tienen`} reglas distintas y se sobrescribirían: ${names}.` : 'Ninguna otra tiene reglas distintas.'}</p> : null}
      <label className="check-line"><input type="checkbox" checked={template} onChange={(event) => setTemplate(event.target.checked)} />Usarlas también en las salas nuevas</label>
    </fieldset>}
  </SharedDoc>;
}
