import { useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import type { TenantCreate, TenantCreated, TenantRow } from '../lib/types'
import TempPasswordDialog from './TempPasswordDialog'

const EMPTY: TenantCreate = {
  name: '',
  slug: '',
  brand_color: '#F05A2B',
  cuisine: '',
  city: '',
  whatsapp: '',
  plan: 'esencial',
  owner_name: '',
  owner_email: '',
  link_existing_user: false,
}

/** «Arepera Doña Rosa» -> «arepera-dona-rosa». */
function suggestSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
}

/** Alta de una tienda con su dueño. Si el dueño es nuevo, muestra una vez su contraseña temporal. */
export default function CreateTenantForm({ onCreated, onCancel }: { onCreated: (t: TenantRow) => void; onCancel: () => void }) {
  const [form, setForm] = useState<TenantCreate>(EMPTY)
  const [slugTouched, setSlugTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsLink, setNeedsLink] = useState(false)
  const [busy, setBusy] = useState(false)
  const [secret, setSecret] = useState<{ email: string; store: string; password: string } | null>(null)
  const [linked, setLinked] = useState<string | null>(null)

  const set = <K extends keyof TenantCreate>(key: K, value: TenantCreate[K]) => setForm((f) => ({ ...f, [key]: value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const res = await api<TenantCreated>('/api/admin/tenants', {
        method: 'POST',
        auth: true,
        body: JSON.stringify(form),
      })
      onCreated(res.tenant)
      if (res.temp_password) {
        setSecret({ email: res.owner_email, store: res.tenant.name, password: res.temp_password })
      } else {
        setLinked(`Listo: ${res.owner_email} ya tenía cuenta y ahora también es dueño de «${res.tenant.name}». Entra con su contraseña de siempre.`)
      }
      setForm(EMPTY)
      setSlugTouched(false)
      setNeedsLink(false)
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'No pudimos crear la tienda.'
      setError(message)
      if (message.includes('Usar la cuenta existente')) setNeedsLink(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="admin-form" aria-labelledby="new-tenant-title">
      <h2 id="new-tenant-title">Nueva tienda</h2>
      {linked && (
        <p className="notice notice-ok" role="status">
          {linked}
        </p>
      )}
      <form onSubmit={submit} className="admin-grid">
        <label className="field">
          Nombre del restaurante
          <input
            required
            maxLength={120}
            value={form.name}
            onChange={(e) => {
              set('name', e.target.value)
              if (!slugTouched) set('slug', suggestSlug(e.target.value))
            }}
          />
        </label>
        <label className="field">
          Dirección de la tienda
          <input
            required
            maxLength={40}
            pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]"
            aria-describedby="slug-hint"
            value={form.slug}
            onChange={(e) => {
              setSlugTouched(true)
              set('slug', e.target.value.toLowerCase())
            }}
          />
          <small id="slug-hint" className="hint">
            {form.slug ? `${form.slug}.cuadrefly.app` : 'Letras minúsculas, números y guiones'}
          </small>
        </label>
        <label className="field">
          Tipo de cocina
          <input maxLength={60} placeholder="Arepas, parrilla…" value={form.cuisine} onChange={(e) => set('cuisine', e.target.value)} />
        </label>
        <label className="field">
          Ciudad
          <input maxLength={80} value={form.city} onChange={(e) => set('city', e.target.value)} />
        </label>
        <label className="field">
          WhatsApp del restaurante
          <input
            type="tel"
            inputMode="tel"
            placeholder="0412-123-4567"
            value={form.whatsapp}
            onChange={(e) => set('whatsapp', e.target.value)}
          />
        </label>
        <div className="admin-pair">
          <label className="field">
            Color de marca
            <input type="color" value={form.brand_color} onChange={(e) => set('brand_color', e.target.value)} />
          </label>
          <label className="field">
            Plan
            <select value={form.plan} onChange={(e) => set('plan', e.target.value as TenantCreate['plan'])}>
              <option value="esencial">Arranque</option>
              <option value="pro">Crece</option>
              <option value="completo">Cadena</option>
            </select>
          </label>
        </div>
        <label className="field">
          Nombre del dueño
          <input required maxLength={120} autoComplete="off" value={form.owner_name} onChange={(e) => set('owner_name', e.target.value)} />
        </label>
        <label className="field">
          Correo del dueño
          <input
            required
            type="email"
            maxLength={254}
            autoComplete="off"
            value={form.owner_email}
            onChange={(e) => {
              set('owner_email', e.target.value)
              setNeedsLink(false)
              set('link_existing_user', false)
            }}
          />
        </label>
        {needsLink && (
          <label className="check admin-full">
            <input
              type="checkbox"
              checked={form.link_existing_user}
              onChange={(e) => set('link_existing_user', e.target.checked)}
            />
            <span>Usar la cuenta existente de {form.owner_email} como dueño de esta tienda</span>
          </label>
        )}
        {error && (
          <p className="form-error admin-full" role="alert">
            {error}
          </p>
        )}
        <div className="admin-actions admin-full">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cerrar
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Creando…' : 'Crear tienda'}
          </button>
        </div>
      </form>
      {secret && (
        <TempPasswordDialog
          email={secret.email}
          storeName={secret.store}
          password={secret.password}
          onClose={() => setSecret(null)}
        />
      )}
    </section>
  )
}
