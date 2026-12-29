import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import type { Me } from '../lib/types'

/** Un código enviado por correo que espera confirmación (api/app/login_codes.py). */
export type CodeChallenge = { challenge: string; email: string; minutes: number }

const message = (err: unknown) => (err instanceof ApiError ? err.message : 'No pudimos revisar el código.')

/** Campo de 6 dígitos con sus avisos. Sirve para entrar y para activar el código en «Equipo». */
export function CodeForm({
  pending,
  submitLabel,
  onSubmit,
  onResend,
  onCancel,
  cancelLabel,
}: {
  pending: CodeChallenge
  submitLabel: string
  onSubmit: (code: string) => Promise<void>
  onResend: () => Promise<void>
  onCancel: () => void
  cancelLabel: string
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => input.current?.focus(), [])

  async function run(action: () => Promise<void>, done?: string) {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      await action()
      if (done) setNote(done)
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
      setCode('')
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (code.length !== 6) return setError('El código tiene 6 números.')
    void run(() => onSubmit(code))
  }

  return (
    <form className="code-form" onSubmit={submit} noValidate>
      <p className="hint">
        Enviamos un código de 6 números a <strong>{pending.email}</strong>. Vence en {pending.minutes} minutos. Si no lo
        ves, revisa el correo no deseado.
      </p>
      <label>
        Código
        <input
          ref={input}
          className="code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="ok-text" role="status">
        {note}
      </p>
      <button className="btn btn-primary big" disabled={busy}>
        {busy ? 'Revisando…' : submitLabel}
      </button>
      <div className="code-links">
        <button
          type="button"
          className="btn small btn-ghost"
          disabled={busy}
          onClick={() => void run(onResend, 'Te enviamos otro código. El anterior ya no sirve.')}
        >
          Enviar otro código
        </button>
        <button type="button" className="btn small btn-ghost" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </button>
      </div>
    </form>
  )
}

/** Tarjeta de «Equipo»: activar o apagar el código por correo para la propia cuenta. */
export function EmailCodeCard() {
  const [state, setState] = useState<Me['email_code'] | null>(null)
  const [pending, setPending] = useState<CodeChallenge | null>(null)
  const [closing, setClosing] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api<Me>('/api/auth/me', { auth: true })
      .then((me) => setState(me.email_code))
      .catch(() => setState(null))
  }, [])

  const start = async () =>
    setPending(await api<CodeChallenge>('/api/auth/email-code/start', { auth: true, method: 'POST' }))

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }

  const disable = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      const me = await api<Me>('/api/auth/email-code/disable', {
        auth: true,
        method: 'POST',
        body: JSON.stringify({ password }),
      })
      setState(me.email_code)
      setClosing(false)
      setPassword('')
    })
  }

  if (!state || state === 'unavailable') return null
  return (
    <section className="card-section email-code" aria-labelledby="email-code-title">
      <h2 id="email-code-title">
        Código por correo al entrar {state !== 'off' && <span className="pill pill-paid">Activo</span>}
      </h2>
      <p className="hint">
        Protege tu cuenta aunque alguien descubra tu contraseña: al entrar, además te pedimos un código que llega a tu
        correo. Es solo para ti; cada persona lo activa en su cuenta.
      </p>
      {pending ? (
        <CodeForm
          pending={pending}
          submitLabel="Activar"
          cancelLabel="Cancelar"
          onCancel={() => setPending(null)}
          onResend={start}
          onSubmit={async (code) => {
            const me = await api<Me>('/api/auth/email-code/confirm', {
              auth: true,
              method: 'POST',
              body: JSON.stringify({ challenge: pending.challenge, code }),
            })
            setState(me.email_code)
            setPending(null)
          }}
        />
      ) : state === 'required' ? (
        <p className="hint">Para el superadmin es obligatorio.</p>
      ) : state === 'off' ? (
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(start)}>
          {busy ? 'Enviando…' : 'Activar código por correo'}
        </button>
      ) : closing ? (
        <form className="code-form" onSubmit={disable}>
          <label className="field">
            <span>Escribe tu contraseña para apagarlo</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <div className="code-links">
            <button className="btn small btn-danger" disabled={busy}>
              Apagar código
            </button>
            <button type="button" className="btn small btn-ghost" disabled={busy} onClick={() => setClosing(false)}>
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn small btn-ghost" onClick={() => setClosing(true)}>
          Apagar
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
