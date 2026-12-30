import { useCallback, useEffect, useState, type FormEvent } from 'react'
import TempPasswordDialog from '../admin/TempPasswordDialog'
import { api, ApiError } from '../lib/api'
import { EmailCodeCard } from './LoginCode'
import RiderAccounts from './RiderAccounts'
import { ROLE_LABELS, type Role } from './roles'
import './settings.css'

type StaffRole = Exclude<Role, 'superadmin'>
type Member = {
  id: string
  full_name: string
  email: string
  role: StaffRole
  is_you: boolean
  pending_first_login: boolean
  other_stores: boolean
  can_edit: boolean
  can_reset_password: boolean
}
type Team = { members: Member[]; assignable_roles: StaffRole[] }
type Secret = { email: string; password: string; title: string; intro: string }

const ROLE_HINTS: Record<StaffRole, string> = {
  owner: 'Todo, también el equipo y la configuración de la tienda.',
  manager: 'Todo menos agregar dueños o gerentes.',
  cashier: 'Pedidos (también el pedido manual y cancelar), pagos y agotados.',
  kitchen: 'Ve los pedidos, los prepara y marca platos agotados.',
  rider: 'No entra al panel. En su teléfono ve solo las entregas que le asignes, con la ruta y qué cobrar.',
}

/** «Equipo»: quién entra al panel de la tienda y con qué puesto. La API aplica las mismas reglas. */
export default function TeamSettings({
  slug,
  role,
  storeName,
  riders,
}: {
  slug: string
  role: Role
  storeName: string
  riders: boolean
}) {
  const [team, setTeam] = useState<Team | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [secret, setSecret] = useState<Secret | null>(null)
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const base = `/api/panel/${encodeURIComponent(slug)}/team`

  const load = useCallback(() => {
    api<Team>(base, { auth: true })
      .then((t) => {
        setTeam(t)
        setLoadError(null)
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : 'No pudimos cargar el equipo.'))
  }, [base])

  useEffect(load, [load])

  if (!team) {
    return loadError ? (
      <p className="notice notice-closed">{loadError}</p>
    ) : (
      <div className="skeleton-row tall" aria-busy="true" />
    )
  }

  return (
    <section className="settings team-settings">
      <div className="page-intro">
        <div>
          <p className="hint">
            Quién entra al panel de {storeName} y qué puede hacer. Cada persona entra con su propio correo, así queda
            claro quién hizo qué.
          </p>
        </div>
      </div>

      <div role="status" aria-live="polite" className="team-note">
        {note && <p className={note.kind === 'ok' ? 'ok-text' : 'form-error'}>{note.text}</p>}
      </div>

      <AddMember
        base={base}
        roles={team.assignable_roles}
        storeName={storeName}
        onAdded={(res) => {
          load()
          if (res.temp_password) {
            setNote(null)
            setSecret({
              email: res.member.email,
              password: res.temp_password,
              title: `${res.member.full_name} ya está en el equipo`,
              intro: `Pásale su correo y esta contraseña temporal. Entra en ${
                res.member.role === 'rider' ? `${window.location.host}/moto desde su teléfono` : 'el panel de CuadreFly'
              } y al primer ingreso tendrá que cambiarla.`,
            })
          } else {
            setNote({
              kind: 'ok',
              text: `${res.member.email} ya tenía cuenta en CuadreFly: entra con su contraseña de siempre y ahora también verá ${storeName}.`,
            })
          }
        }}
      />

      <section className="card-section" aria-labelledby="team-list-title">
        <h2 id="team-list-title">
          Personas con acceso <span className="team-count">{team.members.length}</span>
        </h2>
        <ul className="team-list">
          {team.members.map((m) => (
            <MemberRow
              key={m.id}
              base={base}
              member={m}
              roles={team.assignable_roles}
              onChanged={(text) => {
                setNote({ kind: 'ok', text })
                load()
              }}
              onError={(text) => setNote({ kind: 'error', text })}
              onPassword={(password) =>
                setSecret({
                  email: m.email,
                  password,
                  title: `Nueva contraseña para ${m.full_name}`,
                  intro: 'La anterior ya no sirve. Pásale esta contraseña temporal: al entrar tendrá que cambiarla.',
                })
              }
            />
          ))}
        </ul>
        {role === 'manager' && (
          <p className="hint">Como gerente puedes agregar y cambiar a caja, cocina y motorizados. Los dueños y gerentes los maneja el dueño.</p>
        )}
      </section>

      {riders && <RiderAccounts slug={slug} refresh={team.members.length} />}

      <EmailCodeCard />

      {secret && (
        <TempPasswordDialog
          email={secret.email}
          storeName={storeName}
          password={secret.password}
          title={secret.title}
          intro={secret.intro}
          onClose={() => setSecret(null)}
        />
      )}
    </section>
  )
}

type Added = { member: Member; existing_user: boolean; temp_password: string | null }

