/** Las plantillas de la tienda. La API acepta los mismos nombres (store_settings.py). */
export type TemplateId = 'carta' | 'mostrador' | 'brasa' | 'vitrina'

type Template = { id: TemplateId; name: string; forWho: string; about: string; fonts: string }

export const TEMPLATES: Template[] = [
  {
    id: 'carta',
    name: 'Carta',
    forWho: 'Areperas, comida casera, restaurantes',
    about: 'Se lee como el menú impreso del local. Funciona bien con pocas fotos.',
    fonts: 'family=Karla:wght@400;500;700&family=Young+Serif',
  },
  {
    id: 'mostrador',
    name: 'Mostrador',
    forWho: 'Hamburguesas, perros, pizza, pollo',
    about: 'Un plato estrella arriba y el resto en fotos grandes con su precio.',
    fonts: 'family=Archivo:wdth,wght@62..125,400..900',
  },
  {
    id: 'brasa',
    name: 'Brasa',
    forWho: 'Parrillas, alitas, sushi, bares',
    about: 'Los platos más pedidos a pantalla completa, uno por uno. Pide buenas fotos.',
    fonts: 'family=Big+Shoulders+Display:wght@500;700;900&family=Karla:wght@400;500;700',
  },
  {
    id: 'vitrina',
    name: 'Vitrina',
    forWho: 'Panaderías, postres, cafés, heladerías',
    about: 'Fotos de distinto tamaño, como en el mostrador de vidrio.',
    fonts: 'family=Bagel+Fat+One&family=Karla:wght@400;500;700',
  },
]

export const isTemplate = (v: unknown): v is TemplateId => TEMPLATES.some((t) => t.id === v)

/** Descarga solo las letras de la plantilla en uso. */
export function loadTemplateFonts(id: TemplateId) {
  const fonts = TEMPLATES.find((t) => t.id === id)!.fonts
  const href = `https://fonts.googleapis.com/css2?${fonts}&display=swap`
  if (document.querySelector(`link[href="${href}"]`)) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  document.head.appendChild(link)
}
