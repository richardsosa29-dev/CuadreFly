/** Bancos que reciben Crédito Inmediato, por código. */
export const BANKS: [code: string, name: string][] = [
  ['0102', 'Banco de Venezuela'],
  ['0104', 'Venezolano de Crédito'],
  ['0105', 'Mercantil'],
  ['0108', 'Provincial'],
  ['0114', 'Bancaribe'],
  ['0115', 'Exterior'],
  ['0128', 'Caroní'],
  ['0134', 'Banesco'],
  ['0137', 'Sofitasa'],
  ['0138', 'Banco Plaza'],
  ['0146', 'Bangente'],
  ['0151', 'BFC'],
  ['0156', '100% Banco'],
  ['0157', 'DelSur'],
  ['0163', 'Banco del Tesoro'],
  ['0166', 'Agrícola'],
  ['0168', 'Bancrecer'],
  ['0169', 'R4'],
  ['0171', 'Activo'],
  ['0172', 'Bancamiga'],
  ['0174', 'Banplus'],
  ['0175', 'Digital de los Trabajadores'],
  ['0177', 'Banfanb'],
  ['0178', 'N58'],
  ['0191', 'BNC'],
]

const names = new Map(BANKS)
export const bankName = (code: string | null) => (code ? `${names.get(code) ?? 'Banco'} (${code})` : '')

/** Los dos dígitos de control de una cuenta de 20. Si no cuadran, lo más probable es un número mal copiado. */
export function accountLooksRight(digits: string): boolean {
  if (!/^\d{20}$/.test(digits)) return false
  const check = (text: string) => {
    const weights = [2, 3, 4, 5, 6, 7]
    const sum = [...text].reverse().reduce((n, d, i) => n + Number(d) * weights[i % 6], 0)
    const r = 11 - (sum % 11)
    return r === 10 ? 0 : r === 11 ? 1 : r
  }
  return (
    check(digits.slice(0, 8)) === Number(digits[8]) &&
    check(digits.slice(4, 8) + digits.slice(10)) === Number(digits[9])
  )
}
