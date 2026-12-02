import { describe, expect, it } from 'vitest'
import { creatorRequestUsesAccount, parseYunsunCreatorRequest } from '../src/yunsun-creator-request.ts'

const origin = 'https://edu.example.test'
const request = { origin, path: '/creator/', token: 'fixture-session.signature' }

describe('V3 creator window', () => {
  it('only accepts creator pages and a canonical HTTP origin from the desktop host', () => {
    expect(parseYunsunCreatorRequest(request)).toEqual(request)
    expect(parseYunsunCreatorRequest({ ...request, path: '/creator/skills/us_example' })).toBeDefined()
    expect(parseYunsunCreatorRequest({ ...request, path: '//somewhere.test/creator/' })).toBeUndefined()
    expect(parseYunsunCreatorRequest({ ...request, origin: `${origin}/path` })).toBeUndefined()
    expect(parseYunsunCreatorRequest({ ...request, token: 'bad\r\nheader' })).toBeUndefined()
  })

  it('only uses the desktop account on the same-origin session check and skill APIs', () => {
    for (const path of ['/api/auth/get-session', '/api/me/skills', '/api/me/skills/us_example/draft']) {
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr')).toBe(true)
    }
    for (const path of ['/creator/', '/api/admin/users', '/api/me/skills-other', '/api/auth/sign-in/email']) {
      expect(creatorRequestUsesAccount(new URL(path, origin), origin, 'xhr')).toBe(false)
    }
    expect(creatorRequestUsesAccount(new URL('/api/me/skills', 'https://other.test'), origin, 'xhr')).toBe(false)
    expect(creatorRequestUsesAccount(new URL('/api/me/skills', origin), origin, 'mainFrame')).toBe(false)
  })
})
