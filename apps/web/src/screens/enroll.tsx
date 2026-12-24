/*
 * Registrar una passkey con un código de un solo uso.
 *
 * POR QUÉ ES UNA PANTALLA APARTE. El gateway tenía los dos extremos
 * (`/auth/enroll/options` y `/auth/enroll/verify`) desde el principio, y
 * `jarvis-users enroll` decía «abre /enroll en el navegador», pero esa pantalla
 * no existía: sin sesión, `app.tsx` mandaba cualquier ruta al login. Quien
 * recibía un código no tenía dónde escribirlo, y no hay forma de suplirlo por
 * terminal —WebAuthn sólo vive en el navegador—.
 *
 * Va SIN sesión a propósito: quien enrola todavía no puede entrar. Lo que la
 * protege es el código, que caduca y muere en su primer uso correcto.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { post } from '../api/client.js';
import { b64uToBytes, bytesToB64u, explained, passkeysAvailable } from '../api/webauthn.js';
import { ErrorNote } from '../ui/bits.jsx';
import { Entrance } from '../ui/entrance.jsx';
import { ACTION_ICON, Glyph } from '../ui/icons.jsx';

interface EnrollOptions {
  challengeId: string;
  publicKey: Record<string, unknown>;
}

export function EnrollScreen(): JSX.Element {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [hecho, setHecho] = useState<string | null>(null);

  const soportado = passkeysAvailable();

  async function registrar(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      // El código va en mayúsculas y sin espacios: se dicta por voz o se copia de
      // una terminal, y llega de las dos maneras.
      const limpio = code.trim().toUpperCase();
      const options = await post<EnrollOptions>('/auth/enroll/options', { code: limpio });

      const publicKey = options.publicKey as unknown as PublicKeyCredentialCreationOptions & {
        challenge: string;
        user: { id: string; name: string; displayName: string };
        excludeCredentials?: { id: string; type: 'public-key' }[];
      };

      const credential = await navigator.credentials.create({
        publicKey: {
          ...publicKey,
          challenge: b64uToBytes(publicKey.challenge as unknown as string),
          user: {
            ...publicKey.user,
            id: new TextEncoder().encode(publicKey.user.id),
          },
          excludeCredentials: (publicKey.excludeCredentials ?? []).map((c) => ({
            ...c,
            id: b64uToBytes(c.id as unknown as string),
          })),
        },
      }) as PublicKeyCredential | null;
      if (!credential) throw new Error('el autenticador no devolvió nada');

      const response = credential.response as AuthenticatorAttestationResponse;
      const result = await post<{ ok: true; username: string }>('/auth/enroll/verify', {
        challengeId: options.challengeId,
        credential: {
          id: credential.id,
          rawId: bytesToB64u(credential.rawId),
          type: credential.type,
          response: {
            clientDataJSON: bytesToB64u(response.clientDataJSON),
            attestationObject: bytesToB64u(response.attestationObject),
          },
        },
      });
      setHecho(result.username);
    } catch (err) {
      setError(explained(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Entrance lead="Registra tu huella en este dispositivo.">
      {hecho ? (
        <div className="stack">
          <p className="notice ok" role="status"><Glyph icon={ACTION_ICON.approve} size={16} /><span>Listo, <strong>{hecho}</strong>: ya puedes entrar con tu huella desde aquí. El código queda gastado.</span></p>
          <a className="btn primary block" href="/">Ir a entrar</a>
        </div>
      ) : (
        <form className="stack" onSubmit={(event) => { event.preventDefault(); if (!busy && code.trim() && soportado) void registrar(); }}>
          {!soportado ? <p className="notice warn" role="status"><Glyph icon={ACTION_ICON.insecure} size={16} /><span>Este navegador no deja registrar la huella aquí. Entra por la dirección segura, con https, y con un navegador reciente.</span></p> : null}
          <label className="field"><span>Código de enrolamiento</span>
            <input className="input login-code" value={code} onChange={(event) => setCode(event.target.value)} placeholder="XXXX-XXXX-XXXX"
              autoCapitalize="characters" autoComplete="one-time-code" spellCheck={false} /></label>
          <p className="field-help">Es el de un solo uso que da <code>jarvis users enroll</code> en la terminal. Caduca a los 15 minutos.</p>
          <ErrorNote error={error} />
          <button type="submit" className="btn primary block" disabled={busy || !code.trim() || !soportado}>
            <Glyph icon={ACTION_ICON.fingerprint} />{busy ? 'Esperando tu huella…' : 'Registrar la huella'}</button>
          <a className="btn ghost" href="/">Ya la registré: entrar</a>
        </form>
      )}
    </Entrance>
  );
}
