import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import type { DomainInfo, DomainStatus } from '../lib/types'

export const DOMAIN_STATUS: Record<DomainStatus, { label: string; className: string }> = {
  pending: { label: 'Esperando aprobación', className: 'pill' },
  active: { label: 'Activo', className: 'pill pill-paid' },
  rejected: { label: 'Rechazado', className: 'pill pill-warn' },
}

// Terminaciones de dos partes (mirestaurante.com.ve): el nombre del registro es lo que va antes de las tres últimas.
const SECOND_LEVEL = new Set(['com', 'net', 'org', 'gob', 'edu', 'co', 'web', 'info', 'mil'])

/** Lo que va en «Nombre» del registro CNAME: «pedidos» para pedidos.mirestaurante.com, «@» para el dominio solo. */
export function recordName(domain: string): string {
  const labels = domain.split('.')
  const zone = labels.length >= 3 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2
  return labels.length > zone ? labels.slice(0, -zone).join('.') : '@'
}

export function when(iso: string | null) {
  if (!iso) return ''
  return new Date(iso).toLocaleString('es-VE', { dateStyle: 'medium', timeStyle: 'short' })
}

type Note = { kind: 'ok' | 'bad'; text: string }

/** «Mi tienda» → Dominio propio: pedirlo, los pasos del CNAME y en qué va la aprobación. */
export default function DomainSettings({ slug }: { slug: string }) {
  const base = `/api/panel/${encodeURIComponent(slug)}/settings/domain`
  const [info, setInfo] = useState<DomainInfo | null>(null)
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<'save' | 'check' | 'remove' | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)

  useEffect(() => {
    api<DomainInfo>(base, { auth: true })
      .then(setInfo)
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : 'No pudimos cargar tu dominio.'))
  }, [base])

  async function run(kind: 'save' | 'check' | 'remove', init: RequestInit, path = base) {
    setBusy(kind)
    setNote(null)
    try {
      const updated = await api<DomainInfo>(path, { ...init, auth: true })
      setInfo(updated)
      return updated
    } catch (e) {
      setNote({ kind: 'bad', text: e instanceof ApiError ? e.message : 'No se pudo completar. Intenta de nuevo.' })
      return null
    } finally {
      setBusy(null)
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!draft.trim()) return
    const updated = await run('save', { method: 'PUT', body: JSON.stringify({ domain: draft.trim() }) })
    if (updated) {
      setEditing(false)
      setNote({ kind: 'ok', text: 'Guardado. Ahora crea el registro CNAME del paso 1.' })
    }
  }

  async function check() {
    const updated = await run('check', { method: 'POST' }, `${base}/check`)
    if (updated?.check_message) setNote({ kind: updated.dns_ok ? 'ok' : 'bad', text: updated.check_message })
  }

  async function remove() {
    if (!info?.domain) return
    const home = info.default_url.replace('https://', '')
    if (!window.confirm(`¿Quitar ${info.domain}? Tu tienda seguirá en ${home}.`)) return
    if (await run('remove', { method: 'DELETE' })) setNote({ kind: 'ok', text: 'Dominio quitado.' })
  }

  if (!info) {
    return loadError ? (
      <p className="notice notice-closed">{loadError}</p>
    ) : (
      <div className="skeleton-row tall" aria-busy="true" />
    )
  }

  return (
    <section className="card-section domain-settings" aria-labelledby="domain-title">
      <div className="domain-head">
        <h3 id="domain-title">Dominio propio</h3>
        {info.status && <span className={DOMAIN_STATUS[info.status].className}>{DOMAIN_STATUS[info.status].label}</span>}
      </div>
      <p className="hint">
        Tu tienda ya está en <a href={info.default_url}>{info.default_url.replace('https://', '')}</a>. También puede abrir
        en un dominio tuyo, como <strong>pedidos.turestaurante.com</strong>.
      </p>

      {!info.domain || editing ? (
        <form className="domain-form" onSubmit={save} noValidate>
          <label className="field">
            <span>Tu dominio</span>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="pedidos.turestaurante.com"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={253}
            />
          </label>
          <p className="hint">
            Mejor un subdominio (<em>pedidos.</em>, <em>menu.</em>…): así tu página web principal sigue igual.
          </p>
          <div className="domain-actions">
            <button className="btn btn-primary" disabled={!draft.trim() || busy === 'save'}>
              {busy === 'save' ? 'Guardando…' : 'Conectar dominio'}
            </button>
            {editing && (
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>
                Cancelar
              </button>
            )}
          </div>
        </form>
      ) : (
        <DomainSteps info={info} checking={busy === 'check'} onCheck={check} />
      )}

      <div role="status" aria-live="polite" className="settings-status">
        {note && <span className={note.kind === 'ok' ? 'ok-text' : 'form-error'}>{note.text}</span>}
      </div>

      {info.domain && !editing && (
        <div className="domain-actions">
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setDraft(info.domain ?? '')
              setEditing(true)
              setNote(null)
            }}
          >
            Cambiar dominio
          </button>
          <button type="button" className="btn small btn-ghost" disabled={busy === 'remove'} onClick={remove}>
            Quitar dominio
          </button>
        </div>
      )}
    </section>
  )
}

