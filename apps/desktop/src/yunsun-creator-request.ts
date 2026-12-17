export interface YunsunCreatorRequest {
  readonly origin: string
  readonly path: string
  readonly token: string
}

const UUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
// 创作中心（ADR 0048）：技能、工作台、技能组和插件。页面地址不带查询串。
const PLUGIN_PAGE = new RegExp(`^/creator/plugins/(?:(?:new|${UUID})/?)?$`, 'u')
const PROJECT_PATH = new RegExp(`^/creator/(?:workbenches|skill-groups)/(?:new|${UUID})?$`, 'u')
const SKILL_PATH = /^\/creator\/(?:skills\/[A-Za-z0-9_-]{1,128})?$/u
const SKILL_GROUPS_API = '/api/me/skill-groups'
const SKILL_GROUP_DETAIL = new RegExp(`^${SKILL_GROUPS_API}/${UUID}$`, 'u')
// 已保存的组走 /:id/suggest；未保存的新组走 /suggest。
const SKILL_GROUP_SUGGEST = new RegExp(`^${SKILL_GROUPS_API}/(?:${UUID}/)?suggest$`, 'u')
const SUBMISSIONS_API = '/api/me/tool-market/submissions'
const PLUGIN_API = '/api/plugin-market/creator'
const PLUGIN_LIST_OR_DETAIL = new RegExp(`^${PLUGIN_API}/plugins(?:/${UUID})?$`, 'u')
const PLUGIN_REVISION = new RegExp(`^${PLUGIN_API}/revisions/${UUID}$`, 'u')
const PLUGIN_ASSIST = new RegExp(`^${PLUGIN_API}/revisions/${UUID}/(?:ai-review|improve)$`, 'u')
const PLUGIN_COVER = new RegExp(`^${PLUGIN_API}/revisions/${UUID}/cover$`, 'u')
const PLUGIN_ACTION = new RegExp(`^${PLUGIN_API}/(?:versions|submissions(?:/${UUID}/withdraw)?|targets/${UUID}/unlist)$`, 'u')
// 送审控件要读取当前账号所属团队和审核状态，只读同源 GET，不带任何团队写操作。
const TEAM_ME_API = '/api/teams/me'
const WORKBENCH_API = '/api/workbenches'
const WORKBENCH_DETAIL = new RegExp(`^${WORKBENCH_API}/${UUID}$`, 'u')
const WORKBENCH_AUTHORING = new RegExp(`^${WORKBENCH_API}/${UUID}/authoring(?:/page)?$`, 'u')
// 工作台私有技能组列表（只读）：唯一允许带查询串的技能组请求，单参数、严格 UUID。
const WORKBENCH_GROUPS_QUERY = new RegExp(`^\\?workbenchId=${UUID}$`, 'u')
const WORKBENCH_SUBMIT = new RegExp(`^${WORKBENCH_API}/${UUID}/(?:list|submit-revision|publish-personal)$`, 'u')
export const MARKET_APP_ACTION_PATH = '/api/market-app/v1/action'
const MARKET_APP_PAGE = /^\/market-app(?:\/[A-Za-z0-9_-]+)*\/?$/u
const MARKET_WORKBENCH_ID = new RegExp(`^${UUID}$`, 'u')
const MARKET_SKILL_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/u
const MARKET_CARD_QUERY = /^\?card=[A-Za-z0-9_-]{1,100}$/u
export const MARKET_APP_NATIVE_ACTION = 'yunsun-market:native-action'

export type MarketAppNativeAction = {
  kind: 'openWorkbench' | 'attachSkill' | 'trialGroup' | 'trialWorkbench'
  id: string
  version?: number
  card?: string
}

export function parseMarketAppNativeAction(value: string): MarketAppNativeAction | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'yunsun-market:' || url.username || url.password || url.port || url.hash) return undefined
  const id = url.pathname.slice(1)
  const kind = url.hostname === 'open-workbench' && MARKET_WORKBENCH_ID.test(id) ? 'openWorkbench'
    : url.hostname === 'attach-skill' && MARKET_SKILL_ID.test(id) ? 'attachSkill'
      : url.hostname === 'trial-group' && MARKET_WORKBENCH_ID.test(id) ? 'trialGroup'
        : url.hostname === 'trial-workbench' && MARKET_WORKBENCH_ID.test(id) ? 'trialWorkbench' : undefined
  if (!kind) return undefined
  if (!url.search) return { kind, id }
  // 工作台草稿试跑只接受唯一的 ?card=<任务卡 id>。
  if (kind === 'trialWorkbench') {
    return MARKET_CARD_QUERY.test(url.search) ? { kind, id, card: url.search.slice('?card='.length) } : undefined
  }
  // 草稿技能组没有发布版本，试跑动作不接受 version。
  if (kind === 'trialGroup') return undefined
  if (!/^\?version=[1-9][0-9]*$/u.test(url.search)) return undefined
  const version = Number(url.searchParams.get('version'))
  return Number.isSafeInteger(version) ? { kind, id, version } : undefined
}
const SKILL_API = '/api/me/skills'
const SKILL_DETAIL = /^\/api\/me\/skills\/us_[a-z0-9]{12}$/u
const SKILL_DRAFT = /^\/api\/me\/skills\/us_[a-z0-9]{12}\/draft$/u
const SKILL_PUBLISH = /^\/api\/me\/skills\/us_[a-z0-9]{12}\/(?:publish|publish-revision|submit|list|withdraw-listing)$/u

