import { cents } from '../panel/fields'

export const isCash = (method: string) => method === 'efectivo_usd' || method === 'efectivo_bs'

/** El monto en centavos, o null si no aplica o se dejó vacío. NaN si está mal escrito. */
export const tendered = (method: string, delivery: boolean, text: string) => (delivery && isCash(method) ? cents(text) : null)

/** «¿Con cuánto pagas?»: con esto el motorizado sale con el vuelto listo. */
export default function CashTendered({
  method,
  label,
  value,
  onChange,
}: {
  method: string
  label: string
  value: string
  onChange: (v: string) => void
}) {
  const dollars = method === 'efectivo_usd'
  return (
    <label className="field">
      <span>
        {label} <span className="optional">(opcional)</span>
      </span>
      <span className="cash-tendered">
        <b aria-hidden="true">{dollars ? '$' : 'Bs'}</b>
        <input
          inputMode="decimal"
          autoComplete="off"
          maxLength={12}
          placeholder={dollars ? '20,00' : '5000,00'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
    </label>
  )
}
