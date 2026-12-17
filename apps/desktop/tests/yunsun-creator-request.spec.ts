import { describe, expect, it } from 'vitest'
import { creatorRequestUsesAccount, creatorWindowPaths, marketNativeActionSourceAllowed, parseMarketAppNativeAction, parseYunsunCreatorRequest, shouldLeaveCreatorPage } from '../src/yunsun-creator-request.ts'

const origin = 'https://edu.example.test'
const request = { origin, path: '/creator/', token: 'fixture-session.signature' }
const id = 'fb2d3449-df46-48c1-94d1-326abc9472f3'
const groupApi = `/api/me/skill-groups/${id}`

describe('Yunsun creator window', () => {
  it('recognizes both plugin editor entry points and rejects unrelated standalone paths', () => {
    for (const segment of ['new', id]) {
      const path = `/creator/plugins/${segment}`
      expect(creatorWindowPaths(path)).toEqual([`/market-app${path}`, path])
      for (const page of creatorWindowPaths(path)) {
        expect(parseYunsunCreatorRequest({ ...request, path: page })).toBeDefined()
      }
    }
    for (const path of ['/creator/plugins/admin', `/creator/plugins/${id}/extra`, '/creator/plugins/new?x=1']) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeUndefined()
    }
  })
  it('limits plugin authoring credentials to same-origin creator operations', () => {
    const base = '/api/plugin-market/creator/'
    const allows = (path: string, method: string, type = 'xhr', host = origin) =>
      creatorRequestUsesAccount(new URL(base + path, host), origin, type, method)
    for (const [path, method] of [
      ['plugins', 'GET'], [`plugins/${id}`, 'GET'], ['versions', 'POST'],
      [`revisions/${id}`, 'PATCH'], [`revisions/${id}/cover`, 'POST'],
      [`revisions/${id}/ai-review`, 'POST'], [`revisions/${id}/improve`, 'POST'],
      ['submissions', 'POST'], [`submissions/${id}/withdraw`, 'POST'], [`targets/${id}/unlist`, 'POST'],
    ] as const) {
      expect(allows(path, method)).toBe(true)
      expect(allows(path, method, 'xhr', 'https://other.test')).toBe(false)
      expect(allows(path + '?x=1', method)).toBe(false)
      expect(allows(path, 'DELETE')).toBe(false)
    }
    expect(allows(`revisions/${id}/cover`, 'GET', 'image')).toBe(true)
    expect(allows('plugins', 'GET', 'image')).toBe(false)
    expect(allows('versions', 'GET')).toBe(false)
    expect(allows('plugins/invalid', 'GET')).toBe(false)
  })
  it('authenticates standalone skill group creation and suggestions only on the expected routes', () => {
    const groups = '/api/me/skill-groups'
    const suggest = `${groups}/suggest`
    const allows = (path: string, method = 'POST', type = 'xhr') =>
      creatorRequestUsesAccount(new URL(path, origin), origin, type, method)
    for (const groupId of ['new', id]) {
      const path = `/creator/skill-groups/${groupId}`
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeDefined()
      expect(creatorWindowPaths(path)).toEqual([`/market-app${path}`, path])
    }
    expect(allows(groups)).toBe(true)
    expect(allows(suggest)).toBe(true)
    expect(allows(`${groupApi}/suggest`)).toBe(true)
    expect(allows(suggest, 'GET')).toBe(false)
    expect(allows(suggest, 'POST', 'mainFrame')).toBe(false)
    expect(allows(`https://other.example.test${suggest}`)).toBe(false)
    for (const suffix of ['?x=1', '/', '/extra']) expect(allows(suggest + suffix)).toBe(false)
    expect(allows(`${groups}/invalid/suggest`)).toBe(false)
  })

  it('only accepts creator pages and a canonical HTTP origin from the desktop host', () => {
    expect(parseYunsunCreatorRequest(request)).toEqual(request)
    expect(parseYunsunCreatorRequest({ ...request, path: '/creator/skills/us_example' })).toBeDefined()
    expect(parseYunsunCreatorRequest({ ...request, path: '//somewhere.test/creator/' })).toBeUndefined()
    expect(parseYunsunCreatorRequest({ ...request, origin: `${origin}/path` })).toBeUndefined()
    expect(parseYunsunCreatorRequest({ ...request, token: 'bad\r\nheader' })).toBeUndefined()
  })

  it('allows versioned market application operations through one desktop endpoint', () => {
    const market = '/market-app/'
    const endpoint = '/api/market-app/v1/action'
    expect(parseYunsunCreatorRequest({ ...request, path: market })).toBeDefined()
    expect(parseYunsunCreatorRequest({ ...request, path: `${market}../admin` })).toBeUndefined()
    expect(creatorRequestUsesAccount(new URL(endpoint, origin), origin, 'xhr', 'POST')).toBe(true)
    expect(creatorRequestUsesAccount(new URL(endpoint, origin), origin, 'xhr', 'GET')).toBe(false)
    expect(creatorRequestUsesAccount(new URL(`${endpoint}?url=https://other.test`, origin), origin, 'xhr', 'POST')).toBe(false)
    expect(creatorRequestUsesAccount(new URL(endpoint, 'https://other.test'), origin, 'xhr', 'POST')).toBe(false)
    expect(creatorRequestUsesAccount(new URL(endpoint, origin), origin, 'mainFrame', 'POST')).toBe(false)
  })

  it('prefers the independently released project creator pages and keeps the plain path as fallback', () => {
    expect(creatorWindowPaths('/creator/workbenches/new')).toEqual([
      '/market-app/creator/workbenches/new', '/creator/workbenches/new',
    ])
    expect(creatorWindowPaths(`/creator/skill-groups/${id}`)).toEqual([
      `/market-app/creator/skill-groups/${id}`, `/creator/skill-groups/${id}`,
    ])
    expect(creatorWindowPaths('/creator/')).toEqual(['/creator/'])
    expect(creatorWindowPaths('/creator/skills/us_aaaaaaaaaaaa')).toEqual(['/creator/skills/us_aaaaaaaaaaaa'])
  })

  it('only accepts typed workbench, skill and group-trial actions from the market page', () => {
    expect(parseMarketAppNativeAction(`yunsun-market://open-workbench/${id}`)).toEqual({
      kind: 'openWorkbench', id: id,
    })
    expect(parseMarketAppNativeAction('yunsun-market://attach-skill/us_aaaaaaaaaaaa?version=2')).toEqual({
      kind: 'attachSkill', id: 'us_aaaaaaaaaaaa', version: 2,
    })
    expect(parseMarketAppNativeAction(`yunsun-market://trial-group/${id}`)).toEqual({
      kind: 'trialGroup', id,
    })
    expect(parseMarketAppNativeAction('yunsun-market://trial-group/not-a-uuid')).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://trial-group/${id}?version=1`)).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://trial-group/${id}#x`)).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://trial-workbench/${id}`)).toEqual({ kind: 'trialWorkbench', id })
    expect(parseMarketAppNativeAction(`yunsun-market://trial-workbench/${id}?card=c_1-A`)).toEqual({
      kind: 'trialWorkbench', id, card: 'c_1-A',
    })
    expect(parseMarketAppNativeAction('yunsun-market://trial-workbench/not-a-uuid')).toBeUndefined()
    for (const bad of ['?card=', '?card=a b', '?card=a.b', `?card=${'a'.repeat(101)}`, '?version=1',
      '?card=a&x=1', '?card=a&card=b', '?x=1']) {
      expect(parseMarketAppNativeAction(`yunsun-market://trial-workbench/${id}${bad}`)).toBeUndefined()
    }
    expect(parseMarketAppNativeAction(`yunsun-market://trial-workbench/${id}#x`)).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://trial-workbench/${id}?card=a#x`)).toBeUndefined()
    expect(parseMarketAppNativeAction('yunsun-market://exec/something')).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://open-workbench/${id}?version=0`)).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://open-workbench/${id}?version=2&source=local`)).toBeUndefined()
  })

  it('only uses the desktop account on the same-origin session check and skill APIs', () => {
    const allowed = [
      ['GET', '/api/auth/get-session'], ['GET', '/api/me/skills'], ['POST', '/api/me/skills'],
      ['GET', '/api/me/skills/us_aaaaaaaaaaaa'], ['PUT', '/api/me/skills/us_aaaaaaaaaaaa/draft'],
      ['GET', '/api/me/skills/authoring-models'], ['POST', '/api/me/skills/authoring-test'],
      ['POST', '/api/me/skills/authoring-assist'], ['POST', '/api/me/skills/us_aaaaaaaaaaaa/publish'],
      ['POST', '/api/me/skills/us_aaaaaaaaaaaa/list'], ['POST', '/api/me/skills/us_aaaaaaaaaaaa/withdraw-listing'],
      ['POST', '/api/me/skills/us_aaaaaaaaaaaa/submit'], ['POST', '/api/me/skills/us_aaaaaaaaaaaa/publish-revision'],
    ] as const
    for (const [method, path] of allowed) {
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)).toBe(true)
    }
    for (const path of ['/creator/', '/api/admin/users', '/api/me/skills-other',
      '/api/auth/sign-in/email', '/api/me/skills/us_aaaaaaaaaaaa/unrelated']) {
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', 'GET')).toBe(false)
    }
    expect(creatorRequestUsesAccount(new URL('/api/me/skills', 'https://other.test'), origin, 'xhr', 'GET')).toBe(false)
    expect(creatorRequestUsesAccount(new URL('/api/me/skills', origin), origin, 'mainFrame', 'GET')).toBe(false)
  })

  it('accepts the project creator pages and nothing else under /creator', () => {
    for (const path of ['/creator/', '/creator/skills/us_aaaaaaaaaaaa', '/creator/workbenches/', '/creator/workbenches/new',
      `/creator/workbenches/${id}`, '/creator/skill-groups/', '/creator/skill-groups/new', `/creator/skill-groups/${id}`,
      '/market-app/creator/workbenches/new', `/market-app/creator/skill-groups/${id}`]) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeDefined()
    }
    for (const path of ['https://other.test/creator/workbenches/new', '/creator/scenes/', `/creator/scenes/${id}/skills`,
      '/creator/workbenches/abc', `/creator/skill-groups/${id}/extra`, `/creator/workbenches/${id}/../skill-groups/new`,
      '/creator/skill-groups/%2e%2e/']) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeUndefined()
    }
  })

  it('accepts no query string on any creator page', () => {
    for (const path of ['/creator/?section=workbenches', '/creator/workbenches/new?section=skills',
      `/creator/skill-groups/${id}?from=desktop`, '/creator/scenes/?section=skills',
      '/market-app/creator/skill-groups/new?section=skills']) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeUndefined()
    }
  })

  it('uses the account for the skill-group APIs and the author workbench list', () => {
    const usesAccount = (method: string, path: string) =>
      creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)
    const allowed = [
      ['GET', '/api/me/skill-groups'], ['POST', '/api/me/skill-groups'],
      ['GET', groupApi], ['PATCH', groupApi], ['DELETE', groupApi], ['POST', `${groupApi}/suggest`],
      ['POST', '/api/me/skill-groups/suggest'],
      ['GET', `/api/me/skill-groups?workbenchId=${id}`], ['GET', '/api/workbenches?scope=mine'],
    ] as const
    for (const [method, path] of allowed) {
      expect(usesAccount(method, path)).toBe(true)
      expect(creatorRequestUsesAccount(new URL(path, 'https://other.test'), origin, 'xhr', method)).toBe(false)
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'script', method)).toBe(false)
      if (!path.includes('?')) {
        expect(creatorRequestUsesAccount(new URL(`${path}?extra=1`, origin), origin, 'xhr', method)).toBe(false)
      }
    }
    const denied = [
      ['PUT', '/api/me/skill-groups'], ['DELETE', '/api/me/skill-groups'], ['PUT', groupApi],
      ['GET', `${groupApi}/suggest`], ['PUT', `${groupApi}/suggest`], ['GET', `${groupApi}/unrelated`],
      ['GET', '/api/me/skill-groups/not-a-uuid'], ['DELETE', `${groupApi}/suggest`],
      ['GET', '/api/me/skill-groups/suggest'], ['POST', '/api/me/skill-groups/not-a-uuid/suggest'],
      ['GET', `/api/workbenches/${id}/skill-groups`],
      ['POST', `/api/me/skill-groups?workbenchId=${id}`], ['DELETE', `/api/me/skill-groups?workbenchId=${id}`],
      ['GET', '/api/me/skill-groups?workbenchId=not-a-uuid'], ['GET', '/api/me/skill-groups?workbenchId='],
      ['GET', `/api/me/skill-groups?workbenchId=${id}&x=1`], ['GET', `/api/me/skill-groups?x=1&workbenchId=${id}`],
      ['GET', `/api/me/skill-groups?workbenchId=${id}&workbenchId=${id}`], ['GET', '/api/me/skill-groups?x=1'],
      ['GET', `${groupApi}?workbenchId=${id}`],
      // 场景和运行接口已随 ADR 0048 删除，不再附带桌面账号。
      ['GET', '/api/me/authoring-scenes'], ['POST', '/api/me/authoring-scenes'],
      ['GET', `/api/me/authoring-scenes/${id}`], ['GET', `/api/me/authoring-scenes/${id}/skill-groups`],
      ['POST', `/api/me/authoring-scenes/${id}/skill-groups/${id}/test-runs`],
      ['POST', '/api/tool-market/group-runs'],
      ['POST', '/api/workbenches?scope=mine'], ['GET', '/api/workbenches?scope=market'],
      ['GET', '/api/workbenches'], ['GET', '/api/workbenches/capabilities'], ['GET', '/api/me/audit'],
    ] as const
    for (const [method, path] of denied) expect(usesAccount(method, path)).toBe(false)
  })

  it('limits authoring credentials to the editor and author submission endpoints', () => {
    const workbench = `/api/workbenches/${id}`
    const submissions = '/api/me/tool-market/submissions'
    const allowed = [
      ['GET', '/api/agents'], ['GET', '/api/skills'], ['POST', '/api/workbenches'],
      ['GET', `${workbench}/authoring`], ['PUT', workbench],
      ['POST', `${workbench}/list`], ['POST', `${workbench}/submit-revision`], ['POST', `${workbench}/publish-personal`],
      ['GET', submissions], ['POST', submissions],
    ] as const
    for (const [method, path] of allowed) {
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)).toBe(true)
      expect(creatorRequestUsesAccount(new URL(`${path}?extra=true`, origin), origin, 'xhr', method)).toBe(false)
      expect(creatorRequestUsesAccount(new URL(path, 'https://other.test'), origin, 'xhr', method)).toBe(false)
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'script', method)).toBe(false)
    }
    const denied = [
      ['PUT', '/api/agents'], ['GET', '/api/skills/catalog'], ['DELETE', workbench],
      ['GET', workbench], ['POST', `${workbench}/install`], ['POST', `${workbench}/review`],
      ['GET', '/api/workbenches/not-a-uuid/authoring'], ['DELETE', submissions],
      ['GET', '/api/tool-market/reviews'], ['POST', '/api/me/tool-market/publications/publish'],
    ] as const
    for (const [method, path] of denied) {
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)).toBe(false)
    }
  })

  it('allows the same-origin team read the submission control needs (task 3)', () => {
    const usesAccount = (method: string, path: string, type = 'xhr') =>
      creatorRequestUsesAccount(new URL(path, origin), origin, type, method)
    expect(usesAccount('GET', '/api/teams/me')).toBe(true)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(usesAccount(method, '/api/teams/me')).toBe(false)
    }
    expect(usesAccount('GET', '/api/teams/me?extra=1')).toBe(false)
    expect(usesAccount('GET', '/api/teams/me/unrelated')).toBe(false)
    expect(creatorRequestUsesAccount(new URL('/api/teams/me', 'https://other.test'), origin, 'xhr', 'GET')).toBe(false)
    expect(usesAccount('GET', '/api/teams/me', 'script')).toBe(false)
  })

  it('forwards native actions only from same-origin market-app or creator pages', () => {
    const from = (url: string) => marketNativeActionSourceAllowed(new URL(url), origin)
    expect(from(`${origin}/market-app/creator/skill-groups/${id}`)).toBe(true)
    expect(from(`${origin}/creator/skill-groups/${id}`)).toBe(true)
    expect(from(`${origin}/creator/workbenches/new`)).toBe(true)
    expect(from(`${origin}/creator/`)).toBe(true)
    expect(from(`https://other.test/creator/skill-groups/${id}`)).toBe(false)
    expect(from(`${origin}/creator/scenes/`)).toBe(false)
    expect(from(`${origin}/api/me/skills`)).toBe(false)
    expect(from(`${origin}/`)).toBe(false)
  })

  it('leaves a page with unsaved edits only when the user picks 离开', () => {
    expect(shouldLeaveCreatorPage(0)).toBe(true)
    expect(shouldLeaveCreatorPage(1)).toBe(false)
    expect(shouldLeaveCreatorPage(-1)).toBe(false)
  })
})
