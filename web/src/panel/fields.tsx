/* Piezas comunes de los formularios de ajustes. */

// Montos como texto («1,50») para escribir con coma. NaN: lo escrito no es un monto.
export const money = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','))
export function cents(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace(',', '.')
  if (!clean) return null
  const value = Number(clean)
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : NaN
}

/** Como `cents`, pero también entiende los puntos de miles: «7.474,40». Para montos en Bs. */
export function bigCents(text: string): number | null {
  const t = text.trim()
  return cents(t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t)
}

/** Identifica un envío para que un doble clic no lo repita. `crypto.randomUUID` no existe sin https (red local). */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  hint: string
}) {
  return (
    <label className="toggle-row">
      <span className="toggle-text">
        <strong>{label}</strong>
        <small className="hint">{hint}</small>
      </span>
      <input type="checkbox" role="switch" className="toggle" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}
