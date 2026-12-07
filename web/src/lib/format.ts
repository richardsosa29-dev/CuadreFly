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

/** Texto legible sobre un color de marca: blanco o marrón oscuro según el contraste. */
export function onColor(hex: string): string {
  const n = parseInt(hex.replace('#', ''), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.4 ? '#2B1B15' : '#FFFFFF'
}

export const TAG_LABELS: Record<string, string> = {
  mas_pedido: 'Más pedido',
  nuevo: 'Nuevo',
  descuento: 'Descuento',
  picante: 'Picante',
  vegetariano: 'Vegetariano',
}
