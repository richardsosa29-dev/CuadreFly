import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { TEMPLATES, type TemplateId } from '../store/templates'
import brasaPc from './img/brasa-pc.webp'
import brasaTel from './img/brasa-tel.webp'
import caja from './img/caja.webp'
import cajaTel from './img/caja-tel.webp'
import cartaPc from './img/carta-pc.webp'
import cartaTel from './img/carta-tel.webp'
import mostradorPc from './img/mostrador-pc.webp'
import mostradorTel from './img/mostrador-tel.webp'
import pagado from './img/pagado.webp'
import pago from './img/pago.webp'
import pedido from './img/pedido.webp'
import vitrinaPc from './img/vitrina-pc.webp'
import vitrinaTel from './img/vitrina-tel.webp'
import './landing.css'

/* --------------------------------------------------------------------------
   Página pública de venta (dominio raíz).
   Las imágenes son capturas de la aplicación, no dibujos: si cambia una pantalla
   que sale aquí, hay que volver a capturarla.
   Los precios van en PLANS; mientras un plan no tenga, invita a preguntarlo.
   El número de ventas sale de VITE_SALES_WHATSAPP (formato 58412…); sin él,
   WhatsApp abre el selector de contacto con el mensaje ya escrito.
   -------------------------------------------------------------------------- */

const SALES_WHATSAPP = (import.meta.env.VITE_SALES_WHATSAPP ?? '').replace(/\D/g, '')
const FONT = 'https://fonts.googleapis.com/css2?family=Onest:wght@400;500;700;800&display=swap'

function waLink(text: string) {
  const q = `text=${encodeURIComponent(text)}`
  return SALES_WHATSAPP ? `https://wa.me/${SALES_WHATSAPP}?${q}` : `https://wa.me/?${q}`
}

const HELLO = 'Hola, quiero conocer CuadreFly para mi restaurante.'

const SHOTS: Record<TemplateId, { store: string; tel: string; pc: string }> = {
  carta: { store: 'laesquina', tel: cartaTel, pc: cartaPc },
  mostrador: { store: 'brasaypan', tel: mostradorTel, pc: mostradorPc },
  brasa: { store: 'brasaypan', tel: brasaTel, pc: brasaPc },
  vitrina: { store: 'laesquina', tel: vitrinaTel, pc: vitrinaPc },
}

type Plan = {
  name: string
  price: number | null // USD al mes; null = sin publicar, invita a preguntarlo
  blurb: string
  features: string[]
}

const PLANS: Plan[] = [
  {
    name: 'Arranque',
    price: 15,
    blurb: 'Tu tienda, con los pedidos por WhatsApp.',
    features: ['Las cuatro plantillas, con tu logo y color', 'Menú con fotos y precios en $ y Bs', 'Pedidos en el panel y en WhatsApp', 'Se instala en el teléfono del cliente'],
  },
  {
    name: 'Crece',
    price: 35,
    blurb: 'Tu tienda, con el Pago Móvil confirmado.',
    features: ['Todo lo de Arranque', 'Pago Móvil verificado con R4', 'Caja del día por método de pago', 'Delivery por zonas'],
  },
  {
    name: 'Cadena',
    price: 90,
    blurb: 'Varias sucursales en una sola cuenta.',
    features: ['Todo lo de Crece', 'Hasta 5 sucursales, cada una con su tienda', 'Usuarios de caja y cocina en cada una', 'Te acompañamos en la puesta en marcha'],
  },
]

const PANEL: [string, string][] = [
  ['Pedidos', 'Entran solos y con sonido. La cocina los pasa de nuevos a listos con un toque.'],
  ['Pedido manual', 'El que llama o llega al mostrador se carga en la misma lista.'],
  ['Menú', 'Cambias un precio o marcas un plato agotado y la tienda se actualiza.'],
  ['Delivery', 'Cada zona con su tarifa y su tiempo. El cliente lo ve antes de pagar.'],
  ['Caja', 'Cuánto entró por Pago Móvil, efectivo, Zelle o punto, sin sumar a mano.'],
  ['Equipo', 'La cocina entra solo a los pedidos. La caja y los pagos, quien tú decidas.'],
]

const STEPS: [string, string][] = [
  ['Nos escribes', 'Cuéntanos qué vendes y creamos tu cuenta.'],
  ['Cargas el menú', 'Desde el panel, o nos pasas tu Excel y lo importamos.'],
  ['Compartes el enlace', 'En tu Instagram, tu WhatsApp o un QR en la mesa.'],
]

