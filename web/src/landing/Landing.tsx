import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import './landing.css'

/* --------------------------------------------------------------------------
   Página pública de venta (dominio raíz).
   Los precios son marcadores: cámbialos en PLANS cuando estén confirmados.
   El número de ventas sale de VITE_SALES_WHATSAPP (formato 58412…); sin él,
   WhatsApp abre el selector de contacto con el mensaje ya escrito.
   -------------------------------------------------------------------------- */

const ROOT_DOMAIN = (import.meta.env.VITE_ROOT_DOMAIN ?? 'cuadrefly.app').toLowerCase()
const SALES_WHATSAPP = (import.meta.env.VITE_SALES_WHATSAPP ?? '').replace(/\D/g, '')

function waLink(text: string) {
  const q = `text=${encodeURIComponent(text)}`
  return SALES_WHATSAPP ? `https://wa.me/${SALES_WHATSAPP}?${q}` : `https://wa.me/?${q}`
}

const HELLO = 'Hola, quiero conocer CuadreFly para mi restaurante.'

type Plan = {
  name: string
  price: string // marcador: monto en USD por confirmar
  blurb: string
  features: string[]
  featured?: boolean
}

const PLANS: Plan[] = [
  {
    name: 'Arranque',
    price: 'XX',
    blurb: 'Para salir a vender en línea esta misma semana.',
    features: ['Tienda con tu marca y subdominio', 'Menú con fotos, $ y Bs', 'Pedidos al panel y a WhatsApp', 'App instalable (PWA)'],
  },
  {
    name: 'Crece',
    price: 'XX',
    blurb: 'Cobra por Pago Móvil sin revisar capturas.',
    features: [
      'Todo lo de Arranque',
      'Pago Móvil conciliado con R4',
      'Panel de pedidos en vivo',
      'Caja y cuadre del día',
      'Delivery por zonas',
    ],
    featured: true,
  },
  {
    name: 'Cadena',
    price: 'XX',
    blurb: 'Varias sucursales, un solo control.',
    features: ['Todo lo de Crece', 'Varias tiendas en una cuenta', 'Usuarios por rol', 'Acompañamiento en la puesta en marcha'],
  },
]

const FAQS: [string, string][] = [
  [
    '¿Necesito saber de tecnología?',
    'No. Te ayudamos a cargar el menú, subes tu logo y eliges tus colores desde el panel. Si sabes usar WhatsApp, sabes usar CuadreFly.',
  ],
  [
    '¿Cómo funciona el Pago Móvil conciliado?',
    'El cliente paga por Pago Móvil y escribe la referencia. CuadreFly la verifica con R4 y marca el pedido como pagado en el panel. Ya no hace falta revisar capturas ni el estado de cuenta.',
  ],
  [
    '¿Los precios se muestran en bolívares?',
    'Cargas tus precios en dólares y la tienda muestra también el monto en bolívares a la tasa del día. Al pagar, la tasa queda congelada unos minutos para que el cliente no se lleve sorpresas.',
  ],
  [
    '¿Mis clientes tienen que descargar algo?',
    'No. La tienda abre desde un enlace. Si quieren, la pueden instalar en la pantalla de inicio como una app, sin pasar por la tienda de aplicaciones.',
  ],
  [
    '¿Puedo tomar pedidos por teléfono o en el mostrador?',
    'Sí. Con el pedido manual los cargas en segundos y entran al mismo panel y a la misma caja que los pedidos en línea.',
  ],
  [
    '¿Cuánto tarda en estar lista mi tienda?',
    'Con el menú a mano, la tienda puede quedar publicada el mismo día. Si tu menú está en Excel, lo importamos.',
  ],
]

export default function Landing() {
  useEffect(() => {
    document.body.classList.add('theme-landing')
    const prevTitle = document.title
    document.title = 'CuadreFly · Tienda en línea y Pago Móvil conciliado para restaurantes'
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
      <Nav />
      <main id="contenido">
        <Hero />
        <Features />
        <Steps />
        <Plans />
        <Faq />
        <Contact />
      </main>
      <Footer />
    </div>
  )
}

/* --- Navegación ---------------------------------------------------------- */

function Nav() {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <header className={`lp-nav ${scrolled ? 'is-scrolled' : ''}`}>
      <div className="lp-wrap lp-nav-in">
        <a className="lp-logo" href="#top" aria-label="CuadreFly, inicio">
          <LogoMark />
          <span>CuadreFly</span>
        </a>
        <nav className="lp-nav-links" aria-label="Secciones">
          <a href="#funciones">Funciones</a>
          <a href="#como-empezar">Cómo empezar</a>
          <a href="#planes">Planes</a>
          <a href="#preguntas">Preguntas</a>
        </nav>
        <div className="lp-nav-actions">
          <Link className="lp-btn lp-btn-ghost" to="/panel">
            Entrar
          </Link>
          <a className="lp-btn lp-btn-primary lp-nav-cta" href="#contacto">
            Quiero mi tienda
          </a>
        </div>
      </div>
    </header>
  )
}

