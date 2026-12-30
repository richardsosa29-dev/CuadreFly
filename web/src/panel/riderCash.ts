/** Formas y textos del cuadre de motorizados, compartidos por sus pantallas. */
import { bankName } from '../lib/banks'

export type CashHeld = { usd_cents: number; bs_cents: number; value_usd_cents: number }

export type RiderRow = {
  rider_id: string
  name: string
  is_active: boolean
  payout_enabled: boolean
  rides: number
  gross_usd_cents: number
  commission_usd_cents: number
  tips_usd_cents: number
  earned_usd_cents: number
  cash: CashHeld
  net_usd_cents: number
  net_bs_cents: number | null
}

export type Settlements = {
  from_day: string
  to_day: string
  rate: string | null
  rate_day: string | null
  riders: RiderRow[]
  unassigned: { id: string; number: number; delivered_at: string; gross_usd_cents: number }[]
}

export type Destination = { cedula: string; phone: string | null; bank_code: string | null; account: string | null }

export type Payout = {
  id: string
  rider_id: string
  rider_name: string
  status: 'draft' | 'approved' | 'processing' | 'paid' | 'failed' | 'reversed'
  amount_usd_cents: number
  amount_ves_cents: number | null
  destination: Destination
  data_changed_recently: boolean
  r4_reference: string | null
  bank_response_code: string | null
  bank_message: string | null
  review_note: string | null
  concept: string | null
  can_resolve: boolean
  sent_at: string | null
  closed_at: string | null
}

export type Batch = {
  id: string
  status: Payout['status'] | 'partial'
  created_at: string
  approved_at: string | null
  approved_by: string | null
  rate: string | null
  rate_day: string | null
  total_usd_cents: number
  total_ves_cents: number | null
  payouts: Payout[]
}

export type Skipped = { rider_id: string; name: string; reason: string }
export type Payouts = { available: boolean; simulated: boolean; can_approve: boolean; batches: Batch[] }

export const PAYOUT_STATUS: Record<Payout['status'], [label: string, pill: string]> = {
  draft: ['Por autorizar', ''],
  approved: ['Por salir', ''],
  processing: ['Procesando', 'pill-wait'],
  paid: ['Pagado', 'pill-paid'],
  failed: ['Rechazado', 'pill-warn'],
  reversed: ['Devuelto', 'pill-warn'],
}

/** «Banesco (0134) · 0414-555-1234» o «Cuenta 0102…6670 · Banco de Venezuela (0102)». */
export const whereTo = (d: Pick<Destination, 'phone' | 'bank_code' | 'account'>) =>
  d.account ? `Cuenta ${d.account} · ${bankName(d.bank_code)}` : `${d.phone} · ${bankName(d.bank_code)}`

const fmt = new Intl.DateTimeFormat('es-VE', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'America/Caracas',
})
export const when = (iso: string) => fmt.format(new Date(iso))