function AddMember({
  base,
  roles,
  storeName,
  onAdded,
}: {
  base: string
  roles: StaffRole[]
  storeName: string
  onAdded: (res: Added) => void
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<StaffRole>(roles.includes('cashier') ? 'cashier' : roles[0])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (name.trim().length < 2) return setError('Escribe el nombre de la persona.')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setError('Escribe un correo válido.')
    setBusy(true)
    try {
      const res = await api<Added>(base, {
        auth: true,
        method: 'POST',
        body: JSON.stringify({ full_name: name.trim(), email: email.trim(), role }),
      })
      setName('')
      setEmail('')
      onAdded(res)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No pudimos agregarla. Vuelve a intentar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card-section team-add" onSubmit={submit} noValidate aria-labelledby="team-add-title">
      <h2 id="team-add-title">Agregar a alguien</h2>
      <div className="field-pair">
        <label className="field">
          <span>Nombre</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={120} />
        </label>
        <label className="field">
          <span>Correo</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={254}
          />
        </label>
      </div>
      <fieldset className="choice-list team-roles">
        <legend>Puesto</legend>
        {roles.map((r) => (
          <label key={r} className={`choice ${role === r ? 'selected' : ''}`}>
            <input type="radio" name="team-role" value={r} checked={role === r} onChange={() => setRole(r)} />
            <span>
              <strong>{ROLE_LABELS[r]}</strong>
              <small>{ROLE_HINTS[r]}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="team-add-actions">
        <p className="hint">
          Si no tiene cuenta, te damos una contraseña temporal para pasársela. Si ya usa CuadreFly en otro comercio, solo
          se le suma {storeName}.
        </p>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Agregando…' : 'Agregar al equipo'}
        </button>
      </div>
    </form>
  )
}

function MemberRow({
  base,
  member: m,
  roles,
  onChanged,
  onError,
  onPassword,
}: {
  base: string
  member: Member
  roles: StaffRole[]
  onChanged: (text: string) => void
  onError: (text: string) => void
  onPassword: (password: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'remove' | 'reset' | null>(null)
  const url = `${base}/${m.id}`

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true)
    try {
      return await fn()
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'No se pudo hacer el cambio. Vuelve a intentar.')
      return undefined
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  const changeRole = (role: StaffRole) =>
    run(async () => {
      await api(url, { auth: true, method: 'PATCH', body: JSON.stringify({ role }) })
      onChanged(`${m.full_name} ahora es ${ROLE_LABELS[role].toLowerCase()}.`)
    })

  const remove = () =>
    run(async () => {
      await api(url, { auth: true, method: 'DELETE' })
      onChanged(`${m.full_name} ya no tiene acceso a esta tienda.`)
    })

  const reset = () =>
    run(async () => {
      const res = await api<{ temp_password: string }>(`${url}/reset-password`, { auth: true, method: 'POST' })
      onPassword(res.temp_password)
    })

  // El puesto actual siempre aparece, aunque quien mira no pueda darlo.
  const options = roles.includes(m.role) ? roles : [m.role, ...roles]

  return (
    <li className="team-row">
      <span className="user-avatar" aria-hidden="true">
        {m.full_name.charAt(0)}
      </span>
      <div className="team-who">
        <strong>
          {m.full_name} {m.is_you && <span className="pill">Tú</span>}
        </strong>
        <small>{m.email}</small>
        <span className="team-flags">
          {m.pending_first_login && <span className="pill pill-warn">Aún no entra</span>}
          {m.other_stores && <span className="pill">También en otro comercio</span>}
        </span>
      </div>

      <div className="team-role">
        {m.can_edit ? (
          <label className="field">
            <span className="visually-hidden">Puesto de {m.full_name}</span>
            <select value={m.role} disabled={busy} onChange={(e) => void changeRole(e.target.value as StaffRole)}>
              {options.map((r) => (
                <option key={r} value={r} disabled={!roles.includes(r)}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="team-role-label">{ROLE_LABELS[m.role]}</span>
        )}
      </div>

      {m.can_edit && (
        <div className="team-actions">
          {confirm ? (
            <>
              <span className="team-confirm">
                {confirm === 'remove' ? '¿Quitarle el acceso?' : '¿Generar otra contraseña? La actual dejará de servir.'}
              </span>
              <button
                type="button"
                className={`btn small ${confirm === 'remove' ? 'btn-danger' : 'btn-primary'}`}
                disabled={busy}
                onClick={() => void (confirm === 'remove' ? remove() : reset())}
              >
                {confirm === 'remove' ? 'Sí, quitar' : 'Sí, generar'}
              </button>
              <button type="button" className="btn small btn-ghost" disabled={busy} onClick={() => setConfirm(null)}>
                Cancelar
              </button>
            </>
          ) : (
            <>
              {m.can_reset_password && (
                <button type="button" className="btn small btn-ghost" disabled={busy} onClick={() => setConfirm('reset')}>
                  Nueva contraseña
                </button>
              )}
              <button type="button" className="btn small btn-ghost" disabled={busy} onClick={() => setConfirm('remove')}>
                Quitar
              </button>
            </>
          )}
        </div>
      )}
    </li>
  )
}
