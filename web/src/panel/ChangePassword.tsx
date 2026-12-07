import { useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import type { Me } from '../lib/types'

/** Primer ingreso con contraseña temporal: hay que elegir una propia antes de usar el panel. */
export default function ChangePassword({ me, onDone, onLogout }: { me: Me; onDone: (me: Me) => void; onLogout: () => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (next.length < 10) return setError('La nueva contraseña debe tener al menos 10 caracteres.')
    if (next !== repeat) return setError('Las dos contraseñas nuevas no coinciden.')
    setBusy(true)
    try {
      const updated = await api<Me>('/api/auth/password', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ current_password: current, new_password: next }),
      })
      onDone(updated)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No pudimos cambiar la contraseña.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <form className="login-card" onSubmit={submit}>
        <p className="brand-word">CuadreFly</p>
        <h1>Elige tu contraseña</h1>
        <p className="hint">
          Hola, {me.full_name}. Entraste con una contraseña temporal; cámbiala por una que solo tú conozcas.
        </p>
        <label>
          Contraseña temporal
          <input
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </label>
        <label>
          Nueva contraseña (mínimo 10 caracteres)
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
        <label>
          Repite la nueva contraseña
          <input
            type="password"
            autoComplete="new-password"
            required
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Guardando…' : 'Guardar contraseña'}
        </button>
        <button type="button" className="link-btn" onClick={onLogout}>
          Salir
        </button>
      </form>
    </main>
  )
}
