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
  template: string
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
  /** Delivery por ruta: el cliente marca su pin. null: la tienda cobra por zonas. */
  gps: { lat: number; lng: number; radius_km: number } | null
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
export type Me = {
  email: string
  full_name: string
  is_superadmin: boolean
  must_change_password: boolean
  /** Código por correo al entrar; «unavailable»: la plataforma no tiene correo configurado. */
  email_code: 'required' | 'on' | 'off' | 'unavailable'
  stores: StoreAccess[]
}

// --- Superadmin -----------------------------------------------------------------

export type TenantStatus = 'trial' | 'active' | 'payment_due' | 'suspended' | 'onboarding'

export type TenantRow = {
  slug: string
  name: string
  brand_color: string
  city: string | null
  plan: 'esencial' | 'pro' | 'completo'
  status: TenantStatus
  payment_mode: 'whatsapp' | 'r4'
  products: number
  orders: number
  owners: string[]
  custom_domain: string | null
  domain_status: DomainStatus | null
}

// --- Dominio propio -------------------------------------------------------------

export type DomainStatus = 'pending' | 'active' | 'rejected'

export type DomainInfo = {
  domain: string | null
  status: DomainStatus | null
  note: string | null
  dns_ok: boolean | null
  checked_at: string | null
  approved_at: string | null
  target: string
  default_url: string
  check_message: string | null
}

export type DomainRow = DomainInfo & { slug: string; name: string; tenant_status: TenantStatus }

export type TenantCreate = {
  name: string
  slug: string
  brand_color: string
  cuisine: string
  city: string
  whatsapp: string
  plan: TenantRow['plan']
  owner_name: string
  owner_email: string
  link_existing_user: boolean
}

export type TenantCreated = {
  tenant: TenantRow
  owner_email: string
  existing_user: boolean
  temp_password: string | null
}

// --- Importar menú --------------------------------------------------------------

export type ImportRow = {
  line: number
  category: string
  name: string
  price_usd_cents: number | null
  action: 'create' | 'update' | 'unchanged' | 'error'
  changes: string[]
  error: string | null
}

export type ImportResult = {
  applied: boolean
  plan_hash: string
  rows: ImportRow[]
  created: number
  updated: number
  unchanged: number
  errors: number
  new_categories: string[]
  warnings: string[]
}
