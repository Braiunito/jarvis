/**
 * Preguntar aparte (`/btw`): una duda sobre lo que se está haciendo, sin parar al agente ni dejarla
 * en la conversación. Se abre desde los atajos, con Ctrl+; o escribiendo `/btw …`.
 */
import { useEffect, useState, type JSX } from 'react';
import { get, post } from '../api/client.js';
import { Markdown } from './markdown.jsx';
import { Sheet } from './sheet.jsx';
import { isSubmitKey } from './submit-key.js';

type Result = { status: 'running' | 'completed' | 'failed'; answer?: string; error?: string; limited: boolean };

const EVENT = 'jarvis:btw';

/** Lo que más se quiere saber al volver a una conversación, a un toque. */
const QUICK = [
  ['Ponme al día', 'Ponme al día en pocas líneas: qué se pidió, qué está hecho y por dónde va.'],
  ['¿Qué falta?', '¿Qué queda pendiente o sin comprobar? Dímelo en una lista corta, empezando por lo más importante.'],
  ['¿Qué cambió?', '¿Qué ficheros o partes se han cambiado y para qué? Una línea por cada una.'],
] as const;

/** Abre la pregunta aparte de una conversación. Devuelve `false` si ya hay una en curso. */
export const askAside = (workspaceId: string, question = ''): boolean =>
  window.dispatchEvent(new CustomEvent(EVENT, { cancelable: true, detail: { workspaceId, question } }));

export function SideQuestion({ workspaceId, model }: { workspaceId: string; model: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [job, setJob] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [sending, setSending] = useState(false);
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/side-questions`;
  const busy = sending || result?.status === 'running';

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key === ';') { event.preventDefault(); setOpen((value) => !value); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!job) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    const poll = async (): Promise<void> => {
      try {
        const next = await get<Result>(`${base}/${encodeURIComponent(job)}`);
        if (cancelled) return;
        setResult(next);
        if (next.status === 'running') timer = window.setTimeout(() => void poll(), 1200);
      } catch (error) {
        if (!cancelled) setResult({ status: 'failed', error: error instanceof Error ? error.message : 'No se pudo consultar la respuesta.', limited: false });
      }
    };
    void poll();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [base, job]);

  async function ask(override?: string): Promise<void> {
    const text = (override ?? question).trim();
    if (!text || busy) return;
    setSending(true); setResult(null); setJob(null); setSubmitted(QUICK.find(([, asked]) => asked === text)?.[0] ?? text);
    try {
      const created = await post<{ id: string }>(base, { question: text, ...(model ? { model } : {}) });
      setResult({ status: 'running', limited: false }); setJob(created.id); setQuestion('');
    } catch (error) {
      setResult({ status: 'failed', error: error instanceof Error ? error.message : 'No se pudo enviar la pregunta.', limited: false });
    } finally { setSending(false); }
  }

  useEffect(() => {
    const onCommand = (event: Event): void => {
      const detail = (event as CustomEvent<{ workspaceId: string; question: string }>).detail;
      if (detail?.workspaceId !== workspaceId) return;
      setOpen(true);
      if (busy) { event.preventDefault(); return; }
      if (!detail.question.trim()) return;
      setQuestion(detail.question);
      void ask(detail.question);
    };
    window.addEventListener(EVENT, onCommand);
    return () => window.removeEventListener(EVENT, onCommand);
  });

  return (
    <Sheet open={open} onClose={() => setOpen(false)} title="Preguntar aparte" description="Contesta con lo que sabe de esta conversación. No interrumpe al agente ni se queda en el hilo."
      footer={<button type="button" className="btn primary" disabled={!question.trim() || busy} onClick={() => void ask()}>{busy ? 'Consultando…' : 'Preguntar'}</button>}>
      {submitted && result ? (
        <div className="aside-result" aria-live="polite">
          <p className="aside-question">{submitted}</p>
          {result.status === 'running' ? <p className="muted">Consultando…</p>
            : result.status === 'failed' ? <p className="notice danger" role="alert">{result.error}</p>
              : <><Markdown source={result.answer ?? ''} />{result.limited ? <p className="tiny faint">Se usó una parte del contexto disponible.</p> : null}</>}
        </div>
      ) : null}
      <div className="chip-wrap" role="group" aria-label="Preguntas rápidas">
        {QUICK.map(([label, asked]) => <button key={label} type="button" className="chip-btn" disabled={busy} onClick={() => void ask(asked)}>{label}</button>)}
      </div>
      <textarea className="textarea" aria-label="Tu pregunta aparte" maxLength={4000} value={question} data-autofocus placeholder="¿Qué quieres saber?"
        onChange={(event) => setQuestion(event.target.value)}
        onKeyDown={(event) => { if (isSubmitKey(event)) { event.preventDefault(); void ask(); } }} />
    </Sheet>
  );
}
