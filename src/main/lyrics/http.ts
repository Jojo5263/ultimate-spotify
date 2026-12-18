export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

export function isRateLimitedError(err: unknown): boolean {
  return err instanceof HttpError && (err.status === 429 || err.status === 503)
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message))
}

/** Kombiniert externes Signal + Timeout zu einem AbortSignal. Gibt Cleanup zurück. */
export function combinedSignal(
  external: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController()
  let didTimeout = false
  const timer = setTimeout(() => {
    didTimeout = true
    controller.abort()
  }, timeoutMs)
  const onExternalAbort = (): void => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onExternalAbort, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (external) external.removeEventListener('abort', onExternalAbort)
    },
    timedOut: () => didTimeout
  }
}

type FetchOptions = {
  headers?: Record<string, string>
  timeoutMs?: number
  signal?: AbortSignal
}

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<string> {
  const { signal, cleanup } = combinedSignal(opts.signal, opts.timeoutMs ?? 5000)
  try {
    const res = await fetch(url, { signal, headers: opts.headers })
    if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status} for ${redacted(url)}`)
    return await res.text()
  } finally {
    cleanup()
  }
}

export async function fetchJson<T = unknown>(url: string, opts: FetchOptions = {}): Promise<T> {
  const { signal, cleanup } = combinedSignal(opts.signal, opts.timeoutMs ?? 5000)
  try {
    const res = await fetch(url, { signal, headers: opts.headers })
    if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status} for ${redacted(url)}`)
    return (await res.json()) as T
  } finally {
    cleanup()
  }
}

/** URL ohne Query-Parameter loggen (keine Keys/Tokens in Logs). */
export function redacted(url: string): string {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`
  } catch {
    return url
  }
}

export const DEFAULT_HEADERS = {
  'User-Agent': 'UltimateSpotify/1.0 (local TV display client)',
  Accept: 'application/json'
} as const
