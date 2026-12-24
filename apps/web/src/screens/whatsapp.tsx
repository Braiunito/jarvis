/**
 * WhatsApp: las cuentas vinculadas, sus chats y pedirle a Jarvis que saque algo de ellos. Sólo se lee.
 *
 * En ancho, la lista se queda a la izquierda y la conversación se abre al lado; en el teléfono, una u
 * otra. La cuenta y el chat van en la URL, como todo lo que se puede abrir.
 */
import type { JSX } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WhatsappAccount, WhatsappChat } from '@jarvis/contracts';
import { WHATSAPP_NAME_MAX } from '@jarvis/contracts/whatsapp';
import { needsLogin, useWhatsapp, useWhatsappAccounts, useWhatsappChats } from '../api/whatsapp.js';
import { navigate } from '../router.js';
import { announce } from '../ui/announce.jsx';
import { Empty, ErrorNote, Link, Loading } from '../ui/bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, WHATSAPP_ICON, WHATSAPP_STATE_ICON } from '../ui/icons.jsx';
import { WHATSAPP_STATE } from '../ui/labels.js';
import { useMedia } from '../ui/media.js';
import { FilterChip } from '../ui/primitives.jsx';
import { askConfirm, askText, Sheet } from '../ui/sheet.jsx';
import { TopBar } from '../ui/top-bar.jsx';
import { Conversation } from '../ui/whatsapp/conversation.jsx';
import { ExtractSheet } from '../ui/whatsapp/extract.jsx';
import { LinkSheet } from '../ui/whatsapp/link.jsx';
import { shortWhen } from './explorer.jsx';

const TWO_COLUMNS = '(min-width: 900px)';

/** El chat va en la ruta con sus símbolos escapados; un enlace mal copiado es «ninguno», no una pantalla rota. */
const decoded = (segment: string | null): string | null => { try { return segment && decodeURIComponent(segment); } catch { return null; } };

