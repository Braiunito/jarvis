import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { get, post } from '../../api/client.js';
import { hasChanges, lineDiff } from './line-diff.js';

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

export function SharedDoc({ roomId, doc, label, hint, serverText, serverVersion, disabled, maxLength, onSave, children }: {
  roomId: string; doc: 'rules' | 'context'; label: string; hint: string; serverText: string; serverVersion: number; disabled: boolean; maxLength: number;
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
  const keep = (): void => { setBaseText(serverText); setBaseVersion(serverVersion); setComparing(false); setError(''); };

  return <div className="machine-doc" data-doc={doc}>
    <p className="machine-muted">{hint}</p>
    {outdated && <div role="alert" className="notice machine-doc-outdated">
      <strong>El documento cambió a la versión {serverVersion} mientras lo editabas.</strong>{' '}
      <span>Tu borrador está escrito sobre la versión {baseVersion}: no se guardará hasta que lo compares.</span>
      <div className="machine-actions">
        <button type="button" className="btn small" onClick={() => { setComparing(true); setReviewed(true); }}>Comparar cambios</button>
        <button type="button" className="btn small" disabled={!reviewed} title={reviewed ? undefined : 'Compara primero los cambios'} onClick={keep}>Conservar mi borrador sobre la v{serverVersion}</button>
        <button type="button" className="btn small ghost" onClick={discard}>Descartar mi borrador</button>
      </div>
    </div>}
    <textarea className="input" aria-label={label} value={text} onChange={(event) => setText(event.target.value)} maxLength={maxLength} disabled={disabled} />
    {children}
    {error && <p role="alert" className="notice danger">{error}</p>}
    <div className="machine-actions">
      <button type="button" className="btn small" disabled={disabled || saving || !dirty || outdated} onClick={save}>{saving ? 'Guardando…' : `Guardar ${doc === 'rules' ? 'reglas' : 'contexto'}`}</button>
      {dirty && !outdated && <button type="button" className="btn small ghost" onClick={() => setComparing((value) => !value)} aria-pressed={comparing}>Comparar cambios</button>}
      {dirty && <button type="button" className="btn small ghost" onClick={discard}>Descartar borrador</button>}
      <span className="machine-muted" aria-live="polite">{dirty ? 'Borrador sin guardar' : 'Al día'} · v{serverVersion}</span>
    </div>
    {comparing && <DiffView lines={diff} caption={`Versión ${serverVersion} del servidor → tu borrador`} />}
  </div>;
}

export function DiffView({ lines, caption }: { lines: ReturnType<typeof lineDiff>; caption: string }): JSX.Element {
  if (!hasChanges(lines)) return <p className="machine-muted" role="status">{caption}: sin diferencias.</p>;
  // Sólo lo que cambia y una línea de contexto; los signos hacen legible el cambio sin depender del color.
  const changed = (index: number): boolean => lines[index] !== undefined && lines[index]!.kind !== 'same';
  const shown = lines.map((line, index) => ({ line, index })).filter(({ index }) => changed(index) || changed(index - 1) || changed(index + 1));
  return <figure className="machine-diff"><figcaption>{caption}</figcaption>
    <pre aria-label="Diferencias">{shown.map(({ line, index }) => <span key={index} className={`machine-diff-${line.kind}`}>{line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '− ' : '  '}{line.text}{'\n'}</span>)}</pre></figure>;
}

type Version = { version: number; content: string | null; author: string; author_name?: string | null; kind: string; created_at: string };
/** El historial de un documento y su reversión, que es una versión nueva y no reescribe nada. */
export function DocHistory({ roomId, doc, currentVersion, disabled, onReverted }: { roomId: string; doc: 'rules' | 'context'; currentVersion: number; disabled: boolean; onReverted: () => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    void get<{ versions: Version[] }>(`/api/machine-room/${encodeURIComponent(roomId)}/docs/${doc}/history`).then((r) => { if (!cancelled) setVersions(r.versions); }).catch(() => { if (!cancelled) setError('No se pudo leer el historial.'); });
    return () => { cancelled = true; };
  }, [open, roomId, doc, currentVersion]);
  const who = (v: Version): string => (v.author === 'user' ? 'operador' : v.kind === 'consensus' ? 'acuerdo de agentes' : v.author === 'system' ? 'versión inicial' : v.author_name ?? 'agente');
  return <details className="machine-history" onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>Historial de versiones</summary>
    {error && <p role="alert" className="notice danger">{error}</p>}
    <ol className="machine-versions">{versions.map((v) => <li key={v.version}>
      <strong>v{v.version}</strong> · {who(v)} · <time dateTime={v.created_at}>{new Date(v.created_at).toLocaleString()}</time>
      {v.content === null ? <em> · contenido eliminado</em> : v.version !== currentVersion && !disabled && <button type="button" className="btn small ghost" onClick={() => {
        if (!window.confirm(`¿Volver al contenido de la versión ${v.version}? Se creará una versión nueva.`)) return;
        void post(`/api/machine-room/${encodeURIComponent(roomId)}/docs/${doc}/revert`, { to_version: v.version, expected_version: currentVersion }).then(onReverted).catch(() => setError('No se pudo revertir: el documento cambió.'));
      }}>Restaurar</button>}
    </li>)}</ol>
  </details>;
}
