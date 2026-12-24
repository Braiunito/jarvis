/**
 * Pedirle a Jarvis que saque algo de unos chats. Se eligen los chats, desde cuándo y qué se busca; la
 * respuesta se queda aquí, con lo que se leyó para darla, y no se guarda en ningún sitio.
 */
import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import type { WhatsappAccount, WhatsappChat, WhatsappExtractRequest, WhatsappReading } from '@jarvis/contracts';
import { WHATSAPP_EXTRACT_CHATS_MAX, WHATSAPP_INSTRUCTION_MAX } from '@jarvis/contracts/whatsapp';
import { useAi, useAiTask } from '../../api/ai.js';
import { extractPath, timeZone, useWhatsappChats } from '../../api/whatsapp.js';
import { EngineChoice } from '../ai/engine-choice.jsx';
import { CopyButton, ErrorNote } from '../bits.jsx';
import { ChipChoices } from '../choices.jsx';
import { ACTION_ICON, Glyph, WHATSAPP_ICON } from '../icons.jsx';
import { AI_NAME } from '../labels.js';
import { Markdown } from '../markdown.jsx';
import { catchFocus, Sheet } from '../sheet.jsx';
import { isSubmitKey } from '../submit-key.js';

const SPANS = { day: 1, week: 7, month: 31, all: 0 } as const;
type Span = keyof typeof SPANS;
const IDEAS = ['Resume lo importante y lo que quedó pendiente', 'Qué se acordó, quién lo dijo y para cuándo', 'Todos los importes y fechas que se mencionan', 'Direcciones, teléfonos y datos de contacto'];
const date = (iso: string): string => new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });

export function ExtractSheet({ account, open, onClose, initial }: { account: WhatsappAccount; open: boolean; onClose: () => void; initial: WhatsappChat | null }): JSX.Element {
  const task = useAiTask(`whatsapp:${account.id}`);
  const ai = useAi(open);
  const [chats, setChats] = useState<WhatsappChat[]>([]);
  const [instruction, setInstruction] = useState('');
  const [span, setSpan] = useState<Span>('month');
  const [documents, setDocuments] = useState(true);
  // Al abrirla desde una conversación, ésa ya está elegida; lo que se había elegido a mano se respeta.
  useEffect(() => { if (open && initial) setChats((current) => (current.some((chat) => chat.jid === initial.jid) ? current : [initial])); }, [open, initial]);

  const answer = !task.running && !task.error ? task.job : null;
  const ready = chats.length > 0 && instruction.trim() !== '' && !task.running;
  const ask = (): void => {
    if (!ready) return;
    const body: WhatsappExtractRequest = {
      chats: chats.map((chat) => chat.jid), instruction: instruction.trim(), documents, timeZone: timeZone(), engine: ai.data?.settings.engine ?? 'auto',
      ...(SPANS[span] ? { from: new Date(Date.now() - SPANS[span] * 86_400_000).toISOString() } : {}),
    };
    task.start(extractPath(account.id), body, instruction.trim());
  };

  return (
    <Sheet open={open} onClose={onClose} title="Pedir a Jarvis" className="wa-extract"
      footer={task.running ? <button type="button" className="btn" onClick={onClose}>Seguir con otra cosa</button>
        : answer ? <button key="again" ref={catchFocus} type="button" className="btn primary" onClick={task.clear}>Preguntar otra cosa</button>
          : <button type="button" className="btn primary" disabled={!ready} onClick={ask}><Glyph icon={ACTION_ICON.aiSearch} />Leer y contestar</button>}>
      {task.running ? (
        <div className="ai-progress" role="status">
          <progress value={task.job?.total ? task.job.done : undefined} max={task.job?.total || undefined} aria-label="Cuánto lleva" />
          <p>{task.job?.total ? `Leyendo${task.job.engine ? ` con ${AI_NAME[task.job.engine]}` : ''}${task.job.total > 1 ? `, parte ${Math.min(task.job.done + 1, task.job.total)} de ${task.job.total}` : ''}…` : 'Reuniendo los mensajes…'}</p>
          <p className="muted">Puedes cerrar esto: sigue solo y la respuesta te espera aquí.</p>
        </div>
      ) : answer ? <>
        <p className="ai-asked">{task.asked}</p>
        <div className="wa-answer"><Markdown source={answer.text ?? ''} /><CopyButton text={answer.text ?? ''} /></div>
        {answer.whatsapp ? <Read reading={answer.whatsapp} /> : null}
      </> : <>
        {task.error ? <p className="notice danger" role="alert">{task.error}</p> : null}
        <ChatPicker account={account} value={chats} onChange={setChats} />
        <label className="field"><span>Qué quieres sacar</span>
          <textarea className="textarea" rows={3} data-autofocus maxLength={WHATSAPP_INSTRUCTION_MAX} value={instruction} placeholder="«¿Cuánto me pasó de presupuesto y qué incluye?»"
            onChange={(event) => setInstruction(event.target.value)} onKeyDown={(event) => { if (isSubmitKey(event)) { event.preventDefault(); ask(); } }} />
        </label>
        {instruction ? null : <div className="chip-wrap">{IDEAS.map((idea) => <button key={idea} type="button" className="chip-btn" onClick={() => setInstruction(idea)}>{idea}</button>)}</div>}
        <ChipChoices<Span> legend="Desde cuándo" value={span} onChange={setSpan} options={[{ value: 'day', label: 'Último día' }, { value: 'week', label: 'Última semana' }, { value: 'month', label: 'Último mes' }, { value: 'all', label: 'Todo lo guardado' }]} />
        <label className="check-line"><input type="checkbox" checked={documents} onChange={(event) => setDocuments(event.target.checked)} />Leer también los PDF que se mandaron</label>
        <EngineChoice />
        <p className="field-help">El texto de estos chats lo lee la IA elegida, con tu suscripción. No se manda nada a nadie por WhatsApp.</p>
      </>}
    </Sheet>
  );
}

