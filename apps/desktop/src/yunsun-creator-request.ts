export interface YunsunCreatorRequest {
  readonly origin: string
  readonly path: string
  readonly token: string
}

const UUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
const SCENE_PATH = new RegExp(`^/creator/scenes/(?:${UUID}(?:/(?:skills(?:/${UUID})?|workbenches(?:/(?:${UUID}|new))?|individual-skills(?:/(?:new|us_[a-z0-9]{12}))?))?)?$`, 'u')
const SKILL_PATH = /^\/creator\/(?:skills\/[A-Za-z0-9_-]{1,128})?$/u
// 应用场景首页的分区查询串用于区分创作入口。
const SCENES_HOME = '/creator/scenes/'
const SECTION_QUERY = /^\?section=(?:workbenches|skills|individual-skills)$/u
const SCENES_API = '/api/me/authoring-scenes'
const GROUP_PAGE = new RegExp(`^/creator/skill-groups/(?:new|${UUID})?$`, 'u')
const GROUP_API = '/api/me/skill-groups'
const GROUP_DETAIL = new RegExp(`^${GROUP_API}/${UUID}$`, 'u')
const GROUP_SUGGEST = new RegExp(`^${GROUP_API}/(?:${UUID}/)?suggest$`, 'u')
const SCENE_DETAIL = new RegExp(`^${SCENES_API}/${UUID}$`, 'u')
const SCENE_ORDER = new RegExp(`^${SCENES_API}/${UUID}/order/(?:workbenches|skills)$`, 'u')
const SCENE_REF = new RegExp(`^${SCENES_API}/${UUID}/refs/(?:workbenches/${UUID}|skills/us_[a-z0-9]{12})$`, 'u')
const SCENE_GROUPS = new RegExp(`^${SCENES_API}/${UUID}/skill-groups$`, 'u')
const SCENE_GROUP_INITIAL_MEMBERS = new RegExp(`^${SCENES_API}/${UUID}/skill-groups/initial-members$`, 'u')
const SCENE_GROUP_DETAIL = new RegExp(`^${SCENES_API}/${UUID}/skill-groups/${UUID}$`, 'u')
const SCENE_GROUP_CONVERT = new RegExp(`^${SCENES_API}/${UUID}/skill-groups/${UUID}/convert-preview$`, 'u')
const SCENE_GROUP_SUGGEST = new RegExp(`^${SCENES_API}/${UUID}/skill-groups/${UUID}/suggest$`, 'u')
const SCENE_GROUP_TEST_RUNS = new RegExp(`^${SCENES_API}/${UUID}/skill-groups/${UUID}/test-runs$`, 'u')
const SCENE_GROUP_TEST_RUN = new RegExp(`^${SCENES_API}/${UUID}/skill-groups/${UUID}/test-runs/${UUID}$`, 'u')
const SCENE_GROUP_TEST_RUN_ACTIONS = new RegExp(`^${SCENES_API}/${UUID}/skill-groups/${UUID}/test-runs/${UUID}/actions$`, 'u')
const SUBMISSIONS_API = '/api/me/tool-market/submissions'
// 送审控件要读取当前账号所属团队和审核状态，只读同源 GET，不带任何团队写操作。
const TEAM_ME_API = '/api/teams/me'
const WORKBENCH_API = '/api/workbenches'
const WORKBENCH_DETAIL = new RegExp(`^${WORKBENCH_API}/${UUID}$`, 'u')
const WORKBENCH_AUTHORING = new RegExp(`^${WORKBENCH_API}/${UUID}/authoring(?:/page)?$`, 'u')
const WORKBENCH_SUBMIT = new RegExp(`^${WORKBENCH_API}/${UUID}/(?:list|submit-revision)$`, 'u')
export const MARKET_APP_ACTION_PATH = '/api/market-app/v1/action'
const MARKET_APP_PAGE = /^\/market-app(?:\/[A-Za-z0-9_-]+)*\/?$/u
const MARKET_WORKBENCH_ID = new RegExp(`^${UUID}$`, 'u')
const MARKET_SKILL_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/u
export const MARKET_APP_NATIVE_ACTION = 'yunsun-market:native-action'

export type MarketAppNativeAction = {
  kind: 'openWorkbench' | 'attachSkill'
  id: string
  version?: number
}

