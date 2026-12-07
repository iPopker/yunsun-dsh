import { describe, expect, it } from 'vitest'
import { creatorRequestUsesAccount, parseYunsunCreatorRequest } from '../src/yunsun-creator-request.ts'

const origin = 'https://edu.example.test'
const request = { origin, path: '/creator/', token: 'fixture-session.signature' }
const sceneId = 'fb2d3449-df46-48c1-94d1-326abc9472f3'
const scenePage = `/creator/scenes/${sceneId}`
const sceneApi = `/api/me/authoring-scenes/${sceneId}`

describe('Yunsun creator window', () => {
  it('only accepts creator pages and a canonical HTTP origin from the desktop host', () => {
    expect(parseYunsunCreatorRequest(request)).toEqual(request)
    expect(parseYunsunCreatorRequest({ ...request, path: '/creator/skills/us_example' })).toBeDefined()
    expect(parseYunsunCreatorRequest({ ...request, path: '//somewhere.test/creator/' })).toBeUndefined()
    expect(parseYunsunCreatorRequest({ ...request, origin: `${origin}/path` })).toBeUndefined()
    expect(parseYunsunCreatorRequest({ ...request, token: 'bad\r\nheader' })).toBeUndefined()
  })

  it('only uses the desktop account on the same-origin session check and skill APIs', () => {
    const allowed = [
      ['GET', '/api/auth/get-session'], ['GET', '/api/me/skills'], ['POST', '/api/me/skills'],
      ['GET', '/api/me/skills/us_aaaaaaaaaaaa'], ['PUT', '/api/me/skills/us_aaaaaaaaaaaa/draft'],
      ['GET', '/api/me/skills/authoring-models'], ['POST', '/api/me/skills/authoring-test'],
      ['POST', '/api/me/skills/authoring-assist'], ['POST', '/api/me/skills/us_aaaaaaaaaaaa/publish'],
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
    for (const path of ['/creator/scenes/', `${scenePage}/workbenches`, `${scenePage}/skills`, `${scenePage}/workbenches/new`]) {
      expect(parseYunsunCreatorRequest({ ...request, path })).toBeDefined()
    }
    for (const path of ['https://other.test/creator/scenes/', '/creator/scenes/abc/skills',
      `${scenePage}/skills/x`, `${scenePage}/workbenches/../skills`, `${scenePage}/skills?from=desktop`]) {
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
})
