import { useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { CsvFileError, downloadTemplate, readCsvFile } from '../lib/csvFile'
import { usd } from '../lib/format'
import type { ImportResult, ImportRow } from '../lib/types'

const ACTION_LABELS: Record<ImportRow['action'], string> = {
  create: 'Nuevo',
  update: 'Cambia',
  unchanged: 'Igual',
  error: 'Error',
}

/** Importar el menú desde un CSV: plantilla, vista previa y aplicar (todo o nada). */
export default function MenuImport({ slug, onApplied, onClose }: { slug: string; onApplied: () => void; onClose: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [preview, setPreview] = useState<ImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState<'reading' | 'preview' | 'apply' | null>(null)

  const url = `/api/panel/${encodeURIComponent(slug)}/menu/import`

  async function runPreview(csv: string) {
    setBusy('preview')
    try {
      setPreview(await api<ImportResult>(url, { method: 'POST', auth: true, body: JSON.stringify({ csv }) }))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No pudimos revisar el archivo.')
    } finally {
      setBusy(null)
    }
  }

  async function pick(file: File | undefined) {
    setPreview(null)
    setText(null)
    setError(null)
    setDone(null)
    if (!file) return
    setFileName(file.name)
    setBusy('reading')
    try {
      const csv = await readCsvFile(file)
      setText(csv)
      await runPreview(csv)
    } catch (e) {
      setError(e instanceof CsvFileError ? e.message : 'No pudimos leer el archivo.')
      setBusy(null)
    }
  }

  async function apply() {
    if (!text || !preview) return
    setBusy('apply')
    setError(null)
    try {
      const res = await api<ImportResult>(url, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ csv: text, apply: true, expected_plan_hash: preview.plan_hash }),
      })
      if (!res.applied) {
        setPreview(res)
        setError('No se guardó nada: revisa las filas marcadas.')
        return
      }
      setDone(`Listo: ${res.created} platos nuevos y ${res.updated} actualizados.`)
      setPreview(null)
      setText(null)
      setFileName(null)
      if (inputRef.current) inputRef.current.value = ''
      onApplied()
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // El menú cambió: se vuelve a calcular la vista previa con el mismo archivo.
        setError(e.message)
        await runPreview(text)
      } else {
        setError(e instanceof ApiError ? e.message : 'No se guardó el menú.')
      }
    } finally {
      setBusy(null)
    }
  }

  const canApply = preview && preview.errors === 0 && preview.created + preview.updated > 0 && !busy

  return (
    <section className="import-box" aria-labelledby="import-title">
      <div className="import-head">
        <h3 id="import-title">Importar desde Excel o Google Sheets</h3>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cerrar
        </button>
      </div>
      <ol className="import-steps">
        <li>
          Descarga la plantilla y llénala: una fila por plato, con su categoría, nombre y precio en dólares.{' '}
          <button type="button" className="link-btn" onClick={downloadTemplate}>
            Descargar plantilla
          </button>
        </li>
        <li>Guárdala como CSV y súbela aquí. Los platos con el mismo nombre se actualizan; los demás no se tocan.</li>
        <li>Revisa la vista previa y pulsa «Aplicar». Si una fila tiene error, no se guarda nada.</li>
      </ol>
      <p className="hint">
        En un plato que ya existe, una celda vacía deja el valor como está; un guion (-) borra la descripción o las
        etiquetas. Etiquetas posibles: más pedido, nuevo, descuento, picante, vegetariano.
      </p>

      <label className="file-pick">
        <span className="btn btn-ghost">{fileName ? 'Elegir otro archivo' : 'Elegir archivo CSV'}</span>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          onChange={(e) => pick(e.target.files?.[0])}
        />
        {fileName && <span className="file-name">{fileName}</span>}
      </label>

      <div role="status" aria-live="polite">
        {busy === 'reading' && <p className="hint">Leyendo el archivo…</p>}
        {busy === 'preview' && <p className="hint">Revisando el menú…</p>}
        {done && <p className="notice notice-ok">{done}</p>}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {preview && (
        <div className="import-preview">
          <p className="import-summary">
            <strong>{preview.created}</strong> nuevos · <strong>{preview.updated}</strong> cambian ·{' '}
            <strong>{preview.unchanged}</strong> iguales
            {preview.errors > 0 && (
              <>
                {' '}
                · <strong className="text-danger">{preview.errors} con error</strong>
              </>
            )}
          </p>
          {preview.new_categories.length > 0 && (
            <p className="hint">Categorías nuevas: {preview.new_categories.join(', ')}.</p>
          )}
          {preview.warnings.map((w) => (
            <p key={w} className="notice notice-closed">
              {w}
            </p>
          ))}
          <div className="table-wrap" role="region" aria-label="Vista previa de la importación" tabIndex={0}>
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col" className="num">
                    Línea
                  </th>
                  <th scope="col">Categoría</th>
                  <th scope="col">Plato</th>
                  <th scope="col" className="num">
                    Precio
                  </th>
                  <th scope="col">Qué pasa</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.line} className={r.action === 'error' ? 'row-error' : undefined}>
                    <td className="num">{r.line}</td>
                    <td>{r.category || '—'}</td>
                    <td>{r.name || '—'}</td>
                    <td className="num">{r.price_usd_cents !== null ? usd(r.price_usd_cents) : '—'}</td>
                    <td className="import-action">
                      <span className={`pill pill-${r.action}`}>{ACTION_LABELS[r.action]}</span>
                      {r.changes.length > 0 && <span> {r.changes.join(', ')}</span>}
                      {r.error && <span className="text-danger"> {r.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="admin-actions">
            <button type="button" className="btn btn-primary" disabled={!canApply} onClick={apply}>
              {busy === 'apply' ? 'Aplicando…' : `Aplicar ${preview.created + preview.updated} cambios`}
            </button>
          </div>
          {preview.errors > 0 && (
            <p className="hint">Corrige las filas con error en tu hoja, guárdala y vuelve a elegir el archivo.</p>
          )}
        </div>
      )}
    </section>
  )
}