function DomainSteps({ info, checking, onCheck }: { info: DomainInfo; checking: boolean; onCheck: () => void }) {
  const domain = info.domain!
  const name = recordName(domain)

  return (
    <ol className="domain-steps">
      <li>
        <strong>Crea un registro CNAME</strong> donde compraste el dominio (GoDaddy, Namecheap, Cloudflare, NIC.ve…):
        <dl className="dns-record">
          <div>
            <dt>Tipo</dt>
            <dd>
              <code>CNAME</code>
            </dd>
          </div>
          <div>
            <dt>Nombre</dt>
            <dd>
              <code>{name}</code> <CopyButton value={name} />
            </dd>
          </div>
          <div>
            <dt>Destino</dt>
            <dd>
              <code>{info.target}</code> <CopyButton value={info.target} />
            </dd>
          </div>
        </dl>
        {name === '@' && (
          <p className="hint">
            Muchos proveedores no aceptan un CNAME en el dominio solo. Si el tuyo no lo acepta, usa un registro ALIAS o
            ANAME con el mismo destino, o conecta mejor un subdominio como pedidos.{domain}.
          </p>
        )}
      </li>
      <li>
        <strong>Comprueba que ya apunta a CuadreFly.</strong> El cambio puede tardar desde minutos hasta unas horas.
        <div className="domain-check">
          <button type="button" className="btn small" disabled={checking} onClick={onCheck}>
            {checking ? 'Comprobando…' : 'Comprobar ahora'}
          </button>
          {info.dns_ok !== null && (
            <small className={info.dns_ok ? 'ok-text' : 'form-error'}>
              {info.dns_ok ? 'Apunta bien' : 'Todavía no apunta'} · {when(info.checked_at)}
            </small>
          )}
        </div>
      </li>
      <li>
        <strong>Nosotros activamos el candado (HTTPS).</strong>{' '}
        {info.status === 'active' ? (
          <>
            Activo desde el {when(info.approved_at)}; tu tienda abre en{' '}
            <a href={`https://${domain}`} target="_blank" rel="noreferrer">
              {domain}
            </a>
            .
          </>
        ) : info.status === 'rejected' ? (
          <span className="form-error">No pudimos activarlo: {info.note}</span>
        ) : (
          'Cuando tu dominio apunte bien, el equipo de CuadreFly lo revisa y lo activa, normalmente el mismo día.'
        )}
      </li>
    </ol>
  )
}

export function CopyButton({ value }: { value: string }) {
  const [done, setDone] = useState(false)
  if (!navigator.clipboard) return null
  return (
    <button
      type="button"
      className="btn small btn-ghost copy-btn"
      aria-label={`Copiar ${value}`}
      onClick={() =>
        navigator.clipboard.writeText(value).then(
          () => {
            setDone(true)
            window.setTimeout(() => setDone(false), 1500)
          },
          () => {},
        )
      }
    >
      {done ? 'Copiado' : 'Copiar'}
    </button>
  )
}