export function parseMarketAppNativeAction(value: string): MarketAppNativeAction | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'yunsun-market:' || url.username || url.password || url.port || url.hash) return undefined
  const id = url.pathname.slice(1)
  const kind = url.hostname === 'open-workbench' && MARKET_WORKBENCH_ID.test(id) ? 'openWorkbench'
    : url.hostname === 'attach-skill' && MARKET_SKILL_ID.test(id) ? 'attachSkill' : undefined
  if (!kind) return undefined
  if (!url.search) return { kind, id }
  if (!/^\?version=[1-9][0-9]*$/u.test(url.search)) return undefined
  const version = Number(url.searchParams.get('version'))
  return Number.isSafeInteger(version) ? { kind, id, version } : undefined
}
const SKILL_API = '/api/me/skills'
const SKILL_DETAIL = /^\/api\/me\/skills\/us_[a-z0-9]{12}$/u
const SKILL_DRAFT = /^\/api\/me\/skills\/us_[a-z0-9]{12}\/draft$/u
const SKILL_PUBLISH = /^\/api\/me\/skills\/us_[a-z0-9]{12}\/(?:publish|publish-revision|submit|list|withdraw-listing)$/u

/**
 * @param path Private Host path, optionally carrying the scene home partition query.
 * @returns Whether the path addresses a Skill or scene creator page.
 */
export function isYunsunCreatorPath(path: string): boolean {
  if (path.trim() !== path) return false
  const index = path.indexOf('?')
  const pathname = index === -1 ? path : path.slice(0, index)
  const search = index === -1 ? '' : path.slice(index)
  if (MARKET_APP_PAGE.test(pathname)) {
    return search === '' || (pathname === '/market-app/creator/scenes/' && SECTION_QUERY.test(search))
  }
  // 只有应用场景首页可带分区查询。
  if (search !== '') return pathname === SCENES_HOME && SECTION_QUERY.test(search)
  return SKILL_PATH.test(pathname) || SCENE_PATH.test(pathname) || GROUP_PAGE.test(pathname)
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

export function creatorWindowPaths(path: string): string[] {
  return path.startsWith('/creator/scenes/') || GROUP_PAGE.test(path) ? [`/market-app${path}`, path] : [path]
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
  if (pathname === MARKET_APP_ACTION_PATH) return method === 'POST' && search === ''
  if (pathname === WORKBENCH_API) {
    return (method === 'GET' && search === '?scope=mine') || (method === 'POST' && search === '')
  }
  if (search !== '') return false
  if (pathname === GROUP_API) return method === 'GET' || method === 'POST'
  if (GROUP_DETAIL.test(pathname)) return method === 'GET' || method === 'PATCH'
  if (GROUP_SUGGEST.test(pathname)) return method === 'POST'
  if (pathname === SCENES_API || pathname === SKILL_API || pathname === SUBMISSIONS_API || SCENE_GROUPS.test(pathname)) {
    return method === 'GET' || method === 'POST'
  }
  if (SCENE_DETAIL.test(pathname)) return method === 'GET' || method === 'PATCH' || method === 'DELETE'
  if (SCENE_REF.test(pathname)) return method === 'PUT' || method === 'DELETE'
  if (SCENE_ORDER.test(pathname) || SKILL_DRAFT.test(pathname) || WORKBENCH_DETAIL.test(pathname)) return method === 'PUT'
  // 四页签编辑页要读取单组详情和旧组转换预览，并回写保存（任务 2）。
  if (SCENE_GROUP_DETAIL.test(pathname)) return method === 'GET' || method === 'PUT'
  if (SCENE_GROUP_CONVERT.test(pathname)) return method === 'GET'
  // 作者试跑（任务 5）：列表/启动、打开恢复、确认动作；其它方法与路径一律不附加桌面账号。
  if (SCENE_GROUP_TEST_RUNS.test(pathname)) return method === 'GET' || method === 'POST'
  if (SCENE_GROUP_TEST_RUN.test(pathname)) return method === 'GET'
  if (SCENE_GROUP_TEST_RUN_ACTIONS.test(pathname)) return method === 'POST'
  if (method === 'GET') {
    return pathname === '/api/auth/get-session' || pathname === `${SKILL_API}/authoring-models` || SKILL_DETAIL.test(pathname)
      || pathname === '/api/agents' || pathname === '/api/skills' || pathname === TEAM_ME_API
      || WORKBENCH_AUTHORING.test(pathname) || SCENE_GROUP_INITIAL_MEMBERS.test(pathname)
  }
  return method === 'POST' && (pathname === `${SKILL_API}/authoring-test`
    || pathname === `${SKILL_API}/authoring-assist` || SKILL_PUBLISH.test(pathname) || WORKBENCH_SUBMIT.test(pathname)
    || SCENE_GROUP_SUGGEST.test(pathname))
}
