/**
 * Entrar.
 *
 * La cadena de pasos la decide el servidor y esta pantalla la **recorre**: cada verificación
 * responde `{authenticated: true}` —y entonces ya hay cookie— o `{authenticated: false, next,
 * pending}`, que significa «este paso está hecho, falta ese otro, y aquí llevas la prueba de lo
 * hecho». Hasta ahora la pantalla llamaba a `onAuthenticated()` pasara lo que pasara: con una
 * política de dos factores el primer paso no emite cookie, la aplicación se creía dentro y
 * `/auth/me` la echaba sin explicar por qué. Con `totp` no se podía entrar en absoluto.
 *
 * Tres reglas que se notan al usarlo:
 *
 *   · **un solo paso a la vista.** La cadena se recorre, no se rellena entera: enseñar los tres
 *     campos a la vez invita a completarlos en el orden que no es;
 *   · **el token pendiente vive en memoria y nada más.** Es la prueba de haber pasado un factor;
 *     guardarlo en disco sería guardar medio inicio de sesión;
 *   · **`onAuthenticated()` sólo se llama con `authenticated === true`.** Es la línea que separa
 *     «he entrado» de «he empezado a entrar».
 *
 * Si el despliegue tiene abierta la escotilla de HTTP plano, se dice en pantalla y no se esconde.
 */
import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { get, post } from '../api/client.js';
import type { AuthConfig } from '@jarvis/contracts';
import { b64uToBytes, bytesToB64u, explained, passkeysAvailable } from '../api/webauthn.js';
import { ErrorNote, Loading } from '../ui/bits.jsx';
import { Entrance } from '../ui/entrance.jsx';
import { ACTION_ICON, Glyph } from '../ui/icons.jsx';

/** Lo que responde cualquier paso de la cadena. */
interface StepResult {
  authenticated: boolean;
  next?: string;
  pending?: string;
}

const STEP_NAME: Record<string, string> = {
  password: 'Contraseña',
  passkey: 'Huella o PIN',
  totp: 'Código de la aplicación',
};

