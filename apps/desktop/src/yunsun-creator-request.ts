export interface YunsunCreatorRequest {
  readonly origin: string
  readonly path: string
  readonly token: string
}

const UUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
const SCENE_PATH = new RegExp(`^/creator/scenes/(?:${UUID}/(?:skills|workbenches(?:/(?:${UUID}|new))?))?$`, 'u')
const SKILL_PATH = /^\/creator\/(?:skills\/[A-Za-z0-9_-]{1,128})?$/u
const SCENES_API = '/api/me/authoring-scenes'
const SCENE_DETAIL = new RegExp(`^${SCENES_API}/${UUID}$`, 'u')
const SCENE_ORDER = new RegExp(`^${SCENES_API}/${UUID}/order/(?:workbenches|skills)$`, 'u')
const SCENE_REF = new RegExp(`^${SCENES_API}/${UUID}/refs/(?:workbenches/${UUID}|skills/us_[a-z0-9]{12})$`, 'u')
const SKILL_API = '/api/me/skills'
const SKILL_DETAIL = /^\/api\/me\/skills\/us_[a-z0-9]{12}$/u
const SKILL_DRAFT = /^\/api\/me\/skills\/us_[a-z0-9]{12}\/draft$/u
const SKILL_PUBLISH = /^\/api\/me\/skills\/us_[a-z0-9]{12}\/(?:publish|publish-revision|submit)$/u

/**
 * @param path Private Host path without a query or fragment.
 * @returns Whether the path addresses a Skill or scene creator page.
 */
export function isYunsunCreatorPath(path: string): boolean {
  return path.trim() === path && (SKILL_PATH.test(path) || SCENE_PATH.test(path))
}

/**
 * @param message Private desktop Host message.
 * @returns The validated request or undefined when the window must stay closed.
 */
export function parseYunsunCreatorRequest(message: object): YunsunCreatorRequest | undefined {
  const { origin, path, token } = message as Record<string, unknown>
  if (typeof origin !== 'string' || typeof path !== 'string' || !isYunsunCreatorPath(path)
    || typeof token !== 'string' || !/^[A-Za-z0-9._%~+=/-]{1,2048}$/u.test(token)) return undefined
  if (!URL.canParse(origin)) return undefined
  const address = new URL(origin)
  if (address.origin !== origin || !['http:', 'https:'].includes(address.protocol)) return undefined
  return { origin, path, token }
}

/**
 * @param url Request URL.
 * @param origin Origin selected by the desktop account.
 * @param resourceType Electron resource type.
 * @param method HTTP method.
 * @returns Whether to attach the desktop account to this authoring request.
 */
export function creatorRequestUsesAccount(url: URL, origin: string, resourceType: string, method: string): boolean {
  if (url.origin !== origin || url.username || url.password || resourceType !== 'xhr') return false
  const { pathname, search } = url
  if (pathname === '/api/workbenches') return method === 'GET' && search === '?scope=mine'
  if (search !== '') return false
  if (pathname === SCENES_API || pathname === SKILL_API) return method === 'GET' || method === 'POST'
  if (SCENE_DETAIL.test(pathname)) return method === 'GET' || method === 'PATCH' || method === 'DELETE'
  if (SCENE_REF.test(pathname)) return method === 'PUT' || method === 'DELETE'
  if (SCENE_ORDER.test(pathname) || SKILL_DRAFT.test(pathname)) return method === 'PUT'
  if (method === 'GET') {
    return pathname === '/api/auth/get-session' || pathname === `${SKILL_API}/authoring-models` || SKILL_DETAIL.test(pathname)
  }
  return method === 'POST' && (pathname === `${SKILL_API}/authoring-test`
    || pathname === `${SKILL_API}/authoring-assist` || SKILL_PUBLISH.test(pathname))
}
