import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError } from './lib/api'
import { bs } from './lib/format'

/** Banco simulado (solo demo local): manda un Pago Móvil como lo avisaría R4. */
export default function DevBank() {
  const [slug, setSlug] = useState('laesquina')
  const [cedula, setCedula] = useState('V-12345678')
  const [phone, setPhone] = useState('0414-555-0000')
  const [amount, setAmount] = useState('')
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function send(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setResult(null)
    const clean = amount.trim().replace(/\./g, '').replace(',', '.')
    if (!/^\d+(\.\d{1,2})?$/.test(clean)) {
      setError('Escribe el monto en Bs, por ejemplo 7.474,40')
      return
    }
    setBusy(true)
    try {
      const cents = Math.round(Number(clean) * 100)
      const r = await api<{ reference: string }>('/api/dev/r4/pago-movil', {
        method: 'POST',
        body: JSON.stringify({ slug, cedula, payer_phone: phone, amount_bs_cents: cents }),
      })
      setResult(`Pago enviado: ${bs(cents)}, referencia ${r.reference}, desde el ${phone}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'El simulador no respondió.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <form className="login-card" onSubmit={send}>
        <p className="brand-word">Simulador de R4 · solo demo</p>
        <h1>Banco del cliente</h1>
        <p className="hint">
          Envía un Pago Móvil a una tienda como si viniera del banco. Úsalo con otra cédula o con otro monto para mostrar
          un pago «sin pedido».
        </p>
        <label>
          Tienda
          <input value={slug} onChange={(e) => setSlug(e.target.value)} />
        </label>
        <label>
          Cédula de quien paga
          <input value={cedula} onChange={(e) => setCedula(e.target.value)} />
        </label>
        <label>
          Teléfono de quien paga
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label>
          Monto en Bs
          <input inputMode="decimal" placeholder="7.474,40" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        {error && <p className="form-error">{error}</p>}
        {result && <p className="form-ok">{result}</p>}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Enviando…' : 'Enviar Pago Móvil'}
        </button>
        <Link to="/">Volver</Link>
      </form>
      <Outgoing slug={slug} />
    </main>
  )
}

type Mode = 'approve' | 'reject' | 'wait'
type Outcome = 'paid' | 'rejected' | 'returned'
type Outgoing = { id: string; status: string; amount_ves_cents: number; reference: string | null }

const MODES: [Mode, string][] = [
  ['approve', 'Aprobarlos al momento'],
  ['reject', 'Rechazarlos: datos inválidos'],
  ['wait', 'No contestar: quedan en espera'],
]
const STATUS: Record<string, string> = {
  processing: 'En espera',
  paid: 'Pagado',
  failed: 'Rechazado',
  reversed: 'Devuelto',
}

/** Lado del banco en los pagos a motorizados: qué contesta a los próximos y respuesta a los que esperan. */
function Outgoing({ slug }: { slug: string }) {
  const [mode, setMode] = useState<Mode>('approve')
  const [list, setList] = useState<Outgoing[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await api<{ mode: Mode; payouts: Outgoing[] }>(`/api/dev/r4/payouts?slug=${encodeURIComponent(slug)}`)
      setMode(r.mode)
      setList(r.payouts)
      setError(null)
    } catch (err) {
      setList([])
      setError(err instanceof ApiError ? err.message : 'El simulador no respondió.')
    }
  }, [slug])

  useEffect(() => {
    const first = setTimeout(load, 300) // espera a que terminen de escribir la tienda
    const every = setInterval(load, 5000)
    return () => {
      clearTimeout(first)
      clearInterval(every)
    }
  }, [load])

  async function post(path: string, body: object) {
    try {
      await api(`/api/dev/r4/payouts/${path}`, { method: 'POST', body: JSON.stringify({ slug, ...body }) })
      // El aviso se procesa justo después de responder.
      await new Promise((done) => setTimeout(done, 400))
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'El simulador no respondió.')
    }
  }
  const answer = (id: string, outcome: Outcome) => post(`${id}/answer`, { outcome })

  return (
    <section className="login-card" aria-label="Pagos a motorizados">
      <p className="brand-word">Simulador de R4 · solo demo</p>
      <h2>Pagos a motorizados</h2>
      <fieldset className="bank-modes">
        <legend>Con los próximos pagos de esta tienda, el banco debe:</legend>
        {MODES.map(([value, label]) => (
          <label key={value}>
            <input type="radio" name="modo" checked={mode === value} onChange={() => post('mode', { mode: value })} />
            {label}
          </label>
        ))}
      </fieldset>
      {error && <p className="form-error">{error}</p>}
      {!error && list.length === 0 && <p className="hint">Aún no hay pagos enviados.</p>}
      <ul className="bank-payouts">
        {list.map((p) => (
          <li key={p.id}>
            <strong>{bs(p.amount_ves_cents)}</strong>
            <span>
              {STATUS[p.status] ?? p.status}
              {p.reference && ` · Ref. ${p.reference}`}
            </span>
            {p.status === 'processing' && (
              <div>
                <button className="btn btn-primary" onClick={() => answer(p.id, 'paid')}>
                  Confirmar
                </button>
                <button className="btn btn-ghost" onClick={() => answer(p.id, 'rejected')}>
                  Rechazar
                </button>
              </div>
            )}
            {p.status === 'paid' && (
              <div>
                <button className="btn btn-ghost" onClick={() => answer(p.id, 'returned')}>
                  Devolver el dinero
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
