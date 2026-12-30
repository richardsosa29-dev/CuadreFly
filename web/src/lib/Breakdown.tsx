import { usd } from './format'

export type Breakdown = {
  fee_usd_cents: number
  base_usd_cents: number
  distance_usd_cents: number
  time_usd_cents: number
  zone_usd_cents: number
  zone_name: string | null
  dynamic_usd_cents: number
  surge_multiplier: number
  rain_pct: number
  night_pct: number
  factor: number
  subsidy_usd_cents: number
  minimum_usd_cents: number
}

/** De dónde sale el precio del delivery. Las líneas suman exactamente el total. */
export function BreakdownList({ b }: { b: Breakdown }) {
  const why = [b.surge_multiplier > 1 && 'alta demanda', b.rain_pct > 0 && 'lluvia', b.night_pct > 0 && 'horario nocturno'].filter(Boolean)
  const lines: [string, number][] = [
    ['Tarifa base', b.base_usd_cents],
    ['Distancia adicional', b.distance_usd_cents],
    ['Tiempo de viaje', b.time_usd_cents],
    [`Zona: ${b.zone_name}`, b.zone_usd_cents],
    [`Recargo por ${why.join(', ')} (×${b.factor.toLocaleString('es-VE')})`, b.dynamic_usd_cents],
    ['Paga el restaurante', -b.subsidy_usd_cents],
    ['Ajuste a la tarifa mínima', b.minimum_usd_cents],
  ]
  return (
    <dl className="breakdown">
      {lines
        .filter(([, cents]) => cents !== 0)
        .map(([label, cents]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{cents < 0 ? `−${usd(-cents)}` : usd(cents)}</dd>
          </div>
        ))}
    </dl>
  )
}
