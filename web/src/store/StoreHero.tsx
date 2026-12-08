import type { CSSProperties, ReactNode } from 'react'

type Props = {
  name: string
  tagline: string | null
  logoUrl: string | null
  coverUrl: string | null
  aside?: ReactNode
  /** Datos rápidos bajo el nombre: abierto, tiempo, delivery. */
  meta?: ReactNode
  /** En la vista previa del panel no es el título de la página. */
  headingLevel?: 1 | 3
}

/** Cabecera de la tienda: logo, nombre, eslogan y portada. La misma en la tienda y en la vista previa del panel. */
export default function StoreHero({ name, tagline, logoUrl, coverUrl, aside, meta, headingLevel = 1 }: Props) {
  const Heading = headingLevel === 1 ? 'h1' : 'h3'
  // Sobre una foto el texto va en blanco con un velo oscuro, para que se lea con cualquier imagen.
  const style = coverUrl
    ? ({
        backgroundImage: `linear-gradient(rgb(20 12 8 / 0.5), rgb(20 12 8 / 0.72)), url("${coverUrl}")`,
      } as CSSProperties)
    : undefined

  return (
    <header className={`store-hero ${coverUrl ? 'has-cover' : ''}`} style={style}>
      <span className="hero-blob a" aria-hidden="true" />
      <span className="hero-blob b" aria-hidden="true" />
      <div className="store-logo" aria-hidden="true">
        {logoUrl ? <img src={logoUrl} alt="" /> : name.charAt(0)}
      </div>
      <div className="store-id">
        <Heading>{name}</Heading>
        {tagline && <p>{tagline}</p>}
      </div>
      {aside}
      {meta && <div className="hero-meta">{meta}</div>}
    </header>
  )
}
