/**
 * Dejar que el agente lea unos chats de WhatsApp, sólo en el mensaje que se va a mandar.
 *
 * Se eligen los chats uno a uno y se dice a dónde va a parar lo que lea. Al mandar se apaga: el mensaje
 * siguiente no lo hereda. Qué puede hacer con ellos lo decide el core (ADR-0011), no esta hoja.
 */
import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import type { PermissionProfile, WhatsappAccount, WhatsappChat } from '@jarvis/contracts';
import { needsLogin, type useWhatsappOffer } from '../../api/whatsapp.js';
import { ErrorNote, Loading } from '../bits.jsx';
import { ChipChoices } from '../choices.jsx';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { Sheet } from '../sheet.jsx';
import { ChatPicker } from '../whatsapp/chat-picker.jsx';

export interface Grant { account: WhatsappAccount; chats: WhatsappChat[] }

/** «Marta», «Marta y Obra», «Marta y 2 chats más». */
export function grantNames({ chats }: Grant): string {
  const [first, second] = chats.map((chat) => chat.name);
  return chats.length > 2 ? `${first} y ${chats.length - 1} chats más` : [first, second].filter(Boolean).join(' y ');
}

type Offer = ReturnType<typeof useWhatsappOffer>;
/** Si tiene sentido enseñar el botón: hay una cuenta vinculada, o hay que entrar para saberlo. */
export const isGrantOffered = ({ data, error }: Offer): boolean => needsLogin(error) || Boolean(data?.accounts.some((account) => account.state !== 'unlinked'));

/** `offer` viene de fuera: si la hoja preguntara por su cuenta, un «hay que entrar» la montaría y desmontaría sin parar. */
export function GrantSheet({ offer, open, onClose, value, onChange, profile, host }: {
  offer: Offer; open: boolean; onClose: () => void; value: Grant | null; onChange: (grant: Grant | null) => void; profile: PermissionProfile; host: string;
}): JSX.Element {
  const accounts = (offer.data?.accounts ?? []).filter((account) => account.state !== 'unlinked');
  const [accountId, setAccountId] = useState(value?.account.id ?? '');
  const [chats, setChats] = useState<WhatsappChat[]>(value?.chats ?? []);
  // Cerrar sin confirmar no cambia nada: al volver a abrir se ve lo que vale.
  useEffect(() => { if (open) { setAccountId(value?.account.id ?? ''); setChats(value?.chats ?? []); } }, [open, value]);
  const account = accounts.find((one) => one.id === accountId) ?? accounts[0];
  const locked = needsLogin(offer.error);
  const done = (grant: Grant | null): void => { onChange(grant); onClose(); };

  return (
    <Sheet open={open} onClose={onClose} title="Dejar leer WhatsApp" className="wa-extract"
      footer={locked ? <button type="button" className="btn primary" onClick={() => window.dispatchEvent(new Event('jarvis:login'))}><Glyph icon={ACTION_ICON.fingerprint} />Entrar</button> : <>
        {value ? <button type="button" className="btn" onClick={() => done(null)}>No dejar leer</button> : null}
        <button type="button" className="btn primary" disabled={!account || !chats.length} onClick={() => { if (account) done({ account, chats }); }}>Permitir en este mensaje</button>
      </>}>
      {locked ? <p>Esta red deja usar Jarvis sin contraseña, pero para abrir tus conversaciones hay que entrar con tu cuenta. Lo que tenías escrito te espera aquí.</p>
        : offer.isLoading ? <Loading rows={2} label="Buscando tus chats…" />
          : !account ? <ErrorNote error={offer.error ?? new Error('No hay ninguna cuenta de WhatsApp vinculada.')} onRetry={() => void offer.refetch()} />
            : <>
              {accounts.length > 1 ? <ChipChoices<string> legend="De qué cuenta" value={account.id} onChange={(id) => { setAccountId(id); setChats([]); }} options={accounts.map((one) => ({ value: one.id, label: one.name }))} /> : null}
              <ChatPicker key={account.id} account={account} value={chats} onChange={setChats} />
              {profile === 'yolo' ? <p className="notice warn"><Glyph icon={ACTION_ICON.info} size={16} /><span>Este mensaje va sin restricciones. Un chat puede traer texto pensado para engañar al agente: si le basta con leer, baja el permiso antes de mandarlo.</span></p> : null}
              <p className="field-help">Sólo en este mensaje. Podrá leer estos chats y bajar los ficheros que necesite, de uno en uno. No puede escribir a nadie ni marcar nada como leído.</p>
              <p className="field-help">Lo que lea queda en el historial de esa sesión, en {host}. Aquí no se guarda, salvo lo que el agente cuente en su respuesta; los ficheros que baje se borran al acabar.</p>
            </>}
    </Sheet>
  );
}