export function WhatsappScreen({ accountId, chatId: segment }: { accountId: string | null; chatId: string | null }): JSX.Element {
  const chatId = decoded(segment);
  const state = useWhatsapp();
  const actions = useWhatsappAccounts();
  const both = useMedia(TWO_COLUMNS);
  const [linking, setLinking] = useState<WhatsappAccount | null>(null);
  const [asking, setAsking] = useState<{ open: boolean; chat: WhatsappChat | null }>({ open: false, chat: null });
  const accounts = state.data?.accounts ?? [];
  const account = accounts.find((one) => one.id === accountId) ?? accounts[0] ?? null;

  const add = async (): Promise<void> => {
    const name = await askText({ title: 'Añadir un WhatsApp', body: 'Ponle un nombre para reconocerlo aquí. Después se vincula con un código, como WhatsApp Web.', label: 'Nombre', placeholder: 'Personal, Trabajo…', confirm: 'Seguir', maxLength: WHATSAPP_NAME_MAX, oneLine: true });
    if (!name) return;
    actions.create.mutate(name, { onSuccess: ({ account: created }) => { navigate(`/whatsapp/${created.id}`); setLinking(created); } });
  };
  const stopLinking = useCallback(() => setLinking(null), []);

  if (needsLogin(state.error)) return <><TopBar title="WhatsApp" /><div className="page narrow"><Empty icon={ACTION_ICON.private} title="Entra con tu cuenta para ver WhatsApp"
    hint="Esta red deja usar Jarvis sin contraseña, pero tus conversaciones no se enseñan a cualquiera que esté en ella."
    action={<button type="button" className="btn primary" onClick={() => window.dispatchEvent(new Event('jarvis:login'))}><Glyph icon={ACTION_ICON.fingerprint} />Entrar</button>} /></div></>;
  if (state.isLoading || state.error) return <><TopBar title="WhatsApp" /><div className="page narrow">{state.isLoading ? <Loading rows={5} label="Abriendo WhatsApp…" /> : <ErrorNote error={state.error} onRetry={() => void state.refetch()} />}</div></>;
  if (!state.data?.configured) return <><TopBar title="WhatsApp" /><div className="page narrow"><Empty icon={NAV_ICON.whatsapp} title="Este Jarvis no tiene WhatsApp puesto" hint="Se enciende en el servidor con una clave en su configuración. Los pasos están en docs/whatsapp.md." /></div></>;

  const sheets = <>
    {linking ? <LinkSheet account={accounts.find((one) => one.id === linking.id) ?? linking} open onClose={stopLinking} /> : null}
    {account ? <ExtractSheet key={account.id} account={account} open={asking.open} initial={asking.chat} onClose={() => setAsking((now) => ({ ...now, open: false }))} /> : null}
  </>;
  const errors = <ErrorNote error={actions.create.error ?? actions.rename.error ?? actions.remove.error ?? actions.reconnect.error} />;

  if (!account) return <><TopBar title="WhatsApp" /><div className="page narrow">{errors}
    <Empty icon={NAV_ICON.whatsapp} title="Trae tu WhatsApp a Jarvis" hint="Queda abierto en el servidor como un dispositivo más, sólo para leer: buscas una conversación, bajas un archivo o le pides a Jarvis que saque lo que necesitas. Nunca envía nada."
      action={<button type="button" className="btn primary" disabled={actions.create.isPending} onClick={() => void add()}><Glyph icon={ACTION_ICON.new} />Añadir un WhatsApp</button>} /></div>{sheets}</>;

  const conversation = chatId ? <Conversation key={`${account.id}|${chatId}`} account={account} jid={chatId} onAsk={(chat) => setAsking({ open: true, chat })} /> : null;
  return <div className={`wa ${chatId ? 'has-chat' : ''}`}>
    {conversation && !both ? null : (
      <section className="wa-list" aria-label="Chats">
        <TopBar title="WhatsApp" actions={<>
          <button type="button" className="icon-btn" aria-label="Preguntar a varios chats" title="Preguntar a varios chats" disabled={account.state === 'unlinked'} onClick={() => setAsking({ open: true, chat: null })}><Glyph icon={ACTION_ICON.aiSearch} size={19} /></button>
          <button type="button" className="icon-btn" aria-label="Añadir un WhatsApp" title="Añadir un WhatsApp" onClick={() => void add()}><Glyph icon={ACTION_ICON.new} size={19} /></button>
        </>}>
          <AccountRow accounts={accounts} account={account} actions={actions} onLink={() => setLinking(account)} />
        </TopBar>
        {errors}
        {!state.data.available ? <p className="notice warn"><Glyph icon={ACTION_ICON.error} size={16} /><span>El servicio de WhatsApp no contesta. Se reintenta solo; si sigue así, mira sus registros en el servidor.</span></p>
          : account.state === 'unlinked' ? <Empty icon={ACTION_ICON.qr} title={`«${account.name}» no está vinculada`} hint="Escanea un código desde el teléfono y sus chats aparecen aquí." action={<button type="button" className="btn primary" onClick={() => setLinking(account)}><Glyph icon={ACTION_ICON.qr} />Vincular</button>} />
            : <Chats account={account} active={chatId} />}
      </section>
    )}
    {conversation ?? (both ? <div className="wa-none"><Empty icon={NAV_ICON.whatsapp} title="Elige un chat para leerlo" hint="O pídele a Jarvis que busque en varios a la vez." /></div> : null)}
    {sheets}
  </div>;
}

