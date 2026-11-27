import { useEffect, useRef, useState, type JSX } from 'react';
import { get, post } from '../api/client.js';
import { Markdown } from './markdown.jsx';
import { ACTION_ICON, Glyph } from './icons.jsx';

type Result = { status: 'running' | 'completed' | 'failed'; answer?: string; error?: string; limited: boolean };

export function SideQuestion({ workspaceId, model }: { workspaceId: string; model: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [job, setJob] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/side-questions`;

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key === ';') { event.preventDefault(); setOpen((value) => !value); }
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { if (open) field.current?.focus(); }, [open]);
  useEffect(() => {
    if (!job) return;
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
    if (!text || sending || result?.status === 'running') return;
    setSending(true); setResult(null); setJob(null); setSubmitted(text);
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
      if (sending || result?.status === 'running') { event.preventDefault(); setOpen(true); return; }
      setOpen(true); setQuestion(detail.question);
      if (detail.question.trim()) void ask(detail.question);
    };
    window.addEventListener('jarvis:btw', onCommand);
    return () => window.removeEventListener('jarvis:btw', onCommand);
  });

  return <>
    <button type="button" className="btn small side-question-trigger" onClick={() => setOpen(!open)} aria-expanded={open} title="Pregunta lateral (Ctrl + ;)" aria-label="Pregunta lateral"><Glyph icon={ACTION_ICON.info} size={15} /> <span>/btw</span></button>
    {open ? <section className="side-question" aria-label="Pregunta lateral">
      <div className="side-question-head"><div><strong>Pregunta lateral</strong><p>Consulta el contexto sin interrumpir el chat principal.</p></div><button type="button" className="btn small ghost" aria-label="Cerrar pregunta lateral" onClick={() => setOpen(false)}><Glyph icon={ACTION_ICON.reject} size={16} /></button></div>
      {submitted && result ? <div className="side-question-result" aria-live="polite"><strong>{submitted}</strong>{result.status === 'running' ? <p>Consultando…</p> : result.status === 'failed' ? <p role="alert">{result.error}</p> : <><Markdown source={result.answer ?? ''} />{result.limited ? <p className="tiny muted">Se usó una parte del contexto disponible.</p> : null}</>}</div> : null}
      <label className="visually-hidden" htmlFor="side-question-field">Tu pregunta lateral</label>
      <textarea id="side-question-field" ref={field} className="canvas-editor side-question-field" maxLength={4000} value={question} placeholder="Pregunta algo sobre este trabajo…" onChange={(event) => setQuestion(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void ask(); } }} />
      <div className="side-question-actions"><span className="tiny muted">No se añade al historial principal.</span><button type="button" className="btn primary small" disabled={!question.trim() || sending || result?.status === 'running'} onClick={() => void ask()}>{sending || result?.status === 'running' ? 'Consultando…' : 'Preguntar'}</button></div>
    </section> : null}
  </>;
}
