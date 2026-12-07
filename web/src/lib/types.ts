export type Zone = {
  id: string
  name: string
  fee_usd_cents: number
  fee_bs_cents: number
  eta_minutes: number
}

export type Store = {
  slug: string
  name: string
  tagline: string | null
  cuisine: string | null
  logo_url: string | null
  cover_url: string | null
  brand_color: string
  whatsapp: string | null
  address: string | null
  city: string | null
  payment_mode: 'whatsapp' | 'r4'
  delivery_enabled: boolean
  pickup_enabled: boolean
  scheduling_enabled: boolean
  prep_minutes: number
  min_order_usd_cents: number
  free_delivery_from_usd_cents: number | null
  is_open: boolean
  next_open_at: string | null
  closed_message: string | null
  zones: Zone[]
  online_payment: boolean
  payment_simulator: boolean
}

export type ProductCard = {
  id: string
  name: string
  description: string | null
  price_usd_cents: number
  price_bs_cents: number
  image_url: string | null
  is_available: boolean
  tags: string[]
  has_options: boolean
}

export type Category = { id: string; name: string; products: ProductCard[] }

export type Storefront = {
  store: Store
  rate: { value: string; day: string }
  categories: Category[]
}

export type Option = {
  id: string
  name: string
  price_delta_usd_cents: number
  price_delta_bs_cents: number
  is_available: boolean
}

export type OptionGroup = {
  id: string
  name: string
  min_select: number
  max_select: number
  required: boolean
  options: Option[]
}

export type ProductDetail = ProductCard & { option_groups: OptionGroup[] }

export type StoreAccess = { slug: string; name: string; brand_color: string; role: string }
export type Me = { email: string; full_name: string; is_superadmin: boolean; stores: StoreAccess[] }
