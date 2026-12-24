/** Elegir chats: los usan la hoja de «Pedir a Jarvis» y el permiso de un mensaje a un agente. */
import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import type { WhatsappAccount, WhatsappChat } from '@jarvis/contracts';
import { WHATSAPP_EXTRACT_CHATS_MAX } from '@jarvis/contracts/whatsapp';
import { useWhatsappChats } from '../../api/whatsapp.js';
import { ErrorNote } from '../bits.jsx';
import { ACTION_ICON, Glyph, WHATSAPP_ICON } from '../icons.jsx';

export function ChatPicker({ account, value, onChange }: { account: WhatsappAccount; value: WhatsappChat[]; onChange: (chats: WhatsappChat[]) => void }): JSX.Element {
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
