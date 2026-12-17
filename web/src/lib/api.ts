export type Problem = { code: string; message: string; product_id: string | null }

export class ApiError extends Error {
  status: number
  problems: Problem[]
  constructor(status: number, message: string, problems: Problem[] = []) {
    super(message)
    this.status = status
    this.problems = problems
  }
}

/**
 * La sesión del panel vive en una cookie HttpOnly que pone la API (el JavaScript no la ve ni la
 * guarda). Si una llamada del panel responde 401, la sesión venció o se cerró en otro lado: se
 * avisa con este evento para volver a la pantalla de ingreso.
 */
export const SESSION_EXPIRED = 'cf:session-expired'

/** `auth`: llamada del panel; un 401 cierra la sesión en pantalla. */
export async function api<T>(path: string, init: RequestInit & { auth?: boolean } = {}): Promise<T> {
  const headers = new Headers(init.headers)
  // Con FormData (subir imágenes) el navegador pone el Content-Type con su separador.
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  // Prueba de que la llamada sale de esta app (la API la exige al cambiar algo: protección CSRF).
  headers.set('X-Requested-With', 'cuadrefly')
  const { auth, ...rest } = init

  let res: Response
  try {
    res = await fetch(path, { ...rest, headers, credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, 'Sin conexión. Revisa tus datos o el wifi y vuelve a intentar.')
  }
  if (!res.ok) {
    if (auth && res.status === 401) window.dispatchEvent(new Event(SESSION_EXPIRED))
    let detail = 'Algo salió mal. Intenta de nuevo.'
    let problems: Problem[] = []
    try {
      const body = await res.json()
      if (typeof body.detail === 'string') detail = body.detail
      else if (body.detail?.message) {
        detail = body.detail.message
        problems = body.detail.problems ?? []
      } else if (Array.isArray(body.detail) && body.detail[0]?.msg) {
        // Errores de validación: se muestra el primero, sin el prefijo técnico.
        detail = String(body.detail[0].msg).replace(/^Value error, /, '')
      }
    } catch {
      /* respuesta sin JSON */
    }
    throw new ApiError(res.status, detail, problems)
  }
  // 204 (borrar, por ejemplo) no trae cuerpo.
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}
