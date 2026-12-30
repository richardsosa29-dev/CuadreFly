// Número de ventas de CuadreFly: VITE_SALES_WHATSAPP (formato 58412…). Sin él, WhatsApp abre el
// selector de contacto con el mensaje ya escrito.
const SALES_WHATSAPP = (import.meta.env.VITE_SALES_WHATSAPP ?? '').replace(/\D/g, '')

export function salesLink(text: string) {
  const q = `text=${encodeURIComponent(text)}`
  return SALES_WHATSAPP ? `https://wa.me/${SALES_WHATSAPP}?${q}` : `https://wa.me/?${q}`
}