/* --- Portada ------------------------------------------------------------- */

function Hero() {
  const step = (i: number) => ({ '--i': i }) as CSSProperties
  return (
    <section className="lp-hero" id="top">
      <div className="lp-hero-glow" aria-hidden="true" />
      <div className="lp-wrap lp-hero-in">
        <div className="lp-hero-copy">
          <p className="lp-eyebrow lp-rise" style={step(0)}>
            Para restaurantes en Venezuela
          </p>
          <h1 className="lp-rise" style={step(1)}>
            Tu tienda en línea, <span className="lp-grad-text">con el Pago Móvil ya cuadrado.</span>
          </h1>
          <p className="lp-lead lp-rise" style={step(2)}>
            Menú con tu marca, pedidos en vivo y pagos verificados con R4. Tú cocinas; CuadreFly lleva la cuenta.
          </p>
          <div className="lp-hero-ctas lp-rise" style={step(3)}>
            <a className="lp-btn lp-btn-primary lp-btn-lg" href={waLink(HELLO)} target="_blank" rel="noopener noreferrer">
              <WhatsIcon />
              Hablemos por WhatsApp
            </a>
            <Link className="lp-btn lp-btn-glass lp-btn-lg" to="/t/laesquina">
              Ver tienda de demo
            </Link>
          </div>
          <ul className="lp-hero-points lp-rise" style={step(4)}>
            <li>
              <Check /> Precios en $ y Bs
            </li>
            <li>
              <Check /> Sin capturas de pago
            </li>
            <li>
              <Check /> Lista en un día
            </li>
          </ul>
        </div>

        <div className="lp-hero-visual">
          <PhoneMock />
        </div>
      </div>
    </section>
  )
}

function PhoneMock() {
  const items = [
    { name: 'Reina Pepiada', desc: 'Pollo, aguacate y mayonesa', usd: '4,50', bs: '1.125,00', tone: 'a' },
    { name: 'Pabellón', desc: 'Carne mechada, caraotas y tajadas', usd: '6,00', bs: '1.500,00', tone: 'b' },
    { name: 'Cachapa con queso', desc: 'Queso de mano', usd: '5,00', bs: '1.250,00', tone: 'c' },
  ]
  return (
    <div className="lp-phone-stage" role="img" aria-label="Así se ve una tienda hecha con CuadreFly en el teléfono">
      <div className="lp-phone">
        <div className="lp-phone-notch" />
        <div className="lp-phone-screen">
          <div className="lp-ms-bar">Abierto · delivery 25–40 min</div>
          <div className="lp-ms-head">
            <span className="lp-ms-logo">A</span>
            <span className="lp-ms-name">Arepera La Esquina</span>
            <span className="lp-ms-cart">2</span>
          </div>
          <div className="lp-ms-cover">
            <strong>Arepas de verdad, hasta tu puerta.</strong>
            <span>{`laesquina.${ROOT_DOMAIN}`}</span>
          </div>
          <div className="lp-ms-chips">
            <span className="is-on">Arepas</span>
            <span>Cachapas</span>
            <span>Bebidas</span>
          </div>
          <div className="lp-ms-list">
            {items.map((p) => (
              <div className="lp-ms-item" key={p.name}>
                <div>
                  <b>{p.name}</b>
                  <small>{p.desc}</small>
                  <span className="lp-ms-price">
                    ${p.usd} <em>Bs {p.bs}</em>
                  </span>
                </div>
                <i className={`lp-ms-thumb tone-${p.tone}`} />
              </div>
            ))}
          </div>
          <div className="lp-ms-checkout">
            <span>Ver carrito · 2</span>
            <b>$10,50</b>
          </div>
        </div>
      </div>

      <div className="lp-float lp-float-pay">
        <span className="lp-float-icon ok">
          <Check />
        </span>
        <div>
          <b>Pago Móvil conciliado</b>
          <small>Bs 2.625,00 · ref. 004512</small>
        </div>
      </div>
      <div className="lp-float lp-float-order">
        <span className="lp-live-dot" />
        <div>
          <b>Pedido #128 · nuevo</b>
          <small>2 productos · delivery</small>
        </div>
      </div>
    </div>
  )
}

