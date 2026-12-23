const DEFAULT_TIMEOUT = 5000

interface ApiFetchOptions extends RequestInit {
  timeout?: number
}

/**
 * A failed gateway call. The message is already written for the person using the page: what went
 * wrong (the gateway's own words when it gave any) and what to do about it.
 */
export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export async function apiFetch(url: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { timeout = DEFAULT_TIMEOUT, ...rest } = options
  try {
    return await fetch(url, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(timeout),
      ...rest,
    })
  } catch {
    throw new ApiError(
      'Could not reach the gateway. Check that it is running and that you are still on the network, then try again.',
      0,
    )
  }
}

/** Turns a non-OK response into an ApiError: the gateway's own error text plus the next step. */
export async function failureOf(res: Response): Promise<ApiError> {
  let detail = ''
  try {
    const body = await res.json()
    detail = String(body?.error || body?.message || '')
  } catch {
    // not JSON: fall through to the status-based wording
  }
  if (res.status === 401) {
    return new ApiError('Your Ignition session has ended. Log in to the Gateway again, then retry.', 401)
  }
  if (res.status === 403) {
    // 403 also means "this tag is read-only", where the gateway's own sentence is the whole answer.
    if (detail && !/role|CSRF/i.test(detail)) return new ApiError(detail, 403)
    return new ApiError(
      `${detail || 'This needs the Administrator role.'} Sign in as a gateway Administrator and retry.`,
      403,
    )
  }
  if (res.status === 429) {
    // the gateway's own sentence names the limit and when to retry; fall back to Retry-After as minutes
    const secs = Number(res.headers.get('Retry-After'))
    const wait = secs > 0 ? `${Math.max(1, Math.ceil(secs / 60))} minute(s)` : 'a few minutes'
    return new ApiError(detail || `Too many requests from your account. Try again in ${wait}.`, 429)
  }
  if (detail) return new ApiError(detail, res.status)
  return new ApiError(
    `The gateway answered HTTP ${res.status} without saying why. Look for Logix PLC Emulator entries under Diagnostics > Logs on the gateway, then try again.`,
    res.status,
  )
}

export async function apiGet<T>(url: string): Promise<T> {
  const res = await apiFetch(url)
  if (!res.ok) throw await failureOf(res)
  return res.json() as Promise<T>
}

export async function apiPost<T>(url: string, body: unknown): Promise<T> {
  const res = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw await failureOf(res)
  return res.json() as Promise<T>
}

/** The text to show for any caught value. */
export function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}
