import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { accountLooksRight, BANKS } from '../lib/banks'
import { usd } from '../lib/format'
import Drawer from './Drawer'
import { cents, money, Toggle } from './fields'
import { whereTo } from './riderCash'
import './ridersCash.css'

type Kind = 'none' | 'percent' | 'fixed'
type Rider = {
  id: string
  name: string
  has_account: boolean
  is_active: boolean
  cedula: string | null
  phone: string | null
  bank_code: string | null
  account: string | null
  payout_enabled: boolean
  commission_kind: Kind | null
  commission_value: number
}

const commissionText = (r: Rider) =>
  r.commission_kind === null
    ? 'Comisión de la tienda'
    : r.commission_kind === 'none'
      ? 'Sin comisión'
      : r.commission_kind === 'percent'
        ? `Comisión de ${money(r.commission_value).replace(/,00$/, '')} %`
        : `Comisión de ${usd(r.commission_value)} por entrega`

/** Motorizados: a dónde se les abona y qué comisión tienen. Incluye a los que no tienen cuenta. */
export default function RiderAccounts({ slug, refresh }: { slug: string; refresh: number }) {
  const url = `/api/panel/${encodeURIComponent(slug)}/settlements/riders`
  const [list, setList] = useState<Rider[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Rider | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api<Rider[]>(url, { auth: true })
      .then((r) => {
        setList(r)
        setError(null)
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar los motorizados.'))
  }, [url])
  useEffect(load, [load, refresh])

  async function add(e: FormEvent) {
    e.preventDefault()
    if (name.trim().length < 2) return setError('Escribe el nombre del motorizado.')
    setBusy(true)
    setError(null)
    try {
      const r = await api<Rider>(url, { auth: true, method: 'POST', body: JSON.stringify({ name: name.trim() }) })
      setName('')
      load()
      setEditing(r)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo agregar. Vuelve a intentar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card-section rider-accounts" aria-labelledby="riders-title">
      <h2 id="riders-title">Motorizados: abonos y comisión</h2>
      <p className="hint">A dónde les pagas y cuánto les retienes. El saldo de cada uno está en Caja, «Motorizados».</p>
      {!list && !error && <div className="skeleton-row" aria-busy="true" />}
      {list && list.length > 0 && (
        <ul className="loose-list">
          {list.map((r) => (
            <li key={r.id}>
              <span>
                <strong>
                  {r.name} {!r.has_account && <span className="pill">Sin cuenta</span>}{' '}
                  {!r.is_active && <span className="pill">Inactivo</span>}
                </strong>
                <small>{r.cedula ? `${whereTo(r)}${r.payout_enabled ? '' : ' · abonos apagados'}` : 'Faltan sus datos para abonarle'}</small>
                <small>{commissionText(r)}</small>
              </span>
              <button type="button" className="btn small btn-outline" aria-label={`Editar a ${r.name}`} onClick={() => setEditing(r)}>
                Editar
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="add-rider" onSubmit={add} noValidate>
        <label className="field">
          <span>Agregar a uno que no usa la app</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Nombre y apellido" autoComplete="off" />
        </label>
        <button className="btn btn-outline" disabled={busy}>
          Agregar
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {editing && (
        <EditRider
          url={`${url}/${editing.id}`}
          rider={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            load()
          }}
        />
      )}
    </section>
  )
}

function EditRider({ url, rider: r, onClose, onSaved }: { url: string; rider: Rider; onClose: () => void; onSaved: () => void }) {
  const [change, setChange] = useState(!r.cedula) // con datos guardados no se piden de nuevo
  const [method, setMethod] = useState<'phone' | 'account'>(r.account ? 'account' : 'phone')
  const [cedula, setCedula] = useState('')
  const [phone, setPhone] = useState('')
  const [bank, setBank] = useState('')
  const [account, setAccount] = useState('')
  const [enabled, setEnabled] = useState(r.payout_enabled || !r.cedula)
  const [kind, setKind] = useState<Kind | 'store'>(r.commission_kind ?? 'store')
  const [value, setValue] = useState(money(r.commission_value || null))
  const [active, setActive] = useState(r.is_active)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const digits = account.replace(/\D/g, '')
  const filled = Boolean(cedula.trim() || phone.trim() || digits)
  const sending = change && (filled || Boolean(r.cedula))

  async function save(e: FormEvent) {
    e.preventDefault()
    const commission = cents(value)
    if (sending) {
      if (!cedula.trim()) return setError('Escribe la cédula o el RIF de quien recibe.')
      if (method === 'phone' && !phone.trim()) return setError('Escribe su teléfono.')
      if (method === 'phone' && !bank) return setError('Elige el banco.')
      if (method === 'account' && digits.length !== 20) return setError(`La cuenta tiene 20 dígitos; escribiste ${digits.length}.`)
    }
    if ((kind === 'percent' || kind === 'fixed') && (!commission || commission > 10000))
      return setError('Revisa la comisión: escribe un número como 10 o 0,50.')
    setBusy(true)
    setError(null)
    try {
      await api(url, {
        auth: true,
        method: 'PATCH',
        body: JSON.stringify({
          is_active: active,
          payout_enabled: enabled && (sending || Boolean(r.cedula)),
          commission: kind === 'store' ? null : { kind, value: kind === 'none' ? 0 : commission },
          ...(sending && {
            payout: {
              method,
              cedula_rif: cedula,
              ...(method === 'phone' ? { phone_pagomovil: phone, bank_code: bank } : { account: digits }),
            },
          }),
        }),
      })
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar. Vuelve a intentar.')
      setBusy(false)
    }
  }

  return (
    <Drawer title={r.name} onClose={onClose} busy={busy}>
      <form className="settings-form" onSubmit={save} noValidate>
        <h3>Cómo recibe los abonos</h3>
        {!change ? (
          <>
            <p>
              {whereTo(r)}
              <br />
              Cédula o RIF {r.cedula}
            </p>
            <button type="button" className="btn btn-outline" onClick={() => setChange(true)}>
              Cambiar datos
            </button>
          </>
        ) : (
          <>
            <div className="seg" role="group" aria-label="Forma de abono">
              <button type="button" aria-pressed={method === 'phone'} onClick={() => setMethod('phone')}>
                Por teléfono
              </button>
              <button type="button" aria-pressed={method === 'account'} onClick={() => setMethod('account')}>
                Por cuenta
              </button>
            </div>
            <label className="field">
              <span>Cédula o RIF del titular</span>
              <input value={cedula} onChange={(e) => setCedula(e.target.value)} placeholder="V-12345678" maxLength={15} autoComplete="off" />
            </label>
            {method === 'phone' ? (
              <>
                <label className="field">
                  <span>Teléfono afiliado</span>
                  <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0414-555-1234" maxLength={20} autoComplete="off" />
                </label>
                <label className="field">
                  <span>Banco</span>
                  <select value={bank} onChange={(e) => setBank(e.target.value)}>
                    <option value="" disabled>
                      Elegir…
                    </option>
                    {BANKS.map(([code, label]) => (
                      <option key={code} value={code}>
                        {code} · {label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <label className="field">
                <span>Número de cuenta</span>
                <input inputMode="numeric" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="20 dígitos" maxLength={30} autoComplete="off" />
                {digits.length === 20 && !accountLooksRight(digits) && (
                  <small className="form-error">Los dígitos de control no cuadran. Compárala otra vez con la del motorizado.</small>
                )}
              </label>
            )}
          </>
        )}
        <Toggle checked={enabled} onChange={setEnabled} label="Permitir abonos por R4" hint="Apagado, solo se le paga por fuera." />

        <h3>Comisión por entrega</h3>
        <div className="field-pair">
          <label className="field">
            <span>Cuánto le retienes</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as Kind | 'store')}>
              <option value="store">Lo mismo que a todos</option>
              <option value="none">Nada</option>
              <option value="percent">Un porcentaje</option>
              <option value="fixed">Un monto fijo</option>
            </select>
          </label>
          {(kind === 'percent' || kind === 'fixed') && (
            <label className="field">
              <span>{kind === 'percent' ? 'Porcentaje' : 'Monto por entrega'}</span>
              <span className={kind === 'percent' ? 'input-suffix' : 'input-prefix'}>
                {kind === 'fixed' && '$'}
                <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === 'percent' ? '10' : '0,50'} />
                {kind === 'percent' && '%'}
              </span>
            </label>
          )}
        </div>
        {!r.has_account && (
          <Toggle checked={active} onChange={setActive} label="Trabaja con nosotros" hint="Apagado, no aparece al asignar pedidos. Su saldo no se pierde." />
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Guardando…' : 'Guardar'}
        </button>
      </form>
    </Drawer>
  )
}
