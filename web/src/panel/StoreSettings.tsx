import { useEffect, useRef, useState, type FormEvent } from 'react'
import './settings.css'
import { api, ApiError } from '../lib/api'
import { contrast, onColor } from '../lib/format'
import { isTemplate, TEMPLATES, type TemplateId } from '../store/templates'
import DomainSettings from './DomainSettings'
import R4Settings from './R4Settings'

type Identity = {
  slug: string
  name: string
  tagline: string | null
  brand_color: string
  logo_url: string | null
  cover_url: string | null
  template: string
}

// Colores que se ven bien en la tienda; el dueño también puede elegir cualquier otro.
const PRESETS = [
  '#F05A2B',
  '#C2410C',
  '#B91C1C',
  '#BE185D',
  '#7A3FB0',
  '#1D4ED8',
  '#0E7490',
  '#1F7A5C',
  '#3F6212',
  '#A16207',
  '#4A2E24',
  '#111827',
]
const HEX = /^#[0-9A-Fa-f]{6}$/

/** «Mi tienda»: logo, portada, nombre, eslogan y color, con la vista previa de cómo lo ve el cliente. */
export default function StoreSettings({ slug }: { slug: string }) {
  const base = `/api/panel/${encodeURIComponent(slug)}/settings/identity`
  const [saved, setSaved] = useState<Identity | null>(null)
  const [name, setName] = useState('')
  const [tagline, setTagline] = useState('')
  const [color, setColor] = useState('#F05A2B')
  const [template, setTemplate] = useState<TemplateId>('carta')
  const [previewUrl, setPreviewUrl] = useState('about:blank')
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState<'logo' | 'cover' | null>(null)

  function fill(identity: Identity) {
    setSaved(identity)
    setName(identity.name)
    setTagline(identity.tagline ?? '')
    setColor(identity.brand_color)
    if (isTemplate(identity.template)) setTemplate(identity.template)
  }

  useEffect(() => {
    api<Identity>(base, { auth: true })
      .then(fill)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar tu tienda.'))
  }, [base])

  // La vista previa espera a que se deje de mover el color para no recargar a cada paso.
  const loaded = saved !== null
  useEffect(() => {
    if (!loaded || !HEX.test(color)) return
    const timer = window.setTimeout(
      () => setPreviewUrl(`/t/${encodeURIComponent(slug)}?plantilla=${template}&color=${color.slice(1)}`),
      350,
    )
    return () => window.clearTimeout(timer)
  }, [loaded, slug, template, color])

  if (!saved) {
    return error ? <p className="notice notice-closed">{error}</p> : <div className="skeleton-row tall" aria-busy="true" />
  }

  const validColor = HEX.test(color)
  const dirty =
    template !== saved.template ||
    name.trim() !== saved.name || (tagline.trim() || null) !== saved.tagline || color.toUpperCase() !== saved.brand_color

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!dirty || !validColor) return
    setSaving(true)
    setError(null)
    setStatus(null)
    try {
      const updated = await api<Identity>(base, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ name: name.trim(), tagline: tagline.trim(), brand_color: color.toUpperCase(), template }),
      })
      fill(updated)
      setStatus('Listo: tu tienda ya muestra los cambios.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar.')
    } finally {
      setSaving(false)
    }
  }

  async function upload(kind: 'logo' | 'cover', file: File) {
    setUploading(kind)
    setError(null)
    setStatus(null)
    try {
      const form = new FormData()
      form.append('file', file)
      const updated = await api<Identity>(`${base}/${kind}`, { method: 'POST', auth: true, body: form })
      // Solo cambian las imágenes: lo que se esté escribiendo en el formulario no se pierde.
      setSaved((prev) => (prev ? { ...prev, logo_url: updated.logo_url, cover_url: updated.cover_url } : updated))
      setStatus(kind === 'logo' ? 'Logo publicado.' : 'Portada publicada.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo subir la imagen.')
    } finally {
      setUploading(null)
    }
  }

  async function remove(kind: 'logo' | 'cover') {
    setError(null)
    setStatus(null)
    try {
      const updated = await api<Identity>(`${base}/${kind}`, { method: 'DELETE', auth: true })
      setSaved((prev) => (prev ? { ...prev, logo_url: updated.logo_url, cover_url: updated.cover_url } : updated))
      setStatus(kind === 'logo' ? 'Logo quitado.' : 'Portada quitada.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo quitar la imagen.')
    }
  }

  const previewColor = validColor ? color : saved.brand_color
  const textOn = onColor(previewColor)

  return (
    <section className="settings">
      <div className="page-intro">
        <div>
          <p className="hint">Así te ven tus clientes. Los cambios se publican al guardar.</p>
        </div>
      </div>

      <div className="settings-grid">
        <form className="settings-form" onSubmit={save} noValidate>
          <section className="card-section">
            <fieldset className="template-field">
              <legend>Plantilla</legend>
              {TEMPLATES.map((t) => (
                <label key={t.id} className={`choice ${template === t.id ? 'selected' : ''}`}>
                  <input type="radio" name="template" checked={template === t.id} onChange={() => setTemplate(t.id)} />
                  <span>
                    <strong>{t.name}</strong>
                    <small>{t.forWho}</small>
                    <small>{t.about}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            <p className="hint">Puedes cambiarla cuando quieras: tu menú, tus fotos y tus pedidos quedan igual.</p>
          </section>

          <section className="card-section">
            <h3>Imágenes</h3>
            <ImagePicker
              label="Logo"
              hint="Cuadrado, de al menos 512 × 512. JPG, PNG o WebP de hasta 5 MB."
              kind="logo"
              url={saved.logo_url}
              busy={uploading === 'logo'}
              onPick={(f) => upload('logo', f)}
              onRemove={() => remove('logo')}
            />
            <ImagePicker
              label="Portada"
              hint="Apaisada, idealmente 1600 × 640. Se muestra mientras tus platos no tengan foto."
              kind="cover"
              url={saved.cover_url}
              busy={uploading === 'cover'}
              onPick={(f) => upload('cover', f)}
              onRemove={() => remove('cover')}
            />
          </section>

          <section className="card-section">
            <h3>Nombre y color</h3>
            <label className="field">
              <span>Nombre de la tienda</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
            </label>
            <label className="field">
              <span>
                Eslogan <small className="hint">· quedan {160 - tagline.length} caracteres</small>
              </span>
              <input
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                maxLength={160}
                placeholder="Arepas rellenas como en casa"
              />
            </label>

            <fieldset className="color-field">
              <legend>Color principal</legend>
              <div className="swatches">
                {PRESETS.map((c) => (
                  <button
                    type="button"
                    key={c}
                    className="swatch"
                    style={{ background: c }}
                    aria-label={`Usar el color ${c}`}
                    aria-pressed={color.toUpperCase() === c}
                    onClick={() => setColor(c)}
                  />
                ))}
              </div>
              <div className="color-custom">
                <input
                  type="color"
                  value={previewColor.toLowerCase()}
                  onChange={(e) => setColor(e.target.value.toUpperCase())}
                  aria-label="Elegir otro color"
                />
                <label className="field">
                  <span className="sr-only">Código del color</span>
                  <input
                    value={color}
                    onChange={(e) => setColor(e.target.value.trim())}
                    maxLength={7}
                    spellCheck={false}
                    aria-invalid={!validColor}
                  />
                </label>
              </div>
              {validColor ? (
                <p className="hint">
                  El texto sobre tu color irá en {textOn === '#FFFFFF' ? 'blanco' : 'marrón oscuro'} (contraste{' '}
                  {contrast(previewColor, textOn).toFixed(1).replace('.', ',')}:1), para que siempre se lea.
                </p>
              ) : (
                <p className="form-error">Escribe el color como #RRGGBB, por ejemplo #F05A2B.</p>
              )}
            </fieldset>
          </section>

          <div className="settings-actions">
            <div role="status" aria-live="polite" className="settings-status">
              {status && <span className="ok-text">{status}</span>}
              {error && <span className="form-error">{error}</span>}
            </div>
            <button className="btn btn-primary" disabled={!dirty || !validColor || saving || name.trim().length < 2}>
              {saving ? 'Guardando…' : dirty ? 'Guardar y publicar' : 'Sin cambios'}
            </button>
          </div>
        </form>

        <aside className="settings-preview" aria-label="Vista previa de la tienda">
          <p className="preview-label">Vista previa</p>
          <iframe className="preview-store" src={previewUrl} title={`Vista previa de ${saved.name}`} />
          <p className="hint">
            Es tu tienda de verdad con esta plantilla y este color. El nombre, el eslogan y las fotos cambian al guardar.
          </p>
        </aside>
      </div>

      <div className="settings-form wide">
        <R4Settings slug={slug} />
        <DomainSettings slug={slug} />
      </div>
    </section>
  )
}

function ImagePicker({
  label,
  hint,
  kind,
  url,
  busy,
  onPick,
  onRemove,
}: {
  label: string
  hint: string
  kind: 'logo' | 'cover'
  url: string | null
  busy: boolean
  onPick: (file: File) => void
  onRemove: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const id = `pick-${kind}`
  return (
    <div className={`image-picker ${kind}`}>
      <div className="image-picker-thumb" aria-hidden="true">
        {url ? <img src={url} alt="" /> : <span>{kind === 'logo' ? 'Sin logo' : 'Sin portada'}</span>}
      </div>
      <div className="image-picker-body">
        <strong id={`${id}-label`}>{label}</strong>
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
        <div className="image-picker-actions">
          <input
            ref={input}
            id={id}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) onPick(file)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="btn small"
            disabled={busy}
            aria-describedby={`${id}-label ${id}-hint`}
            onClick={() => input.current?.click()}
          >
            {busy ? 'Subiendo…' : url ? `Cambiar ${label.toLowerCase()}` : `Subir ${label.toLowerCase()}`}
          </button>
          {url && !busy && (
            <button type="button" className="btn small btn-ghost" onClick={onRemove}>
              Quitar
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