/** Con qué se contestó. Lo que no se pudo leer se dice, para no fiarse de más. */
function Read({ reading }: { reading: WhatsappReading }): JSX.Element {
  const { messages, documents, unread, truncated, from, to } = reading;
  return <div className="stack tight">
    <p className="field-help">Leí {messages} {messages === 1 ? 'mensaje' : 'mensajes'}{documents ? ` y ${documents} PDF` : ''}{from && to ? (date(from) === date(to) ? `, del ${date(from)}` : `, del ${date(from)} al ${date(to)}`) : ''}. Fotos y audios no los puedo leer todavía.</p>
    {truncated ? <p className="notice warn"><Glyph icon={ACTION_ICON.info} size={16} /><span>Había más de lo que cabe: esto sale sólo de lo más reciente. Elige menos chats o menos tiempo para llegar a lo anterior.</span></p> : null}
    {unread.length ? <p className="notice warn"><Glyph icon={ACTION_ICON.info} size={16} /><span>No pude leer {unread.join(', ')}.</span></p> : null}
  </div>;
}

function ChatPicker({ account, value, onChange }: { account: WhatsappAccount; value: WhatsappChat[]; onChange: (chats: WhatsappChat[]) => void }): JSX.Element {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [more, setMore] = useState(false);
  const adding = more || value.length === 0;
  useEffect(() => { const timer = window.setTimeout(() => setQuery(search.trim()), 250); return () => window.clearTimeout(timer); }, [search]);
  const found = useWhatsappChats(adding ? account.id : null, { q: query });
  const others = (found.data?.pages[0]?.chats ?? []).filter((chat) => !value.some((one) => one.jid === chat.jid)).slice(0, 8);
  const full = value.length >= WHATSAPP_EXTRACT_CHATS_MAX;
  return (
    <fieldset className="chip-choices">
      <legend className="field-label">En qué chats</legend>
      <div className="chip-wrap">
        {value.map((chat) => <button key={chat.jid} type="button" className="chip-btn" aria-pressed="true" title="Quitar" aria-label={`Quitar ${chat.name}`} onClick={() => onChange(value.filter((one) => one.jid !== chat.jid))}>
          <Glyph icon={WHATSAPP_ICON[chat.kind]} size={15} /><span className="truncate">{chat.name}</span><Glyph icon={ACTION_ICON.reject} size={14} /></button>)}
        {adding || full ? null : <button type="button" className="chip-btn" onClick={() => setMore(true)}><Glyph icon={ACTION_ICON.new} size={15} />Añadir otro</button>}
      </div>
      {adding && !full ? <>
        <div className="search-row"><Glyph icon={ACTION_ICON.search} size={16} className="search-glyph" />
          <input type="search" className="input" aria-label="Buscar un chat" placeholder="Nombre del chat o del grupo" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
        <ErrorNote error={found.error} />
        <div className="chip-wrap">
          {others.map((chat) => <button key={chat.jid} type="button" className="chip-btn" onClick={() => { onChange([...value, chat]); setSearch(''); setMore(false); }}><Glyph icon={WHATSAPP_ICON[chat.kind]} size={15} /><span className="truncate">{chat.name}</span></button>)}
          {found.data && !others.length ? <p className="field-help">Ningún chat se llama así.</p> : null}
        </div>
      </> : null}
    </fieldset>
  );
}
