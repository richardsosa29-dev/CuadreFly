import { useState, type FormEvent } from 'react'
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
    </main>
  )
}
