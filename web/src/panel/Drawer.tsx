import { useEffect, useRef, type ReactNode } from 'react'
import { IconClose } from './icons'

/** Hoja lateral (en el teléfono sube desde abajo). Con `busy` no se cierra a mitad de un envío. */
export default function Drawer({
  title,
  onClose,
  busy = false,
  foot,
  children,
}: {
  title: string
  onClose: () => void
  busy?: boolean
  foot?: ReactNode
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    return () => d?.close()
  }, [])
  const close = () => !busy && onClose()

  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => e.target === ref.current && close()}
    >
      <div className="drawer-panel">
        <header className="drawer-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={close} disabled={busy} aria-label="Cerrar">
            <IconClose />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
        {foot && <footer className="drawer-foot">{foot}</footer>}
      </div>
    </dialog>
  )
}