/**
 * @param path Private Host path; creator pages never carry a query string.
 * @returns Whether the path addresses a creator or market page.
 */
export function isYunsunCreatorPath(path: string): boolean {
  if (path.trim() !== path || path.includes('?')) return false
  return MARKET_APP_PAGE.test(path) || SKILL_PATH.test(path) || PROJECT_PATH.test(path) || PLUGIN_PAGE.test(path)
}

/**
 * @param source Page that triggered a `yunsun-market:` navigation.
 * @param origin Origin selected by the desktop account.
 * @returns Whether native actions from this page may be forwarded to the owner window.
 */
export function marketNativeActionSourceAllowed(source: URL, origin: string): boolean {
  if (source.origin !== origin) return false
  return source.pathname.startsWith('/market-app/') || isYunsunCreatorPath(source.pathname)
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
  return path.startsWith('/creator/workbenches/') || path.startsWith('/creator/skill-groups/') || PLUGIN_PAGE.test(path)
    ? [`/market-app${path}`, path] : [path]
}

/**
 * @param url Request URL.
 * @param origin Origin selected by the desktop account.
 * @param resourceType Electron resource type.
 * @param method HTTP method.
 * @returns Whether to attach the desktop account to this authoring request.
 */
export function creatorRequestUsesAccount(url: URL, origin: string, resourceType: string, method: string): boolean {
  if (url.origin !== origin || url.username || url.password) return false
  const { pathname, search } = url
  if (resourceType === 'image') return method === 'GET' && !search && PLUGIN_COVER.test(pathname)
  if (resourceType !== 'xhr') return false
  if (pathname === MARKET_APP_ACTION_PATH) return method === 'POST' && search === ''
  if (pathname === WORKBENCH_API) {
    return (method === 'GET' && search === '?scope=mine') || (method === 'POST' && search === '')
  }
  if (pathname === SKILL_GROUPS_API && method === 'GET' && WORKBENCH_GROUPS_QUERY.test(search)) return true
  if (search !== '') return false
  if (PLUGIN_LIST_OR_DETAIL.test(pathname)) return method === 'GET'
  if (PLUGIN_REVISION.test(pathname)) return method === 'PATCH'
  if (PLUGIN_COVER.test(pathname)) return method === 'GET' || method === 'POST'
  if (PLUGIN_ACTION.test(pathname) || PLUGIN_ASSIST.test(pathname)) return method === 'POST'
  if (pathname === SKILL_GROUPS_API || pathname === SKILL_API || pathname === SUBMISSIONS_API) {
    return method === 'GET' || method === 'POST'
  }
  if (SKILL_GROUP_DETAIL.test(pathname)) return method === 'GET' || method === 'PATCH' || method === 'DELETE'
  if (SKILL_DRAFT.test(pathname) || WORKBENCH_DETAIL.test(pathname)) return method === 'PUT'
  if (method === 'GET') {
    return pathname === '/api/auth/get-session' || pathname === `${SKILL_API}/authoring-models` || SKILL_DETAIL.test(pathname)
      || pathname === '/api/agents' || pathname === '/api/skills' || pathname === TEAM_ME_API
      || WORKBENCH_AUTHORING.test(pathname)
  }
  return method === 'POST' && (pathname === `${SKILL_API}/authoring-test`
    || pathname === `${SKILL_API}/authoring-assist` || SKILL_PUBLISH.test(pathname) || WORKBENCH_SUBMIT.test(pathname)
    || SKILL_GROUP_SUGGEST.test(pathname))
}

/** 「有未保存的修改」确认框的按钮：0 = 离开，1 = 留下。 */
export const CREATOR_LEAVE_BUTTONS = ['离开', '留下'] as const

/** 仅当用户明确选了「离开」时才放行页面卸载；关闭框等其他结果一律留下。 */
export function shouldLeaveCreatorPage(choice: number): boolean {
  return choice === 0
}