export function LoginScreen({ onAuthenticated, onBack }: { onAuthenticated: () => void; /** Si ya se estaba dentro sin contraseña, hay a dónde volver. */ onBack?: () => void }): JSX.Element {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);

  /**
   * Dónde va la cadena.
   *
   * `step` es el paso que toca ahora; `pending`, la prueba de los ya hechos. Los dos viven aquí y
   * en ningún otro sitio: recargar la página vuelve a empezar, que es lo correcto para medio
   * inicio de sesión.
   */
  const [step, setStep] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [done, setDone] = useState<string[]>([]);

  const load = (): void => {
    setError(null);
    get<AuthConfig>('/auth/config')
      .then((value) => {
        setConfig(value);
        setStep(value.steps[0] ?? 'passkey');
      })
      .catch(setError);
  };
  useEffect(load, []);

  const passkeySupported = passkeysAvailable();

  /**
   * Avanzar la cadena con lo que diga el servidor.
   *
   * Es el único sitio donde se decide que alguien ha entrado, y por eso el único que llama a
   * `onAuthenticated()`.
   */
  function advance(result: StepResult, justDone: string): void {
    if (result.authenticated) {
      onAuthenticated();
      return;
    }
    setDone((previous) => [...new Set([...previous, justDone])]);
    setPending(result.pending ?? null);
    setStep(result.next ?? null);
    setPassword('');
    setCode('');
    setUseRecovery(false);
  }

  /*
   * `hint` le dice al navegador DÓNDE buscar la llave.
   *
   * Sin pista, Chrome y Windows miran primero su propio almacén y ofrecen
   * «usar una passkey guardada», que pide el PIN del equipo: un cajón donde no
   * está la llave si se enroló en el móvil. La opción de usar el teléfono existe
   * —el servidor manda `allowCredentials: []`, o sea acepta cualquiera— pero
   * queda escondida detrás de un enlace que nadie encuentra.
   *
   * Con `hybrid` el navegador va directo al QR y el Bluetooth, que es lo que
   * hace falta para validar con el móvil desde otro equipo. Es una PISTA, no una
   * restricción: un navegador que no la entienda la ignora y se comporta como
   * antes.
   */
  async function loginWithPasskey(hint?: 'hybrid'): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const options = await post<{ challengeId: string; publicKey: Record<string, unknown> }>(
        '/auth/passkey/options',
        { ...(pending ? { pending } : {}), ...(username ? { username } : {}) },
      );
      const publicKey = options.publicKey as unknown as PublicKeyCredentialRequestOptions & { challenge: string };
      const credential = await navigator.credentials.get({
        publicKey: {
          ...publicKey,
          challenge: b64uToBytes(publicKey.challenge as unknown as string),
          allowCredentials: [],
          ...(hint ? { hints: [hint] } : {}),
        } as PublicKeyCredentialRequestOptions,
      }) as PublicKeyCredential | null;
      if (!credential) throw new Error('el autenticador no devolvió nada');
      const response = credential.response as AuthenticatorAssertionResponse;

      const result = await post<StepResult>('/auth/passkey/verify', {
        challengeId: options.challengeId,
        ...(pending ? { pending } : {}),
        credential: {
          id: credential.id,
          rawId: bytesToB64u(credential.rawId),
          type: credential.type,
          response: {
            clientDataJSON: bytesToB64u(response.clientDataJSON),
            authenticatorData: bytesToB64u(response.authenticatorData),
            signature: bytesToB64u(response.signature),
            // El autenticador guarda los bytes UTF-8 del userId opaco; el servidor espera ese texto.
            userHandle: response.userHandle ? new TextDecoder().decode(response.userHandle) : null,
          },
        },
      });
      advance(result, 'passkey');
    } catch (caught) {
      setError(explained(caught));
    } finally {
      setBusy(false);
    }
  }

  async function loginWithPassword(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await post<StepResult>('/auth/password/verify', {
        username,
        password,
        ...(pending ? { pending } : {}),
      });
      advance(result, 'password');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await post<StepResult>('/auth/totp/verify', {
        ...(pending ? { pending } : {}),
        ...(useRecovery ? { recoveryCode: code.trim() } : { code: code.trim() }),
      });
      advance(result, 'totp');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  const steps = config?.steps ?? [];

  return (
    <Entrance lead="Tus agentes, en todas tus máquinas.">
      {config?.insecureLogin ? (
        <p className="notice warn" role="status">
          <Glyph icon={ACTION_ICON.insecure} size={16} />
          <span>Esta conexión no va cifrada: la contraseña y todo lo que escribas viaja en claro. Es una entrada temporal, y sin cifrado no se puede usar la huella.</span>
        </p>
      ) : null}

      {/* Sin decir antes cuántos pasos son, el segundo aparece de la nada y se lee como un fallo. */}
      {steps.length > 1 && step ? (
        <ol className="login-steps" aria-label="Pasos para entrar">
          {steps.map((name) => (
            <li key={name} className={done.includes(name) ? 'done' : ''} aria-current={name === step ? 'step' : undefined}>
              {done.includes(name) ? <Glyph icon={ACTION_ICON.approve} size={14} /> : null}{STEP_NAME[name] ?? name}
              {done.includes(name) ? <span className="visually-hidden">, hecho</span> : null}
            </li>
          ))}
        </ol>
      ) : null}

      {!config && !error ? <Loading rows={2} label="Preparando la entrada…" /> : null}

      {step === 'passkey' ? (
        <div className="stack">
          <button type="button" className="btn primary block" disabled={busy || !passkeySupported}
            onClick={() => void loginWithPasskey()}>
            <Glyph icon={ACTION_ICON.fingerprint} />
            {busy ? 'Esperando tu huella…' : 'Entrar con huella'}
          </button>
          {/* La llave puede estar en otro aparato. Sin este botón hay que dar
              con la opción de «usar otro dispositivo» que el navegador esconde. */}
          <button type="button" className="btn block" disabled={busy || !passkeySupported}
            onClick={() => void loginWithPasskey('hybrid')}>
            <Glyph icon={ACTION_ICON.device} />
            Usar el teléfono
          </button>
          <p className="field-help">
            {passkeySupported
              ? 'Con el teléfono: sale un código QR y lo escaneas donde registraste la huella. Los dos necesitan el Bluetooth encendido.'
              : 'Este navegador no deja usar la huella aquí. Entra por la dirección segura, con https.'}
          </p>
        </div>
      ) : null}

      {step === 'password' ? (
        <form className="stack" onSubmit={(event) => void loginWithPassword(event)}>
          <label className="field"><span>Usuario</span>
            <input className="input" name="username" value={username} autoComplete="username" autoCapitalize="none" spellCheck={false}
              onChange={(event) => setUsername(event.target.value)} required /></label>
          <label className="field"><span>Contraseña</span>
            <input className="input" name="password" type="password" value={password} autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)} required /></label>
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? 'Comprobando…' : 'Entrar'}</button>
        </form>
      ) : null}

      {step === 'totp' ? (
        <form className="stack" onSubmit={(event) => void verifyCode(event)}>
          <label className="field">
            <span>{useRecovery ? 'Código de recuperación' : 'Código de la aplicación'}</span>
            <input className="input login-code" value={code} autoComplete="one-time-code"
              inputMode={useRecovery ? 'text' : 'numeric'} autoCapitalize="none" spellCheck={false}
              placeholder={useRecovery ? 'Uno de los que guardaste' : '000000'}
              onChange={(event) => setCode(event.target.value)} required autoFocus />
          </label>
          <button type="submit" className="btn primary block" disabled={busy || !code.trim()}>{busy ? 'Comprobando…' : 'Confirmar'}</button>
          {/* La vuelta cuando el teléfono ya no está. De un solo uso, y el servidor lo sabe. */}
          <button type="button" className="btn small ghost"
            onClick={() => { setUseRecovery((value) => !value); setCode(''); }}>
            {useRecovery ? 'Usar el código de la aplicación' : 'No tengo el teléfono: usar un código de recuperación'}
          </button>
        </form>
      ) : null}

      {config && step === null ? (
        <div className="stack">
          <p className="muted">El servidor no pidió ningún paso más y tampoco dio la sesión por buena. Vuelve a empezar; si se repite, mira el registro del gateway.</p>
          <button type="button" className="btn" onClick={() => { setPending(null); setDone([]); load(); }}>Volver a empezar</button>
        </div>
      ) : null}

      <ErrorNote error={error} {...(config ? {} : { onRetry: load })} />
      {onBack ? <button type="button" className="btn small ghost" onClick={onBack}><Glyph icon={ACTION_ICON.back} />Volver sin entrar</button> : null}
      <p className="field-help">Las cuentas se crean por terminal, con <code>jarvis-users add</code>. ¿Tienes un código para registrar tu huella? <a className="linklike" href="/enroll">Regístrala aquí</a>.</p>
    </Entrance>
  );
}
