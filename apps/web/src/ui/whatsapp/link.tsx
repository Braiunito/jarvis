/**
 * Vincular un WhatsApp: escanear el código o, si la consola está abierta en ese mismo teléfono, escribir
 * uno allí. El código caduca enseguida y se renueva solo mientras la hoja está abierta.
 */
import type { JSX } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WhatsappAccount, WhatsappLinkCode } from '@jarvis/contracts';
import { linkWhatsapp, useWhatsapp } from '../../api/whatsapp.js';
import { announce } from '../announce.jsx';
import { ErrorNote } from '../bits.jsx';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { PHONE, useMedia } from '../media.js';
import { Segmented } from '../primitives.jsx';
import { Sheet } from '../sheet.jsx';

/** Cuántas veces se renueva sin que nadie toque nada: una hoja olvidada no pide códigos toda la noche. */
const RENEWALS = 5;
type Way = 'qr' | 'code';

export function LinkSheet({ account, open, onClose }: { account: WhatsappAccount; open: boolean; onClose: () => void }): JSX.Element {
  const [way, setWay] = useState<Way>(useMedia(PHONE) ? 'code' : 'qr');
  const [code, setCode] = useState<WhatsappLinkCode | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState('');
  const renewals = useRef(0);
  const asked = useRef(0);
  const state = useWhatsapp(open);
  const linked = state.data?.accounts.find((one) => one.id === account.id)?.state === 'linked';

  const ask = useCallback((number?: string): void => {
    const mine = asked.current += 1;
    setBusy(true); setError(null);
    linkWhatsapp(account.id, number).then(
      (next) => { if (mine === asked.current) setCode(next); },
      (failure: unknown) => { if (mine === asked.current) { setCode(null); setError(failure); } },
    ).finally(() => { if (mine === asked.current) setBusy(false); });
  }, [account.id]);

  useEffect(() => {
    if (!open) return undefined;
    renewals.current = 0;
    setCode(null); setError(null);
    if (way === 'qr') ask();
    return () => { asked.current += 1; };
  }, [open, way, ask]);

  useEffect(() => {
    if (!open || linked || way !== 'qr' || !code?.qr) return undefined;
    const timer = window.setTimeout(() => {
      if (renewals.current >= RENEWALS) { setCode(null); return; }
      renewals.current += 1;
      ask();
    }, code.expiresInSeconds * 1000);
    return () => window.clearTimeout(timer);
  }, [open, linked, way, code, ask]);

  useEffect(() => { if (open && linked) { announce(`${account.name} vinculada`); onClose(); } }, [open, linked, account.name, onClose]);

  return (
    <Sheet open={open} onClose={onClose} title={`Vincular «${account.name}»`} className="wa-link"
      description="Jarvis queda como un dispositivo más, sólo para leer: no puede enviar mensajes ni marcar nada como leído.">
      <Segmented label="Cómo vincular" value={way} onChange={setWay} options={[{ value: 'qr', label: 'Escanear un código', icon: ACTION_ICON.qr }, { value: 'code', label: 'Escribir un código', icon: ACTION_ICON.key }]} />
      {way === 'qr' ? <>
        <ol className="wa-steps">
          <li>En el teléfono, abre WhatsApp y entra en <strong>Dispositivos vinculados</strong> (en Ajustes, o en los tres puntos).</li>
          <li>Toca <strong>Vincular dispositivo</strong> y apunta a este código.</li>
        </ol>
        <div className="wa-qr" aria-busy={busy}>
          {code?.qr ? <img src={code.qr} width={264} height={264} alt="Código para vincular WhatsApp" /> : busy ? <p role="status">Pidiendo el código…</p>
            : <button type="button" className="btn primary" onClick={() => { renewals.current = 0; ask(); }}>Mostrar otro código</button>}
        </div>
      </> : code?.code ? <>
        <p className="wa-code" aria-label={`Código: ${code.code.split('').join(' ')}`}>{code.code}</p>
        <ol className="wa-steps">
          <li>En WhatsApp, entra en <strong>Dispositivos vinculados</strong> y toca <strong>Vincular dispositivo</strong>.</li>
          <li>Elige <strong>Vincular con el número de teléfono</strong> y escribe este código. Vale un par de minutos.</li>
        </ol>
        <button type="button" className="btn" onClick={() => setCode(null)}>Pedir otro</button>
      </> : (
        <form className="stack" onSubmit={(event) => { event.preventDefault(); if (!busy) ask(phone); }}>
          <label className="field"><span>El número de ese WhatsApp</span>
            <input className="input" type="tel" autoComplete="tel" inputMode="tel" required value={phone} placeholder="+54 9 11 0000 0000" onChange={(event) => setPhone(event.target.value)} />
            <span className="field-help">Con el código del país.</span></label>
          <button type="submit" className="btn primary" disabled={busy || !phone.trim()}><Glyph icon={ACTION_ICON.key} />{busy ? 'Pidiendo el código…' : 'Darme el código'}</button>
        </form>
      )}
      <ErrorNote error={error} {...(way === 'qr' ? { onRetry: () => ask() } : {})} />
    </Sheet>
  );
}
