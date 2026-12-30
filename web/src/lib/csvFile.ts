/** Lectura del CSV del menú en el navegador y plantilla para descargar. */

export const MAX_CSV_BYTES = 500_000

export class CsvFileError extends Error {}

/**
 * Devuelve el texto del archivo. Prueba UTF-8 y, si no lo es, Windows-1252: Excel en español
 * suele guardar el CSV así y los acentos llegarían rotos.
 */
export async function readCsvFile(file: File): Promise<string> {
  if (file.size === 0) throw new CsvFileError('El archivo está vacío.')
  if (file.size > MAX_CSV_BYTES) throw new CsvFileError('El archivo pasa de 500 KB. Divide el menú en dos archivos.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  // Un .xlsx es un ZIP: empieza por «PK».
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    throw new CsvFileError('Ese archivo es de Excel (.xlsx). En Excel usa «Guardar como» → «CSV» y súbelo de nuevo.')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const TEMPLATE = [
  'categoria;nombre;precio;descripcion;disponible;etiquetas',
  'Arepas;Reina pepiada;4,50;Pollo, aguacate y mayonesa;si;mas pedido',
  'Arepas;Dominó;3,80;Caraotas negras y queso blanco;si;vegetariano',
  'Bebidas;Papelón con limón;2,00;;si;',
].join('\r\n')

/** Descarga la plantilla para llenarla en Excel. */
export function downloadTemplate(): void {
  save('plantilla-menu-cuadrefly.csv', TEMPLATE)
}

/** Descarga una tabla. Un texto que empieza como fórmula lleva un apóstrofo: Excel lo ejecutaría al abrir. */
export function downloadCsv(filename: string, rows: (string | number | null)[][]): void {
  const cell = (v: string | number | null) => {
    if (v === null) return ''
    if (typeof v === 'number') return String(v).replace('.', ',')
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
    return /[;"\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  save(filename, rows.map((r) => r.map(cell).join(';')).join('\r\n'))
}

/** UTF-8 con BOM y «;», que es lo que Excel en español abre bien. */
function save(filename: string, text: string): void {
  const blob = new Blob(['\uFEFF' + text + '\r\n'], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
