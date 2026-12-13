import { describe, expect, it } from 'vitest'
import { creatorRequestUsesAccount, creatorWindowPaths, parseMarketAppNativeAction, parseYunsunCreatorRequest } from '../src/yunsun-creator-request.ts'

const origin = 'https://edu.example.test'
const request = { origin, path: '/creator/', token: 'fixture-session.signature' }
const sceneId = 'fb2d3449-df46-48c1-94d1-326abc9472f3'
const scenePage = `/creator/scenes/${sceneId}`
const sceneApi = `/api/me/authoring-scenes/${sceneId}`

describe('Yunsun creator window', () => {
  it('authenticates standalone skill group creation and suggestions only on the expected routes', () => {
    const groups = '/api/me/skill-groups'
    const suggest = `${groups}/suggest`
    const allows = (path: string, method = 'POST', type = 'xhr') =>
      creatorRequestUsesAccount(new URL(path, origin), origin, type, method)
    for (const id of ['new', sceneId]) {
      const path = `/creator/skill-groups/${id}`
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeDefined()
      expect(creatorWindowPaths(path)).toEqual([`/market-app${path}`, path])
    }
    expect(allows(groups)).toBe(true)
    expect(allows(suggest)).toBe(true)
    expect(allows(`${groups}/${sceneId}/suggest`)).toBe(true)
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

  it('prefers the independently released scene creator and keeps the old path as fallback', () => {
    expect(creatorWindowPaths('/creator/scenes/?section=workbenches')).toEqual([
      '/market-app/creator/scenes/?section=workbenches', '/creator/scenes/?section=workbenches',
    ])
    expect(creatorWindowPaths('/creator/')).toEqual(['/creator/'])
  })

  it('only accepts typed workbench and skill actions from the market page', () => {
    expect(parseMarketAppNativeAction(`yunsun-market://open-workbench/${sceneId}`)).toEqual({
      kind: 'openWorkbench', id: sceneId,
    })
    expect(parseMarketAppNativeAction('yunsun-market://attach-skill/us_aaaaaaaaaaaa?version=2')).toEqual({
      kind: 'attachSkill', id: 'us_aaaaaaaaaaaa', version: 2,
    })
    expect(parseMarketAppNativeAction('yunsun-market://exec/something')).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://open-workbench/${sceneId}?version=0`)).toBeUndefined()
    expect(parseMarketAppNativeAction(`yunsun-market://open-workbench/${sceneId}?version=2&source=local`)).toBeUndefined()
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

  it('accepts scene home, partitions and workbench editors', () => {
    for (const path of ['/creator/scenes/', scenePage, `${scenePage}/workbenches`, `${scenePage}/skills`, `${scenePage}/workbenches/new`,
      `${scenePage}/individual-skills/new`, `${scenePage}/individual-skills/us_aaaaaaaaaaaa`]) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeDefined()
    }
    for (const path of ['https://other.test/creator/scenes/', '/creator/scenes/abc/skills',
      `${scenePage}/skills/x`, `${scenePage}/workbenches/../skills`, `${scenePage}/skills?from=desktop`]) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeUndefined()
    }
  })

  it('accepts the scene home partition query and nothing else', () => {
    for (const path of ['/creator/scenes/?section=workbenches', '/creator/scenes/?section=skills']) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toEqual({ ...request, path })
    }
    for (const path of [
      '/creator/scenes/?section=unknown',
      '/creator/scenes/?section=skills&from=desktop',
      '/creator/scenes/?from=desktop',
      `${scenePage}/skills?section=skills`,
      '/creator/?section=workbenches',
    ]) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeUndefined()
    }
  })

  it('uses the account only for same-origin scene APIs and the author workbench list', () => {
    const usesAccount = (method: string, path: string) =>
      creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)
    const allowed = [
      ['GET', '/api/me/authoring-scenes'], ['POST', '/api/me/authoring-scenes'],
      ['GET', sceneApi], ['PATCH', sceneApi], ['DELETE', sceneApi],
      ['PUT', `${sceneApi}/refs/skills/us_aaaaaaaaaaaa`],
      ['DELETE', `${sceneApi}/refs/skills/us_aaaaaaaaaaaa`],
      ['PUT', `${sceneApi}/order/workbenches`], ['GET', '/api/workbenches?scope=mine'],
    ] as const
    for (const [method, path] of allowed) expect(usesAccount(method, path)).toBe(true)
    const denied = [
      ['GET', 'https://other.test/api/me/authoring-scenes'], ['POST', sceneApi],
      ['PUT', `${sceneApi}/refs/workbenches/not-a-uuid`], ['GET', `${sceneApi}/order/skills`],
      ['GET', `${sceneApi}/unrelated`], ['POST', '/api/workbenches?scope=mine'],
      ['GET', '/api/workbenches?scope=market'], ['GET', '/api/workbenches?scope=mine&scope=market'],
      ['GET', '/api/workbenches'], ['GET', '/api/workbenches/capabilities'],
      ['GET', '/api/me/audit'],
    ] as const
    for (const [method, path] of denied) expect(usesAccount(method, path)).toBe(false)
  })

  it('limits authoring credentials to the editor and author submission endpoints', () => {
    const workbench = `/api/workbenches/${sceneId}`
    const groups = `${sceneApi}/skill-groups`
    const submissions = '/api/me/tool-market/submissions'
    const allowed = [
      ['GET', '/api/agents'], ['GET', '/api/skills'], ['POST', '/api/workbenches'],
      ['GET', `${workbench}/authoring`], ['PUT', workbench],
      ['POST', `${workbench}/list`], ['POST', `${workbench}/submit-revision`],
      ['GET', groups], ['POST', groups], ['GET', `${groups}/initial-members`],
      ['PUT', `${groups}/${sceneId}`], ['GET', submissions], ['POST', submissions],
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
      ['GET', '/api/workbenches/not-a-uuid/authoring'], ['POST', `${groups}/initial-members`],
      ['PUT', `${groups}/not-a-uuid`], ['DELETE', submissions], ['GET', '/api/tool-market/reviews'],
      ['POST', '/api/me/tool-market/publications/publish'],
    ] as const
    for (const [method, path] of denied) {
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)).toBe(false)
    }
  })

  it('allows the four-tab skill group editor deep link and only its read/write APIs (task 2)', () => {
    const groupPath = `${scenePage}/skills/${sceneId}`
    expect(parseYunsunCreatorRequest({ ...request, path: groupPath })).toBeDefined()
    for (const path of [`${scenePage}/skills/new`, `${scenePage}/skills/not-a-uuid`,
      `${groupPath}/extra`, `${groupPath}?from=desktop`]) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeUndefined()
    }
    const usesAccount = (method: string, path: string) =>
      creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)
    const groupApi = `${sceneApi}/skill-groups/${sceneId}`
    const allowed = [
      ['GET', groupApi], ['PUT', groupApi], ['GET', `${groupApi}/convert-preview`],
      ['POST', `${groupApi}/suggest`], ['GET', '/api/me/skills'],
    ] as const
    for (const [method, path] of allowed) expect(usesAccount(method, path)).toBe(true)
    const denied = [
      ['POST', groupApi], ['PATCH', groupApi], ['DELETE', groupApi],
      ['POST', `${groupApi}/convert-preview`], ['PUT', `${groupApi}/convert-preview`],
      ['GET', `${groupApi}/suggest`], ['PUT', `${groupApi}/suggest`],
      ['GET', `${sceneApi}/skill-groups/${sceneId}/unrelated`],
    ] as const
    for (const [method, path] of denied) expect(usesAccount(method, path)).toBe(false)
    expect(creatorRequestUsesAccount(new URL(`${groupApi}?extra=1`, origin), origin, 'xhr', 'GET')).toBe(false)
    expect(creatorRequestUsesAccount(new URL(groupApi, origin), origin, 'script', 'GET')).toBe(false)
    expect(creatorRequestUsesAccount(new URL(groupApi, 'https://other.test'), origin, 'xhr', 'GET')).toBe(false)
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

  it('allows only the four author test-run endpoints on the four-tab editor (task 5)', () => {
    const groupApi = `${sceneApi}/skill-groups/${sceneId}`
    const runs = `${groupApi}/test-runs`
    const one = `${runs}/${sceneId}`
    const actions = `${one}/actions`
    const usesAccount = (method: string, path: string) =>
      creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr', method)
    const allowed = [
      ['GET', runs], ['POST', runs], ['GET', one], ['POST', actions],
    ] as const
    for (const [method, path] of allowed) {
      expect(usesAccount(method, path)).toBe(true)
      expect(creatorRequestUsesAccount(new URL(`${path}?extra=1`, origin), origin, 'xhr', method)).toBe(false)
      expect(creatorRequestUsesAccount(new URL(path, 'https://other.test'), origin, 'xhr', method)).toBe(false)
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'script', method)).toBe(false)
    }
    const denied = [
      ['PUT', runs], ['DELETE', runs], ['PATCH', runs],
      ['POST', one], ['PUT', one], ['DELETE', one],
      ['GET', actions], ['PUT', actions], ['DELETE', actions],
      ['GET', `${runs}/not-a-uuid`], ['POST', `${one}/actions/extra`],
      ['GET', `${groupApi}/test-runs/extra`], ['GET', `${groupApi}/unrelated`],
    ] as const
    for (const [method, path] of denied) expect(usesAccount(method, path)).toBe(false)
  })
})