const FAQS: [string, string][] = [
  [
    '¿Cómo sabe la tienda que el cliente pagó?',
    'El cliente escribe su cédula y paga el monto exacto por Pago Móvil. R4 avisa que entró el dinero, CuadreFly lo une con el pedido por la cédula y el monto, y lo marca como pagado. Si pagó desde otra cédula, escribe la referencia.',
  ],
  [
    '¿Los precios salen en bolívares?',
    'Tú los cargas en dólares y la tienda muestra los dos, a la tasa del día. Al pagar, la tasa queda fija 15 minutos para ese pedido.',
  ],
  ['¿Mis clientes tienen que descargar algo?', 'No, la tienda abre desde un enlace. Quien quiera la instala en su teléfono como una aplicación más.'],
  [
    '¿Y si no tengo fotos de mis platos?',
    'La plantilla Carta funciona con pocas fotos o ninguna. Puedes empezar con ella y cambiar cuando las tengas.',
  ],
  ['¿Necesito una computadora?', 'No. El panel funciona en el teléfono; en una computadora o tableta la cocina ve más pedidos a la vez.'],
  ['¿Cuánto tarda en estar lista?', 'Con el menú a mano puede quedar publicada el mismo día.'],
]

export default function Landing() {
  useEffect(() => {
    document.body.classList.add('theme-landing')
    const prevTitle = document.title
    document.title = 'CuadreFly: tienda en línea para restaurantes, con Pago Móvil confirmado'
    if (!document.querySelector(`link[href="${FONT}"]`)) {
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = FONT
      document.head.appendChild(link)
    }
    return () => {
      document.body.classList.remove('theme-landing')
      document.title = prevTitle
    }
  }, [])

  return (
    <div className="lp">
      <a className="lp-skip" href="#contenido">
        Saltar al contenido
      </a>
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-in">
          <a className="lp-logo" href="#contenido" aria-label="CuadreFly, inicio">
            <LogoMark /> CuadreFly
          </a>
          <nav className="lp-nav-links" aria-label="Secciones">
            <a href="#plantillas">Plantillas</a>
            <a href="#pago-movil">Pago Móvil</a>
            <a href="#panel">Panel</a>
            <a href="#planes">Planes</a>
          </nav>
          <Link className="lp-nav-enter" to="/panel">
            Entrar
          </Link>
          <a className="lp-btn lp-btn-red lp-nav-cta" href="#contacto">
            Pedir mi tienda
          </a>
        </div>
      </header>
      <main id="contenido">
        <Hero />
        <Templates />
        <Payment />
        <Panel />
        <Plans />
        <Start />
        <Contact />
      </main>
      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-in">
          <span className="lp-logo">
            <LogoMark /> CuadreFly
          </span>
          <nav aria-label="Enlaces del pie">
            <a href="#planes">Planes</a>
            <a href="#preguntas">Preguntas</a>
            <a href="/creditos-fotos.txt">Créditos de las fotos</a>
            <Link to="/panel">Entrar al panel</Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}

/* --- Portada ------------------------------------------------------------- */

function Hero() {
  return (
    <section className="lp-hero lp-red">
      <div className="lp-wrap lp-hero-in">
        <div className="lp-hero-copy">
          <h1>La tienda en línea de tu restaurante</h1>
          <p>Tus clientes piden desde el teléfono y pagan por Pago Móvil. El pedido llega a tu cocina ya pagado, sin revisar capturas.</p>
          <div className="lp-ctas">
            <a className="lp-btn lp-btn-white" href={waLink(HELLO)} target="_blank" rel="noopener noreferrer">
              <WhatsIcon /> Escribir por WhatsApp
            </a>
            <Link className="lp-btn lp-btn-line" to="/t/laesquina">
              Probar una tienda
            </Link>
          </div>
        </div>
        <div className="lp-hero-phones">
          <img src={cartaTel} width={560} height={1212} alt="Tienda de una arepera con la plantilla Carta" />
          <img src={mostradorTel} width={560} height={1212} alt="Tienda de hamburguesas con la plantilla Mostrador" />
          <img src={vitrinaTel} width={560} height={1212} alt="Tienda de una arepera con la plantilla Vitrina" />
        </div>
      </div>
    </section>
  )
}

/* --- Plantillas ---------------------------------------------------------- */

function Templates() {
  const [id, setId] = useState<TemplateId>('mostrador')
  const shot = SHOTS[id]
  const name = TEMPLATES.find((t) => t.id === id)!.name
  return (
    <section className="lp-section" id="plantillas">
      <div className="lp-wrap">
        <div className="lp-head">
          <h2>Cuatro plantillas para tu tienda</h2>
          <p>Elige la que va con tu comida y ponle tu logo y tu color. Puedes cambiarla cuando quieras sin volver a cargar el menú.</p>
        </div>
        <div className="lp-templates">
          <div className="lp-template-list" role="group" aria-label="Plantillas">
            {TEMPLATES.map((t) => (
              <button key={t.id} type="button" aria-pressed={t.id === id} onClick={() => setId(t.id)}>
                <strong>{t.name}</strong>
                <span>{t.forWho}</span>
              </button>
            ))}
          </div>
          <div className="lp-stage">
            <img key={`${id}-pc`} className="lp-stage-pc" src={shot.pc} width={1280} height={800} loading="lazy" alt={`Plantilla ${name} en la computadora`} />
            <img key={`${id}-tel`} className="lp-stage-tel" src={shot.tel} width={560} height={1212} loading="lazy" alt={`Plantilla ${name} en el teléfono`} />
          </div>
          <Link className="lp-btn lp-btn-dark lp-stage-link" to={`/t/${shot.store}?plantilla=${id}`}>
            Abrir la tienda {name}
          </Link>
        </div>
      </div>
    </section>
  )
}

/* --- Pago Móvil ---------------------------------------------------------- */

function Payment() {
  return (
    <section className="lp-section lp-ink" id="pago-movil">
      <div className="lp-wrap">
        <div className="lp-head">
          <h2>El Pago Móvil se confirma solo</h2>
          <p>Nadie manda captura y nadie abre la cuenta del banco para comprobarla. Este es un mismo pedido, de principio a fin.</p>
        </div>
        <ol className="lp-pay">
          <li>
            <h3>El cliente paga el monto exacto</h3>
            <p>La tienda le da los datos para copiar y le guarda la tasa por 15 minutos.</p>
            <img src={pago} width={780} height={1088} loading="lazy" alt="Pantalla de pago: monto en bolívares, banco, teléfono y RIF" />
          </li>
          <li>
            <h3>R4 avisa que entró el dinero</h3>
            <p>CuadreFly une el pago con el pedido por la cédula y el monto.</p>
            <img src={pagado} width={780} height={550} loading="lazy" alt="Pantalla del cliente con el pago confirmado" />
          </li>
          <li>
            <h3>La cocina lo recibe pagado</h3>
            <p>Aparece en el panel con lo que pidió y a nombre de quién.</p>
            <img className="lp-pay-order" src={pedido} loading="lazy" alt="Pedido marcado como pagado en el panel" />
          </li>
        </ol>
      </div>
    </section>
  )
}

/* --- Panel --------------------------------------------------------------- */

function Panel() {
  return (
    <section className="lp-section" id="panel">
      <div className="lp-wrap lp-panel">
        <div>
          <h2>Pedidos, menú y caja en un solo panel</h2>
          <picture>
            <source media="(max-width: 599px)" srcSet={cajaTel} />
            <img src={caja} loading="lazy" alt="Caja del día: cobros por método de pago, en dólares y bolívares" />
          </picture>
        </div>
        <dl>
          {PANEL.map(([t, d]) => (
            <div key={t}>
              <dt>{t}</dt>
              <dd>{d}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

/* --- Planes -------------------------------------------------------------- */

function Plans() {
  return (
    <section className="lp-section lp-grey" id="planes">
      <div className="lp-wrap">
        <div className="lp-head">
          <h2>Planes por mes</h2>
          <p>En dólares, sin contrato de permanencia y sin comisión por venta.</p>
        </div>
        <div className="lp-plans">
          {PLANS.map((p) => (
            <article key={p.name}>
              <h3>{p.name}</h3>
              <p>{p.blurb}</p>
              {p.price !== null && (
                <p className="lp-price">
                  ${p.price} <span>al mes</span>
                </p>
              )}
              <ul>
                {p.features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              <a
                className="lp-btn lp-btn-dark"
                href={waLink(
                  p.price === null ? `Hola, ¿cuánto cuesta el plan ${p.name} de CuadreFly?` : `Hola, me interesa el plan ${p.name} de CuadreFly.`,
                )}
                target="_blank"
                rel="noopener noreferrer"
              >
                {p.price === null ? 'Preguntar el precio' : `Elegir ${p.name}`}
              </a>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

/* --- Cómo empezar y preguntas -------------------------------------------- */

function Start() {
  return (
    <section className="lp-section" id="preguntas">
      <div className="lp-wrap lp-start">
        <div>
          <h2>Cómo empezar</h2>
          <ol>
            {STEPS.map(([t, d]) => (
              <li key={t}>
                <strong>{t}</strong>
                <p>{d}</p>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h2>Preguntas frecuentes</h2>
          <div className="lp-faq">
            {FAQS.map(([q, a]) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

/* --- Contacto ------------------------------------------------------------ */

function Contact() {
  const [form, setForm] = useState({ name: '', business: '', phone: '', city: '', email: '', message: '', website: '' })
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setState('sending')
    try {
      const res = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cuadrefly' },
        body: JSON.stringify(form),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        const detail = Array.isArray(body?.detail)
          ? String(body.detail[0]?.msg ?? '').replace(/^Value error, /, '')
          : body?.detail
        throw new Error(detail || 'No pudimos enviar tus datos. Intenta de nuevo o escríbenos por WhatsApp.')
      }
      setState('sent')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos enviar tus datos.')
      setState('idle')
    }
  }

  const whatsapp = () => {
    const lines = [
      HELLO,
      form.name && `Me llamo ${form.name.trim()}.`,
      form.business && `Mi negocio: ${form.business.trim()}.`,
      form.city && `Ciudad: ${form.city.trim()}.`,
    ]
    window.open(waLink(lines.filter(Boolean).join(' ')), '_blank', 'noopener,noreferrer')
  }

  return (
    <section className="lp-section lp-red" id="contacto">
      <div className="lp-wrap">
        <div className="lp-contact">
          <div className="lp-contact-copy">
            <h2>Pide tu tienda</h2>
            <p>Déjanos tus datos y te escribimos por WhatsApp en horario laboral, normalmente el mismo día.</p>
            <ul className="lp-contact-points">
              <li>Te mostramos la tienda funcionando con tu menú.</li>
              <li>Sin compromiso y sin comisión por venta.</li>
            </ul>
          </div>
          {state === 'sent' ? (
            <div className="lp-form lp-form-done" role="status">
              <h3>¡Listo, {form.name.split(' ')[0] || 'gracias'}!</h3>
              <p>Recibimos los datos de {form.business || 'tu negocio'}. Te escribimos pronto al {form.phone}.</p>
              <button type="button" className="lp-btn lp-btn-red" onClick={whatsapp}>
                <WhatsIcon />
                Escribir ya por WhatsApp
              </button>
            </div>
          ) : (
            <form className="lp-form" onSubmit={submit}>
              <div className="lp-form-pair">
                <label>
                  Tu nombre
                  <input value={form.name} onChange={set('name')} autoComplete="name" required minLength={2} maxLength={120} />
                </label>
                <label>
                  Nombre del restaurante
                  <input
                    value={form.business}
                    onChange={set('business')}
                    autoComplete="organization"
                    required
                    minLength={2}
                    maxLength={120}
                  />
                </label>
              </div>
              <div className="lp-form-pair">
                <label>
                  Tu WhatsApp
                  <input
                    type="tel"
                    inputMode="tel"
                    value={form.phone}
                    onChange={set('phone')}
                    autoComplete="tel"
                    placeholder="0412-555-1234"
                    required
                  />
                </label>
                <label>
                  <span>
                    Ciudad <span className="lp-opt">(opcional)</span>
                  </span>
                  <input value={form.city} onChange={set('city')} autoComplete="address-level2" maxLength={80} />
                </label>
              </div>
              <label>
                <span>
                  Correo <span className="lp-opt">(opcional)</span>
                </span>
                <input type="email" value={form.email} onChange={set('email')} autoComplete="email" maxLength={254} />
              </label>
              <label>
                <span>
                  ¿Qué te gustaría saber? <span className="lp-opt">(opcional)</span>
                </span>
                <textarea value={form.message} onChange={set('message')} rows={3} maxLength={1000} />
              </label>
              {/* Trampa para robots: las personas no la ven ni la llenan. */}
              <label className="lp-hp" aria-hidden="true">
                Sitio web
                <input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} />
              </label>
              {error && (
                <p className="lp-form-error" role="alert">
                  {error}
                </p>
              )}
              <button className="lp-btn lp-btn-red" type="submit" disabled={state === 'sending'}>
                {state === 'sending' ? 'Enviando…' : 'Quiero que me contacten'}
              </button>
              <button type="button" className="lp-link-btn" onClick={whatsapp}>
                <WhatsIcon /> Prefiero escribir por WhatsApp
              </button>
            </form>
          )}
        </div>
      </div>
    </section>
  )
}

/* --- Piezas -------------------------------------------------------------- */

function LogoMark() {
  return (
    <svg className="lp-mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" />
      <path d="M9 17.5l4.5 4.5L23 11" fill="none" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function WhatsIcon() {
  return (
    <svg className="lp-wa" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"
      />
    </svg>
  )
}
