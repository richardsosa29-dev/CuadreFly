import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { CopyButton, when } from './DomainSettings'
import { Toggle } from './fields'

type R4Info = {
  connected: boolean
  simulated: boolean
  can_edit: boolean
  has_plan: boolean
  online: boolean
  commerce_token: string | null
  commerce_phone: string | null
  rif: string | null
  last_event_at: string | null
  urls: string[]
  server_ip: string | null
}
type Note = { ok: boolean; text: string }

const URL_LABELS = ['Consulta', 'Notificación', 'Resultados (SIMF)']

/** «Mi tienda» → R4 Conecta: los datos que da R4, los que hay que darle y el interruptor del cobro en línea. */
export default function R4Settings({ slug }: { slug: string }) {
  const base = `/api/panel/${encodeURIComponent(slug)}/settings/r4`
  const [info, setInfo] = useState<R4Info | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note | null>(null)

  const load = useCallback(() => {
    api<R4Info>(base, { auth: true })
      .then(setInfo)
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : 'No pudimos cargar la conexión con R4.'))
  }, [base])
  useEffect(load, [load])

  /** Corre una acción con los botones apagados y explica cómo salió. */
  async function run(work: () => Promise<Note | null>): Promise<boolean> {
    setBusy(true)
    setNote(null)
    try {
      setNote(await work())
      return true
    } catch (e) {
      setNote({ ok: false, text: e instanceof ApiError ? e.message : 'No se pudo completar. Intenta de nuevo.' })
      return false
    } finally {
      setBusy(false)
    }
  }
  const call = <T,>(path: string, method: string, body?: object) =>
    api<T>(`${base}${path}`, { auth: true, method, body: body && JSON.stringify(body) })

  if (!info) {
    return loadError ? <p className="notice notice-closed">{loadError}</p> : <div className="skeleton-row tall" aria-busy="true" />
  }
  const canEdit = info.can_edit && info.has_plan

  return (
    <section className="card-section domain-settings r4-settings" aria-labelledby="r4-title">
      <div className="domain-head">
        <h3 id="r4-title">Pago Móvil con R4 Conecta</h3>
        {info.connected && (
          <span className={`pill ${info.online ? 'pill-paid' : ''}`}>{info.online ? 'Cobrando en línea' : 'Conectado, sin cobrar'}</span>
        )}
      </div>
      <p className="hint">
        El cliente paga y el pedido se confirma solo. El dinero entra a tu cuenta R4; desde esa misma cuenta salen los abonos a
        tus motorizados.
      </p>
      {info.simulated && (
        <p className="notice">Esta es la demo: no pegues un token real. Lo que escribas ahí no se guarda y el banco es simulado.</p>
      )}
      {!info.has_plan && <p className="notice">El Pago Móvil verificado viene con el plan Crece.</p>}
      {!info.can_edit && <p className="hint">Solo el dueño de la tienda puede cambiar esta conexión.</p>}

      {canEdit && (!info.connected || editing) && (
        <DataForm
          info={info}
          busy={busy}
          onCancel={editing ? () => setEditing(false) : undefined}
          onSave={(body) =>
            run(async () => {
              setInfo(await call<R4Info>('', 'PUT', body))
              setEditing(false)
              return { ok: true, text: 'Guardado.' }
            })
          }
        />
      )}

      {info.connected && !editing && (
        <>
          <dl className="dns-record">
            <div>
              <dt>Commerce</dt>
              <dd>
                <code>{info.commerce_token}</code>
              </dd>
            </div>
            <div>
              <dt>Teléfono</dt>
              <dd>{info.commerce_phone}</dd>
            </div>
            <div>
              <dt>RIF</dt>
              <dd>{info.rif ?? 'Falta'}</dd>
            </div>
          </dl>
          {canEdit && (
            <ol className="domain-steps">
              <li>
                <strong>Dale a R4 estas direcciones</strong> para que nos avise de cada pago:
                <dl className="dns-record">
                  {info.urls.map((url, i) => (
                    <div key={url}>
                      <dt>{URL_LABELS[i]}</dt>
                      <dd>
                        <code>{url}</code> <CopyButton value={url} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
              <li>
                <strong>Dale también tu token de avisos.</strong> Es el UUID que R4 pone en «Authorization»; con él sabemos que el
                aviso es de tu tienda.
                <NoticeToken
                  busy={busy}
                  onAsk={async (password, renew) => {
                    let token: string | null = null
                    await run(async () => {
                      token = (await call<{ token: string }>('/notice-token', 'POST', { password, renew })).token
                      if (renew) load()
                      return renew
                        ? { ok: true, text: 'Token nuevo. El cobro en línea quedó apagado hasta que R4 lo cambie de su lado.' }
                        : null
                    })
                    return token
                  }}
                />
              </li>
              <li>
                <strong>Registra la IP de CuadreFly</strong> en tu cuenta R4: Solicitudes → Gestión de IPs.
                {info.server_ip ? (
                  <dl className="dns-record">
                    <div>
                      <dt>IP (IPv4)</dt>
                      <dd>
                        <code>{info.server_ip}</code> <CopyButton value={info.server_ip} />
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <p className="hint">Pídenos la IP por WhatsApp.</p>
                )}
              </li>
              <li>
                <strong>Prueba la conexión.</strong> Le preguntamos la tasa del día a R4; no mueve dinero.
                <div className="domain-check">
                  <button
                    type="button"
                    className="btn small btn-outline"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const r = await call<{ ok: boolean; message: string }>('/test', 'POST')
                        return { ok: r.ok, text: r.message }
                      })
                    }
                  >
                    Probar conexión
                  </button>
                </div>
              </li>
              <li>
                <strong>Haz un Pago Móvil de prueba</strong> a {info.commerce_phone}, desde otro banco y por un monto pequeño.
                <div className="domain-check">
                  <button type="button" className="btn small btn-outline" disabled={busy} onClick={load}>
                    ¿Ya llegó?
                  </button>
                  <small className={info.last_event_at ? 'ok-text' : undefined} role="status">
                    {info.last_event_at ? `Último aviso de R4: ${when(info.last_event_at)}` : 'Todavía no llega ningún aviso de R4'}
                  </small>
                </div>
              </li>
            </ol>
          )}
          {canEdit && (
            <Toggle
              checked={info.online}
              onChange={(online) =>
                void run(async () => {
                  setInfo(await call<R4Info>('/online', 'PATCH', { online }))
                  return {
                    ok: true,
                    text: online ? 'Tu tienda ya cobra con Pago Móvil en línea.' : 'Cobro en línea apagado: los pedidos salen por WhatsApp.',
                  }
                })
              }
              label="Cobrar con Pago Móvil en la tienda"
              hint="Apagado, el pago se coordina por WhatsApp. Los que ya están pagando pueden terminar."
            />
          )}
        </>
      )}

      <div role="status" aria-live="polite" className="settings-status">
        {note && <span className={note.ok ? 'ok-text' : 'form-error'}>{note.text}</span>}
      </div>

      {info.connected && canEdit && !editing && (
        <div className="domain-actions">
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setEditing(true)
              setNote(null)
            }}
          >
            Cambiar datos
          </button>
          {leaving ? (
            <AskPassword
              label="Desconectar R4"
              busy={busy}
              onCancel={() => setLeaving(false)}
              onSubmit={async (password) => {
                const done = await run(async () => {
                  setInfo(await call<R4Info>('/disconnect', 'POST', { password }))
                  return { ok: true, text: 'R4 quedó desconectado. Los pedidos salen por WhatsApp.' }
                })
                if (done) setLeaving(false)
              }}
            />
          ) : (
            <button type="button" className="btn small btn-ghost" onClick={() => setLeaving(true)}>
              Desconectar
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function DataForm({
  info,
  busy,
  onSave,
  onCancel,
}: {
  info: R4Info
  busy: boolean
  onSave: (body: object) => Promise<boolean>
  onCancel?: () => void
}) {
  const [token, setToken] = useState('')
  const [phone, setPhone] = useState(info.commerce_phone ?? '')
  const [rif, setRif] = useState(info.rif ?? '')
  const [password, setPassword] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    await onSave({ password, commerce_token: token.trim() || null, commerce_phone: phone, rif })
    setPassword('')
  }

  return (
    <form className="domain-form" onSubmit={submit} noValidate>
      <label className="field">
        <span>Token Commerce {info.connected && '(vacío: se queda el actual)'}</span>
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={info.commerce_token ?? 'Te lo entrega R4'}
          autoComplete="off"
          data-1p-ignore
          spellCheck={false}
          maxLength={500}
        />
      </label>
      <div className="field-pair">
        <label className="field">
          <span>Teléfono del Pago Móvil del comercio</span>
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0412-555-1234" maxLength={20} autoComplete="off" />
        </label>
        <label className="field">
          <span>RIF</span>
          <input value={rif} onChange={(e) => setRif(e.target.value)} placeholder="J-40123456-7" maxLength={20} autoComplete="off" />
        </label>
      </div>
      <label className="field">
        <span>Tu contraseña de CuadreFly</span>
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <p className="hint">El token se guarda cifrado y no se vuelve a mostrar completo.</p>
      <div className="domain-actions">
        <button className="btn btn-primary" disabled={busy || !password || !phone.trim() || !rif.trim() || (!info.connected && !info.simulated && !token.trim())}>
          {busy ? 'Guardando…' : info.connected ? 'Guardar cambios' : 'Conectar R4'}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
    </form>
  )
}

/** Se muestra a pedido y con contraseña: quien lo tenga podría hacerse pasar por R4. */
function NoticeToken({ busy, onAsk }: { busy: boolean; onAsk: (password: string, renew: boolean) => Promise<string | null> }) {
  const [asking, setAsking] = useState<'see' | 'renew' | null>(null)
  const [token, setToken] = useState<string | null>(null)

  if (asking) {
    return (
      <div className="domain-check">
        {asking === 'renew' && <p className="hint">El actual dejará de servir y los avisos se cortan hasta que R4 ponga el nuevo.</p>}
        <AskPassword
          label={asking === 'see' ? 'Mostrar' : 'Crear otro'}
          busy={busy}
          onCancel={() => setAsking(null)}
          onSubmit={async (password) => {
            const found = await onAsk(password, asking === 'renew')
            if (found) {
              setToken(found)
              setAsking(null)
            }
          }}
        />
      </div>
    )
  }
  return token ? (
    <dl className="dns-record">
      <div>
        <dt>UUID</dt>
        <dd>
          <code>{token}</code> <CopyButton value={token} />
          <button type="button" className="btn small btn-ghost" onClick={() => setToken(null)}>
            Ocultar
          </button>
        </dd>
      </div>
    </dl>
  ) : (
    <div className="domain-check">
      <button type="button" className="btn small btn-outline" onClick={() => setAsking('see')}>
        Ver mi token de avisos
      </button>
      <button type="button" className="btn small btn-ghost" onClick={() => setAsking('renew')}>
        Crear otro
      </button>
    </div>
  )
}

function AskPassword({
  label,
  busy,
  onSubmit,
  onCancel,
}: {
  label: string
  busy: boolean
  onSubmit: (password: string) => Promise<void>
  onCancel: () => void
}) {
  const [password, setPassword] = useState('')
  return (
    <form
      className="ask-password"
      onSubmit={(e) => {
        e.preventDefault()
        void onSubmit(password).then(() => setPassword(''))
      }}
    >
      <label className="field">
        <span>Tu contraseña de CuadreFly</span>
        <input type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button className="btn btn-primary" disabled={busy || !password}>
        {label}
      </button>
      <button type="button" className="btn btn-ghost" onClick={onCancel}>
        Cancelar
      </button>
    </form>
  )
}
