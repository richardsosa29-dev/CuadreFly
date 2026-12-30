/* Piezas comunes de los formularios de ajustes. */

// Montos como texto («1,50») para escribir con coma. NaN: lo escrito no es un monto.
export const money = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','))
export function cents(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace(',', '.')
  if (!clean) return null
  const value = Number(clean)
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : NaN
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
