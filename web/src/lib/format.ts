const nf = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const usd = (cents: number) => `$${nf.format(cents / 100)}`
export const bs = (cents: number) => `Bs. ${nf.format(cents / 100)}`
export const rate = (value: string) => nf.format(Number(value))

/** Convierte $ a Bs igual que el servidor: céntimos enteros, redondeo a la mitad hacia arriba. */
export function toBsCents(usdCents: number, rateValue: string): number {
  // La tasa llega con 4 decimales; se trabaja en enteros para no arrastrar errores de coma flotante.
  const rate4 = Math.round(Number(rateValue) * 10000)
  return Math.floor((usdCents * rate4 + 5000) / 10000)
}

type RGB = [number, number, number]

const DARK_INK = '#1F1410'

function parseHex(hex: string): RGB {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

const toHex = (rgb: RGB) =>
  '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('').toUpperCase()

function luminance(rgb: RGB): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Relación de contraste WCAG entre dos colores (de 1 a 21). */
export function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(parseHex(a)), luminance(parseHex(b))]
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** Texto legible sobre un color de marca: blanco o marrón oscuro, el que más contraste. */
export function onColor(hex: string): string {
  return contrast(hex, '#FFFFFF') >= contrast(hex, DARK_INK) ? '#FFFFFF' : DARK_INK
}

/**
 * La marca oscurecida lo justo para usarla como texto sobre blanco o sobre
 * blanco teñido con un 14 % de la marca, con contraste de al menos 4,5:1.
 */
export function brandInk(hex: string): string {
  const base = parseHex(hex)
  const tint = toHex(base.map((c) => c * 0.14 + 255 * 0.86) as RGB)
  for (let k = 1; k > 0; k -= 0.02) {
    const ink = toHex(base.map((c) => c * k) as RGB)
    if (contrast(ink, tint) >= 4.5) return ink
  }
  return DARK_INK
}

export const TAG_LABELS: Record<string, string> = {
  mas_pedido: 'Más pedido',
  nuevo: 'Nuevo',
  descuento: 'Descuento',
  picante: 'Picante',
  vegetariano: 'Vegetariano',
}
