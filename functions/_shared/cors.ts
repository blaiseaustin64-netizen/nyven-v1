
/**
 * CORS helpers — restrict origins to configured production and staging URLs.
 */

export type CorsEnv = {
  APP_URL?: string
  ALLOWED_ORIGINS?: string
  STAGING_ORIGIN?: string
}

function allowedOrigins(env: CorsEnv): string[] | null {
  const list: string[] = []

  const addOrigin = (value?: string) => {
    if (!value) return

    for (const part of value.split(',')) {
      const t = part.trim()
      if (!t) continue

      try {
        list.push(new URL(t).origin)
      } catch {
        /* ignore invalid origin */
      }
    }
  }

  addOrigin(env.APP_URL)
  addOrigin(env.ALLOWED_ORIGINS)
  addOrigin(env.STAGING_ORIGIN)

  return list.length ? [...new Set(list)] : null
}

export function resolveCorsOrigin(request: Request, env: CorsEnv): string {
  const allowed = allowedOrigins(env)
  if (!allowed) return '*'

  const origin = request.headers.get('Origin')

  if (origin && allowed.includes(origin)) return origin

  // Preserve same-origin and non-browser behavior.
  if (!origin) {
    return env.APP_URL ? new URL(env.APP_URL).origin : allowed[0]
  }

  // Do not grant access to an unapproved origin.
  return allowed[0]
}

export function corsHeaders(
  request: Request,
  env: CorsEnv,
  methods = 'GET, POST, OPTIONS',
  extraHeaders = 'Content-Type, Authorization'
): Record<string, string> {
  const origin = resolveCorsOrigin(request, env)

  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': extraHeaders,
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }

  if (origin && origin !== '*') {
    headers['Access-Control-Allow-Credentials'] = 'true'
  }

  return headers
}

export function jsonWithCors(
  request: Request,
  env: CorsEnv,
  body: unknown,
  status: number,
  methods?: string
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(request, env, methods),
    },
  })
}

export function optionsResponse(
  request: Request,
  env: CorsEnv,
  methods = 'GET, POST, OPTIONS',
  extraHeaders = 'Content-Type, Authorization'
): Response {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(request, env, methods, extraHeaders),
  })
}
