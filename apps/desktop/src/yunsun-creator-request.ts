export interface YunsunCreatorRequest {
  readonly origin: string
  readonly path: string
  readonly token: string
}

export function isYunsunCreatorPath(path: string): boolean {
  return /^\/creator\/(?:skills\/[A-Za-z0-9_-]{1,128})?$/u.test(path)
}

/** Validate the private desktop Host message before opening any renderer. */
export function parseYunsunCreatorRequest(message: object): YunsunCreatorRequest | undefined {
  const { origin, path, token } = message as Record<string, unknown>
  if (typeof origin !== 'string' || typeof path !== 'string' || !isYunsunCreatorPath(path)
    || typeof token !== 'string' || !/^[A-Za-z0-9._%~+=/-]{1,2048}$/u.test(token)) return undefined
  if (!URL.canParse(origin)) return undefined
  const address = new URL(origin)
  if (address.origin !== origin || !['http:', 'https:'].includes(address.protocol)) return undefined
  return { origin, path, token }
}

/** The embedded editor only needs the existing session check and teacher skill APIs. */
export function creatorRequestUsesAccount(url: URL, origin: string, resourceType: string): boolean {
  return url.origin === origin && resourceType === 'xhr'
    && (url.pathname === '/api/auth/get-session'
      || url.pathname === '/api/me/skills'
      || url.pathname.startsWith('/api/me/skills/'))
}