/* --- Funciones ----------------------------------------------------------- */

function Features() {
  return (
    <section className="lp-section" id="funciones">
      <div className="lp-wrap">
        <SectionHead
          kicker="Funciones"
          title="Todo lo que pasa entre el antojo y la caja"
          text="Una sola herramienta para vender, cobrar y despachar. Sin hojas de cálculo ni capturas perdidas en el chat."
        />
        <div className="lp-bento">
          <Feature className="lp-f-store" title="Tienda propia, con tu marca" text="Tu logo, tus colores y tu dirección: un subdominio listo para compartir en Instagram y WhatsApp.">
            <div className="lp-fv-url">
              <span className="lp-fv-lock" />
              <span>
                <b>tutienda</b>.{ROOT_DOMAIN}
              </span>
            </div>
            <div className="lp-fv-swatches" aria-hidden="true">
              <i style={{ background: '#c2410c' }} />
              <i style={{ background: '#cc2e54' }} />
              <i style={{ background: '#8a23d9' }} />
              <i style={{ background: '#138a4f' }} />
            </div>
          </Feature>

          <Feature className="lp-f-pay" title="Pago Móvil conciliado con R4" text="El cliente paga y CuadreFly verifica la referencia con el banco. El pedido pasa a pagado solo.">
            <div className="lp-fv-receipt">
              <div>
                <small>Referencia</small>
                <b>004512</b>
              </div>
              <div>
                <small>Monto</small>
                <b>Bs 2.625,00</b>
              </div>
              <span className="lp-fv-stamp">
                <Check /> Verificado
              </span>
            </div>
          </Feature>

          <Feature className="lp-f-live" title="Pedidos en vivo" text="Cada pedido entra al panel al instante, con aviso sonoro. Muévelo de cocina a despacho con un toque.">
            <div className="lp-fv-board" aria-hidden="true">
              {['Nuevos', 'Cocina', 'Listos'].map((col, i) => (
                <div key={col}>
                  <small>{col}</small>
                  {Array.from({ length: 3 - i }).map((_, j) => (
                    <i key={j} className={i === 0 && j === 0 ? 'is-new' : ''} />
                  ))}
                </div>
              ))}
            </div>
          </Feature>

          <Feature className="lp-f-cash" title="Caja que cuadra" text="Apertura, ventas por método de pago y cierre del día. Sabes cuánto hay y dónde está.">
            <dl className="lp-fv-cash">
              <div>
                <dt>Pago Móvil</dt>
                <dd>$312,00</dd>
              </div>
              <div>
                <dt>Efectivo $</dt>
                <dd>$148,50</dd>
              </div>
              <div className="is-total">
                <dt>Cierre</dt>
                <dd>$460,50</dd>
              </div>
            </dl>
          </Feature>

          <Feature className="lp-f-manual" title="Pedido manual" text="¿Llamaron por teléfono o pidieron en el mostrador? Cárgalo en segundos y entra al mismo flujo.">
            <div className="lp-fv-manual" aria-hidden="true">
              <span>Mostrador</span>
              <span className="is-on">Teléfono</span>
              <span>WhatsApp</span>
            </div>
          </Feature>

          <Feature className="lp-f-zones" title="Delivery por zonas" text="Define zonas, tarifa y tiempo estimado. El cliente ve el costo antes de pagar.">
            <div className="lp-fv-zones" aria-hidden="true">
              <span>Centro · $1</span>
              <span>Este · $2</span>
              <span>Sur · $3</span>
            </div>
          </Feature>

          <Feature className="lp-f-pwa" title="Se instala como app" text="Tus clientes la agregan a la pantalla de inicio. Sin tiendas de aplicaciones, sin descargas pesadas.">
            <div className="lp-fv-home" aria-hidden="true">
              <i />
              <i />
              <i className="is-app">A</i>
              <i />
            </div>
          </Feature>
        </div>
      </div>
    </section>
  )
}

function Feature({ className, title, text, children }: { className: string; title: string; text: string; children?: ReactNode }) {
  return (
    <article className={`lp-feature lp-reveal ${className}`}>
      {children && <div className="lp-feature-visual">{children}</div>}
      <h3>{title}</h3>
      <p>{text}</p>
    </article>
  )
}

/* --- Cómo empezar -------------------------------------------------------- */

