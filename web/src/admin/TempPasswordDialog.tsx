import { useEffect, useRef, useState } from 'react'

/**
 * Muestra una sola vez la contraseña temporal del dueño nuevo. Vive solo en el estado de este
 * componente: nunca va a la URL, al historial ni al almacenamiento del navegador.
 */
export default function TempPasswordDialog({
  email,
  storeName,
  password,
  onClose,
}: {
  email: string
  storeName: string
  password: string
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    return () => dialog?.close()
  }, [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(password)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <dialog
      ref={ref}
      className="secret-dialog"
      aria-labelledby="secret-title"
      // Escape no la cierra: así no se pierde sin querer antes de copiarla.
      onCancel={(e) => e.preventDefault()}
    >
      <h2 id="secret-title">Tienda «{storeName}» creada</h2>
      <p>Pásale al dueño su correo y esta contraseña temporal. Al entrar por primera vez tendrá que cambiarla.</p>
      <dl className="secret-box">
        <dt>Correo</dt>
        <dd>{email}</dd>
        <dt>Contraseña temporal</dt>
        <dd>
          <input readOnly value={password} aria-label="Contraseña temporal" onFocus={(e) => e.target.select()} />
        </dd>
      </dl>
      <p className="notice notice-closed">Solo se muestra esta vez. Si la pierdes, habrá que crear otra.</p>
      <p className="sr-only" role="status">
        {copied ? 'Contraseña copiada' : ''}
      </p>
      <div className="secret-actions">
        <button type="button" className="btn btn-ghost" onClick={copy}>
          {copied ? 'Copiada ✓' : 'Copiar contraseña'}
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Ya la compartí
        </button>
      </div>
    </dialog>
  )
}
