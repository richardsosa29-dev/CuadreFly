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

const TOKEN_KEY = 'cf.panel.token'

export const session = {
  get token(): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY)
    } catch {
      return null
    }
  },
  set(token: string | null) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token)
      else localStorage.removeItem(TOKEN_KEY)
    } catch {
      /* almacenamiento bloqueado: la sesión dura solo esta pestaña */
    }
  },
}

export async function api<T>(path: string, init: RequestInit & { auth?: boolean } = {}): Promise<T> {
  const headers = new Headers(init.headers)
  // Con FormData (subir imágenes) el navegador pone el Content-Type con su separador.
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (init.auth && session.token) headers.set('Authorization', `Bearer ${session.token}`)

  let res: Response
  try {
    res = await fetch(path, { ...init, headers })
  } catch {
    throw new ApiError(0, 'Sin conexión. Revisa tus datos o el wifi y vuelve a intentar.')
  }
  if (!res.ok) {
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