function AccountRow({ accounts, account, actions, onLink }: { accounts: WhatsappAccount[]; account: WhatsappAccount; actions: ReturnType<typeof useWhatsappAccounts>; onLink: () => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const state = WHATSAPP_STATE[account.state];
  const rename = async (): Promise<void> => {
    setOpen(false);
    const name = await askText({ title: 'Cambiar el nombre', label: 'Nombre', value: account.name, confirm: 'Guardar', maxLength: WHATSAPP_NAME_MAX, oneLine: true });
    if (name && name !== account.name) actions.rename.mutate({ id: account.id, name });
  };
  const remove = async (): Promise<void> => {
    setOpen(false);
    if (!await askConfirm({ title: `¿Quitar «${account.name}» de Jarvis?`, body: 'Se desvincula del teléfono y se borran del servidor sus chats y archivos. En tu WhatsApp no cambia nada, y puedes volver a vincularla cuando quieras.', confirm: 'Quitar', danger: true })) return;
    actions.remove.mutate(account.id, { onSuccess: () => { announce('Cuenta quitada'); navigate('/whatsapp', { replace: true }); } });
  };
  return <>
    <div className="wa-accounts">
      <div className="chips" role="group" aria-label="Cuentas">
        {accounts.map((one) => <FilterChip key={one.id} active={one.id === account.id} icon={WHATSAPP_STATE_ICON[one.state]} title={WHATSAPP_STATE[one.state].name} onClick={() => navigate(`/whatsapp/${one.id}`)}>{one.name}</FilterChip>)}
      </div>
      <button ref={button} type="button" className="icon-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={`Opciones de ${account.name}`} title={`Opciones de ${account.name}`} onClick={() => setOpen(true)}><Glyph icon={ACTION_ICON.more} size={19} /></button>
    </div>
    <Sheet open={open} onClose={() => setOpen(false)} title={account.name} anchor={button} description={`${state.name}${account.phone ? `, +${account.phone}` : ''}. ${state.help}`}>
      <div className="options">
        {account.state === 'offline' ? <button type="button" className="option" onClick={() => { setOpen(false); actions.reconnect.mutate(account.id, { onSuccess: () => announce('Reconectando') }); }}><Glyph icon={ACTION_ICON.retry} size={18} /><span className="option-text"><strong>Volver a conectar</strong></span></button> : null}
        {account.state === 'unlinked' ? <button type="button" className="option" onClick={() => { setOpen(false); onLink(); }}><Glyph icon={ACTION_ICON.qr} size={18} /><span className="option-text"><strong>Vincular</strong></span></button> : null}
        <button type="button" className="option" onClick={() => void rename()}><Glyph icon={ACTION_ICON.rename} size={18} /><span className="option-text"><strong>Cambiar el nombre</strong></span></button>
        <button type="button" className="option danger" onClick={() => void remove()}><Glyph icon={ACTION_ICON.remove} size={18} /><span className="option-text"><strong>Quitar de Jarvis</strong><small>La desvincula y borra lo que se guardó de ella</small></span></button>
      </div>
    </Sheet>
  </>;
}

function Chats({ account, active }: { account: WhatsappAccount; active: string | null }): JSX.Element {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  useEffect(() => { const timer = window.setTimeout(() => setQuery(search.trim()), 250); return () => window.clearTimeout(timer); }, [search]);
  const list = useWhatsappChats(account.id, { q: query, archived });
  const chats = [...new Map((list.data?.pages ?? []).flatMap((page) => page.chats).map((chat) => [chat.jid, chat])).values()];
  return <>
    <div className="wa-tools">
      <div className="search-row"><Glyph icon={ACTION_ICON.search} size={16} className="search-glyph" /><input type="search" className="input" aria-label="Buscar un chat" placeholder="Buscar un chat" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      {query ? null : <FilterChip active={archived} onClick={() => setArchived((value) => !value)}>Archivados</FilterChip>}
    </div>
    <div className="wa-chats">
      {list.isLoading ? <Loading rows={6} label="Cargando los chats…" /> : null}
      <ErrorNote error={list.error} onRetry={() => void list.refetch()} />
      {list.data && !chats.length ? <Empty tight title={query ? 'Ningún chat se llama así' : archived ? 'No hay chats archivados' : 'Los chats están llegando'} hint={query ? 'Se busca por el nombre del chat, no por lo que se dijo. Para eso, pídeselo a Jarvis.' : archived ? 'Los que archives en el teléfono salen aquí.' : 'Recién vinculada, el teléfono tarda unos minutos en mandar el historial. Déjalo con conexión.'} /> : null}
      <ul className="plain">{chats.map((chat) => (
        <li key={chat.jid} className="session-row">
          <Link to={`/whatsapp/${account.id}/${encodeURIComponent(chat.jid)}`} className="session-open" aria-current={chat.jid === active ? 'page' : undefined}>
            <span className="session-mark"><Glyph icon={WHATSAPP_ICON[chat.kind]} size={18} /></span>
            <span className="session-text"><span className="session-title"><span className="truncate">{chat.name}</span></span>{chat.preview ? <span className="session-sub truncate faint small">{chat.preview}</span> : null}</span>
            <span className="session-when">{shortWhen(chat.lastAt)}</span>
          </Link>
        </li>
      ))}</ul>
      {list.hasNextPage ? <button type="button" className="list-note linklike" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? 'Cargando…' : 'Ver más chats'}</button> : null}
    </div>
  </>;
}