function Steps() {
  const steps = [
    ['Escríbenos', 'Nos cuentas de tu negocio por WhatsApp y creamos tu cuenta.'],
    ['Carga tu menú', 'Fotos, precios en dólares y tu marca. Si lo tienes en Excel, lo importamos.'],
    ['Comparte tu enlace', 'Publícalo en tus redes y empieza a recibir pedidos pagados.'],
  ]
  return (
    <section className="lp-section lp-section-tint" id="como-empezar">
      <div className="lp-wrap">
        <SectionHead kicker="Cómo empezar" title="Tres pasos y estás vendiendo" />
        <ol className="lp-steps">
          {steps.map(([t, d], i) => (
            <li key={t} className="lp-step lp-reveal">
              <span className="lp-step-n">{i + 1}</span>
              <h3>{t}</h3>
              <p>{d}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

/* --- Planes -------------------------------------------------------------- */

function Plans() {
  return (
    <section className="lp-section lp-section-ink" id="planes">
      <div className="lp-wrap">
        <SectionHead kicker="Planes" title="Un plan para cada momento de tu negocio" text="Precios mensuales en dólares. Sin contratos de permanencia." dark />
        <div className="lp-plans">
          {PLANS.map((p) => (
            <article key={p.name} className={`lp-plan lp-reveal ${p.featured ? 'is-featured' : ''}`}>
              {p.featured && <span className="lp-plan-badge">El más elegido</span>}
              <h3>{p.name}</h3>
              <p className="lp-plan-blurb">{p.blurb}</p>
              <p className="lp-plan-price">
                <span className="lp-plan-cur">$</span>
                <span className="lp-plan-amt">{p.price}</span>
                <span className="lp-plan-per">/mes</span>
              </p>
              <ul>
                {p.features.map((f) => (
                  <li key={f}>
                    <Check /> {f}
                  </li>
                ))}
              </ul>
              <a
                className={`lp-btn lp-btn-lg ${p.featured ? 'lp-btn-primary' : 'lp-btn-glass'}`}
                href={waLink(`Hola, me interesa el plan ${p.name} de CuadreFly.`)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Elegir {p.name}
              </a>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

/* --- Preguntas ----------------------------------------------------------- */

function Faq() {
  return (
    <section className="lp-section" id="preguntas">
      <div className="lp-wrap lp-faq-wrap">
        <SectionHead kicker="Preguntas frecuentes" title="Lo que nos preguntan antes de empezar" />
        <div className="lp-faq">
          {FAQS.map(([q, a]) => (
            <details key={q} className="lp-reveal">
              <summary>
                {q}
                <span className="lp-faq-icon" aria-hidden="true" />
              </summary>
              <p>{a}</p>
            </details>
          ))}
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
    <section className="lp-section" id="contacto">
      <div className="lp-wrap">
        <div className="lp-contact lp-reveal">
          <div className="lp-contact-copy">
            <h2>¿Listo para vender con tu propia tienda?</h2>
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
              <button type="button" className="lp-btn lp-btn-white lp-btn-lg" onClick={whatsapp}>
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
              <button className="lp-btn lp-btn-white lp-btn-lg" type="submit" disabled={state === 'sending'}>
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

function Footer() {
  return (
    <footer className="lp-footer">
      <div className="lp-wrap lp-footer-in">
        <span className="lp-logo">
          <LogoMark />
          <span>CuadreFly</span>
        </span>
        <nav aria-label="Enlaces del pie">
          <a href="#planes">Planes</a>
          <a href="#preguntas">Preguntas</a>
          <Link to="/panel">Entrar al panel</Link>
        </nav>
        <small>© {new Date().getFullYear()} CuadreFly · Hecho en Venezuela</small>
      </div>
    </footer>
  )
}

/* --- Piezas -------------------------------------------------------------- */

function SectionHead({ kicker, title, text, dark }: { kicker: string; title: string; text?: string; dark?: boolean }) {
  return (
    <div className={`lp-head lp-reveal ${dark ? 'is-dark' : ''}`}>
      <p className="lp-eyebrow">{kicker}</p>
      <h2>{title}</h2>
      {text && <p>{text}</p>}
    </div>
  )
}

function LogoMark() {
  return (
    <svg className="lp-logo-mark" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="lp-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff6b2c" />
          <stop offset=".52" stopColor="#ff2e63" />
          <stop offset="1" stopColor="#9b2cf5" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#lp-g)" />
      <path d="M9 17.5l4.5 4.5L23 11" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function Check() {
  return (
    <svg className="lp-check" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M5 10.5l3.2 3.2L15 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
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
