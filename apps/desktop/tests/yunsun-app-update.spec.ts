// [yunsun] P2 整包在线更新（ADR 0056）：appUpdate 配置、签名清单验签、与 stable.yml 的逐项比对、安装前复核、
// 运行时启用条件、固定通道的 preload、协调器接线，以及打包侧的 electron-builder 配置。
// 测试密钥在测试时生成；交叉测试向量只含公钥（与 edu-agent 的 sign-desktop-update.mjs 共用）。
import { EventEmitter } from 'node:events'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_IPC, type DshDesktopProductApi } from '../src/ipc.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { validateDesktopPackageEnvironment } from '../scripts/desktop-package-environment.mjs'
import { desktopElectronBuilderArguments, resolveDesktopPackageTarget } from '../scripts/package-target.ts'
import { parseYunsunAppUpdate, yunsunAppUpdateForPackaging } from '../scripts/yunsun-packaging.mjs'
import {
  APP_UPDATE_MAX_SIZE,
  assertUpdateInfoMatchesManifest,
  canonicalAppManifestBytes,
  parseAppUpdateConfig,
  parseAppUpdateManifest,
  sha512Base64Of,
  verifyAppUpdateManifest,
  type AppUpdateManifest,
} from '../src/yunsun-app-update-manifest.ts'
import { YunsunAppUpdateError, YunsunAppUpdateVerifier } from '../src/yunsun-app-update.ts'
import { parseYunsunPackagedConfig } from '../src/yunsun-preinstall.ts'
import {
  YUNSUN_UPDATES_DISABLED_ARGUMENT,
  YUNSUN_UPDATES_FIXED_CHANNEL_ARGUMENT,
  yunsunUpdatesFixedChannelArguments,
  yunsunUpdatesChannelsExposed,
} from '../src/yunsun-updates-argument.ts'
import { YunsunUpdateOffers, yunsunAppUpdateRuntimeConfig } from '../src/yunsun-updates.ts'

const electron = vi.hoisted(() => ({
  app: { isPackaged: false },
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), off: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}))
vi.mock('electron', () => electron)
vi.mock('electron-updater', () => ({ default: { autoUpdater: { autoDownload: true, autoInstallOnAppQuit: true } } }))
vi.mock('../src/preload-platform.ts', () => ({ markDocumentPlatform: vi.fn(), syncWindowFullscreen: vi.fn() }))
vi.mock('../src/preload-theme.ts', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../src/preload-windows.ts', () => ({ syncWindowsAppearance: vi.fn() }))
vi.mock('../src/preload-mandatory-overlay.ts', () => ({ installMandatoryUpdateOverlay: vi.fn() }))

const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')

const vector = JSON.parse(readFileSync(new URL('./fixtures/yunsun-desktop-update-vector.json', import.meta.url), 'utf8')) as {
  publicKeys: Record<string, string>
  manifest: AppUpdateManifest
  canonical: string
  signature: string
  configCases: { name: string; ok: boolean; value: unknown }[]
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.resetModules()
})
function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'yunsun-app-update-'))
  roots.push(root)
  return root
}

const key = generateKeyPairSync('ed25519')
const publicPem = key.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const publicKeys = { 'app-k1': publicPem }
const SOURCE = 'https://updates.example.com/yunsun/win-x64/'
const INSTALLER = Buffer.from('fake installer bytes')
const sha512 = (data: Buffer): string => createHash('sha512').update(data).digest('base64')
const FILE = 'yunsun-edu-3.1.0-win-x64.exe'
const NOW = Date.parse('2026-12-26T00:00:00Z')

function manifestOf(overrides: Partial<AppUpdateManifest> = {}): AppUpdateManifest {
  return {
    schemaVersion: 1, kind: 'yunsun-desktop-app', version: '3.1.0', target: 'win-x64', file: FILE,
    sha512: sha512(INSTALLER), size: INSTALLER.length, keyId: 'app-k1', expiresAt: '2027-03-26T00:00:00.000Z', ...overrides,
  }
}
function signed(manifest: AppUpdateManifest): { manifest: string; signature: string } {
  return { manifest: JSON.stringify(manifest), signature: sign(null, canonicalAppManifestBytes(manifest), key.privateKey).toString('base64') }
}
function infoOf(overrides: Record<string, unknown> = {}) {
  return { version: '3.1.0', files: [{ url: FILE, sha512: sha512(INSTALLER), size: INSTALLER.length }], path: FILE, sha512: sha512(INSTALLER), ...overrides }
}

describe('appUpdate 配置（edu-agent、dsh 脚本、dsh 运行时共用同一份用例）', () => {
  it.each(vector.configCases)('$name', ({ ok, value }) => {
    if (ok) {
      expect(parseAppUpdateConfig(value)).toEqual(value)
      expect(parseYunsunAppUpdate(value)).toEqual(value)
    } else {
      expect(() => parseAppUpdateConfig(value)).toThrow('yunsun.json: appUpdate')
      expect(() => parseYunsunAppUpdate(value)).toThrow('yunsun.json: appUpdate')
    }
  })

  it('yunsun.json 的 appUpdate 随 parseYunsunPackagedConfig 一起校验，不合法时整个配置报错', () => {
    const base = {
      schemaVersion: 1, serverBaseUrl: 'https://yunsun.example.test',
      bundle: { name: '@yunsun/dsh-edu', version: '0.0.0-build.1', file: 'yunsun-dsh-edu-0.0.0-build.1.tgz' },
    }
    expect(parseYunsunPackagedConfig(base)).not.toHaveProperty('appUpdate')
    const good = { feedUrl: 'https://updates.example.com/', publicKeys }
    expect(parseYunsunPackagedConfig({ ...base, appUpdate: good }).appUpdate).toEqual(good)
    expect(() => parseYunsunPackagedConfig({ ...base, appUpdate: { ...good, feedUrl: 'http://updates.example.com/' } })).toThrow('appUpdate.feedUrl')
  })
})

describe('签名清单', () => {
  it('交叉测试向量：规范化字节与签名', () => {
    const manifest = parseAppUpdateManifest(vector.manifest)
    expect(canonicalAppManifestBytes(manifest).toString('utf8')).toBe(vector.canonical)
    expect(verifyAppUpdateManifest(JSON.stringify(vector.manifest), vector.signature, vector.publicKeys)).toEqual(vector.manifest)
    expect(() => verifyAppUpdateManifest(JSON.stringify({ ...vector.manifest, size: 1 }), vector.signature, vector.publicKeys)).toThrow('签名验证失败')
  })

  it('字段必须恰好是 9 个，kind、target、file、sha512、size 都要合法', () => {
    const base = manifestOf()
    expect(parseAppUpdateManifest(base)).toEqual(base)
    expect(() => parseAppUpdateManifest({ ...base, extra: 1 })).toThrow('字段必须恰好是')
    const { keyId: _keyId, ...missing } = base
    expect(() => parseAppUpdateManifest(missing)).toThrow('字段必须恰好是')
    expect(() => parseAppUpdateManifest({ ...base, kind: 'yunsun-edu-plugin' })).toThrow('kind')
    expect(() => parseAppUpdateManifest({ ...base, target: 'mac-arm64' })).toThrow('target')
    expect(() => parseAppUpdateManifest({ ...base, file: '../x.exe' })).toThrow('file')
    expect(() => parseAppUpdateManifest({ ...base, file: 'a.dmg' })).toThrow('file')
    expect(() => parseAppUpdateManifest({ ...base, sha512: 'abc' })).toThrow('sha512')
    expect(() => parseAppUpdateManifest({ ...base, size: 0 })).toThrow('size')
    expect(() => parseAppUpdateManifest({ ...base, size: APP_UPDATE_MAX_SIZE + 1 })).toThrow('size')
    expect(() => parseAppUpdateManifest({ ...base, version: 'latest' })).toThrow('version')
    expect(() => parseAppUpdateManifest({ ...base, expiresAt: '2027-03-26' })).toThrow('expiresAt')
    expect(() => parseAppUpdateManifest({ ...base, schemaVersion: 2 })).toThrow('schemaVersion')
  })

  it('未知 keyId、非 base64 签名、错误公钥都拒绝', () => {
    const { manifest, signature } = signed(manifestOf())
    expect(verifyAppUpdateManifest(manifest, signature, publicKeys).version).toBe('3.1.0')
    expect(() => verifyAppUpdateManifest(manifest, signature, { other: publicPem })).toThrow('未知 keyId')
    expect(() => verifyAppUpdateManifest(manifest, '!!!', publicKeys)).toThrow('不是 base64')
    expect(() => verifyAppUpdateManifest(manifest, signature, { 'app-k1': vector.publicKeys['test-app-1'] as string })).toThrow('签名验证失败')
    expect(() => verifyAppUpdateManifest('{', signature, publicKeys)).toThrow('不是合法 JSON')
  })
})

describe('清单与 stable.yml 逐项比对', () => {
  const manifest = manifestOf()
  it('一致时通过', () => { expect(() => { assertUpdateInfoMatchesManifest(manifest, infoOf()) }).not.toThrow() })
  it.each([
    ['版本', { version: '3.1.1' }, 'stable.yml 版本'],
    ['文件名', { files: [{ url: 'other-3.1.0-win-x64.exe', sha512: sha512(INSTALLER), size: INSTALLER.length }], path: undefined }, '文件名'],
    ['绝对地址', { files: [{ url: `https://evil.example.com/${FILE}`, sha512: sha512(INSTALLER), size: INSTALLER.length }], path: undefined }, '文件名'],
    ['sha512', { files: [{ url: FILE, sha512: sha512(Buffer.from('x')), size: INSTALLER.length }] }, 'sha512'],
    ['大小', { files: [{ url: FILE, sha512: sha512(INSTALLER), size: 1 }] }, 'size'],
    ['没有大小', { files: [{ url: FILE, sha512: sha512(INSTALLER) }] }, 'size'],
    ['path', { path: 'x.exe' }, 'path'],
    ['顶层 sha512', { sha512: sha512(Buffer.from('x')) }, '顶层 sha512'],
    ['两个 exe', { files: [{ url: FILE }, { url: 'b.exe' }] }, '恰好有一个'],
    ['没有 exe', { files: [] }, '恰好有一个'],
    ['web 安装包', { packages: { x64: { path: 'p.7z' } } }, 'packages'],
  ])('不一致：%s', (_name, overrides, message) => {
    expect(() => { assertUpdateInfoMatchesManifest(manifest, infoOf(overrides)) }).toThrow(message)
  })
})

describe('YunsunAppUpdateVerifier', () => {
  function respond(manifest: string, signature: string, init: ResponseInit = {}) {
    return vi.fn(async (url: string) => new Response(url.endsWith('.json') ? manifest : signature, init))
  }
  function verifier(fetch: ReturnType<typeof respond>, extra: Partial<ConstructorParameters<typeof YunsunAppUpdateVerifier>[0]> = {}) {
    const log = { info: vi.fn(), error: vi.fn() }
    return { log, instance: new YunsunAppUpdateVerifier({ sourceUrl: SOURCE, publicKeys, fetch, log, now: () => NOW, ...extra }) }
  }

  it('检查通过：取清单和签名，请求不允许重定向', async () => {
    const { manifest, signature } = signed(manifestOf())
    const fetch = respond(manifest, signature)
    const { instance, log } = verifier(fetch)
    await instance.verifyAvailable(infoOf())
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([`${SOURCE}stable-manifest.json`, `${SOURCE}stable-manifest.sig`])
    for (const [, init] of fetch.mock.calls as unknown as [string, { redirect: string }][]) expect(init.redirect).toBe('error')
    expect(log.error).not.toHaveBeenCalled()
  })

  it('签名不对、已过期、与 stable.yml 不一致：检查失败，写日志，错误可见', async () => {
    const good = signed(manifestOf())
    for (const [response, info, message] of [
      [{ ...good, signature: signed(manifestOf({ size: 1 })).signature }, infoOf(), '签名验证失败'],
      [signed(manifestOf({ expiresAt: '2026-12-25T00:00:00.000Z' })), infoOf(), '已过期'],
      [good, infoOf({ version: '3.2.0' }), 'stable.yml 版本'],
    ] as const) {
      const { instance, log } = verifier(respond(response.manifest, response.signature))
      const failure = instance.verifyAvailable(info)
      await expect(failure).rejects.toBeInstanceOf(YunsunAppUpdateError)
      await expect(failure).rejects.toThrow(message)
      expect(log.error).toHaveBeenCalledOnce()
    }
  })

  it('HTTP 非 200、重定向、声明或实际超过大小上限、没有响应体：拒绝', async () => {
    const { manifest, signature } = signed(manifestOf())
    const cases: [ReturnType<typeof respond>, string][] = [
      [respond(manifest, signature, { status: 404 }), 'HTTP 404'],
      [respond(manifest, signature, { status: 302, headers: { location: 'https://evil.example.com/' } }), '重定向'],
      [respond(manifest, signature, { status: 200, headers: { 'content-length': '999999' } }), '声明的大小'],
      [respond('x'.repeat(5000), signature), '超过大小上限'],
      [vi.fn(async () => new Response(null, { status: 200 })), '没有响应体'],
    ]
    for (const [fetch, message] of cases) {
      const { instance } = verifier(fetch, { maxManifestBytes: 4096 })
      await expect(instance.verifyAvailable(infoOf())).rejects.toThrow(message)
    }
  })

  it('请求超时：拒绝', async () => {
    const hanging = vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise<Response>((_resolve, reject) => {
      init.signal.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
    }))
    const { instance } = verifier(hanging as unknown as ReturnType<typeof respond>, { timeoutMs: 20 })
    await expect(instance.verifyAvailable(infoOf())).rejects.toThrow('请求超时')
  })

  it('网络错误：拒绝，不静默放行', async () => {
    const { instance, log } = verifier(vi.fn(async () => { throw new Error('connect ECONNREFUSED') }))
    await expect(instance.verifyAvailable(infoOf())).rejects.toThrow('ECONNREFUSED')
    expect(log.error).toHaveBeenCalledOnce()
  })

  describe('安装前复核', () => {
    async function ready(manifestOverrides: Partial<AppUpdateManifest> = {}, bytes: Buffer = INSTALLER) {
      const dir = temporaryRoot()
      const file = join(dir, FILE)
      writeFileSync(file, bytes)
      const response = signed(manifestOf(manifestOverrides))
      const { instance, log } = verifier(respond(response.manifest, response.signature))
      await instance.verifyAvailable(infoOf({
        files: [{ url: FILE, sha512: manifestOverrides.sha512 ?? sha512(INSTALLER), size: manifestOverrides.size ?? INSTALLER.length }],
        sha512: manifestOverrides.sha512 ?? sha512(INSTALLER),
      }))
      instance.recordDownloaded(file)
      return { instance, log, file }
    }

    it('文件未变：通过', async () => {
      const { instance, log } = await ready()
      await expect(instance.verifyDownloadedBeforeInstall('3.1.0')).resolves.toBeUndefined()
      expect(log.error).not.toHaveBeenCalled()
    })

    it('下载后文件被替换（大小不同或内容不同）：拒绝', async () => {
      const first = await ready()
      writeFileSync(first.file, 'tampered')
      await expect(first.instance.verifyDownloadedBeforeInstall('3.1.0')).rejects.toThrow('大小')
      const second = await ready()
      writeFileSync(second.file, Buffer.alloc(INSTALLER.length, 7))
      await expect(second.instance.verifyDownloadedBeforeInstall('3.1.0')).rejects.toThrow('sha512')
      expect(second.log.error).toHaveBeenCalledOnce()
    })

    it('文件被删除：拒绝', async () => {
      const { instance, file } = await ready()
      rmSync(file)
      await expect(instance.verifyDownloadedBeforeInstall('3.1.0')).rejects.toBeInstanceOf(YunsunAppUpdateError)
    })

    it('版本不一致、没有下载记录、文件名不一致、没有验过签：拒绝', async () => {
      const { instance } = await ready()
      await expect(instance.verifyDownloadedBeforeInstall('9.9.9')).rejects.toThrow('不一致')
      instance.recordDownloaded(join(temporaryRoot(), 'other.exe'))
      await expect(instance.verifyDownloadedBeforeInstall('3.1.0')).rejects.toThrow('文件名')
      const fresh = verifier(respond('', '')).instance
      await expect(fresh.verifyDownloadedBeforeInstall('3.1.0')).rejects.toThrow('拒绝安装')
    })

    it('再次检查失败后，之前的校验结果作废', async () => {
      const { instance } = await ready()
      const bad = signed(manifestOf({ expiresAt: '2026-01-01T00:00:00.000Z' }))
      ;(instance as unknown as { options: { fetch: unknown } }).options.fetch = respond(bad.manifest, bad.signature)
      await expect(instance.verifyAvailable(infoOf())).rejects.toThrow('已过期')
      await expect(instance.verifyDownloadedBeforeInstall('3.1.0')).rejects.toThrow('拒绝安装')
    })

    it('sha512Base64Of 与 node:crypto 一致', async () => {
      const file = join(temporaryRoot(), 'a.bin')
      writeFileSync(file, INSTALLER)
      expect(await sha512Base64Of(file)).toBe(sha512(INSTALLER))
    })
  })
})

describe('运行时启用条件', () => {
  function resources(appUpdate: unknown): string {
    const root = temporaryRoot()
    mkdirSync(join(root, 'yunsun'))
    const bundle = 'yunsun-dsh-edu-0.0.0-build.1.tgz'
    writeFileSync(join(root, 'yunsun', 'yunsun.json'), JSON.stringify({
      schemaVersion: 1, serverBaseUrl: 'https://yunsun.example.test',
      bundle: { name: '@yunsun/dsh-edu', version: '0.0.0-build.1', file: bundle },
      ...appUpdate === undefined ? {} : { appUpdate },
    }))
    writeFileSync(join(root, 'yunsun', bundle), '')
    return root
  }
  const appUpdate = { feedUrl: 'https://updates.example.com/yunsun/', publicKeys }

  it('win32 x64 已打包且带 appUpdate：启用，实际源为 <feedUrl>win-x64/', () => {
    expect(yunsunAppUpdateRuntimeConfig(resources(appUpdate), 'win32', 'x64', true)).toEqual({ ...appUpdate, sourceUrl: SOURCE })
  })

  it.each([
    ['没有 appUpdate', undefined, 'win32', 'x64', true],
    ['mac', appUpdate, 'darwin', 'arm64', true],
    ['win32 arm64', appUpdate, 'win32', 'arm64', true],
    ['未打包（开发版）', appUpdate, 'win32', 'x64', false],
  ])('%s：保持关闭', (_name, value, platform, arch, packaged) => {
    expect(yunsunAppUpdateRuntimeConfig(resources(value), platform, arch, packaged)).toBeUndefined()
  })

  it('不是云隼构建（没有 yunsun.json）：保持关闭', () => {
    expect(yunsunAppUpdateRuntimeConfig(temporaryRoot(), 'win32', 'x64', true)).toBeUndefined()
    expect(yunsunAppUpdateRuntimeConfig(undefined, 'win32', 'x64', true)).toBeUndefined()
  })

  it('appUpdate 不合法：抛出，不悄悄关闭', () => {
    expect(() => yunsunAppUpdateRuntimeConfig(resources({ ...appUpdate, feedUrl: 'http://updates.example.com/' }), 'win32', 'x64', true)).toThrow('appUpdate.feedUrl')
  })
})

describe('preload：固定通道', () => {
  async function exposedApi(argv: string[]): Promise<DshDesktopProductApi> {
    vi.stubGlobal('process', { ...process, argv, isMainFrame: true })
    vi.stubGlobal('location', new URL('dsh-app://app/index.html'))
    vi.stubGlobal('navigation', new EventTarget())
    vi.stubGlobal('document', { readyState: 'loading', documentElement: null })
    vi.stubGlobal('window', new EventTarget())
    await import('../src/preload-app.ts')
    return electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  }
  beforeEach(() => { electron.contextBridge.exposeInMainWorld.mockClear() })

  it('参数只在整包更新启用时加', () => {
    expect(yunsunUpdatesFixedChannelArguments(true)).toEqual([YUNSUN_UPDATES_FIXED_CHANNEL_ARGUMENT])
    expect(yunsunUpdatesFixedChannelArguments(false)).toEqual([])
    expect(yunsunUpdatesChannelsExposed(['electron'])).toBe(true)
    expect(yunsunUpdatesChannelsExposed(['electron', YUNSUN_UPDATES_FIXED_CHANNEL_ARGUMENT])).toBe(false)
  })

  it('启用整包更新：暴露 updates（状态、打开、订阅），不暴露 channels，页面不会出现通道选择', async () => {
    const api = await exposedApi(['electron', YUNSUN_UPDATES_FIXED_CHANNEL_ARGUMENT])
    expect(api.updates).toBeDefined()
    expect(api.updates).not.toHaveProperty('channels')
    await api.updates.status()
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(DESKTOP_IPC.updatesStatus)
    await api.updates.open()
    expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith(DESKTOP_IPC.updatesOpen)
    expect(electron.ipcRenderer.invoke).not.toHaveBeenCalledWith(DESKTOP_IPC.updatesChannelGet)
  })

  it('整包更新关闭：仍然不暴露 updates', async () => {
    const api = await exposedApi(['electron', YUNSUN_UPDATES_DISABLED_ARGUMENT])
    expect(api).not.toHaveProperty('updates')
  })

  it('上游构建：channels 照常暴露', async () => {
    const api = await exposedApi(['electron'])
    expect(api.updates.channels).toBeDefined()
  })
})

describe('更新协调器接线', () => {
  function coordinator(verifyAvailable: ((info: unknown) => Promise<void>) | undefined, updateInfo = { version: '9.9.9' }, isUpdateAvailable = true) {
    const checkForUpdates = vi.fn(async () => ({ isUpdateAvailable, updateInfo }))
    const downloadUpdate = vi.fn()
    const updater = Object.assign(new EventEmitter(), { checkForUpdates, downloadUpdate, quitAndInstall: vi.fn() }) as unknown as AppUpdater
    const instance = new DesktopUpdateCoordinator(state => state, async () => true, updater, () => true, () => '1.0.0',
      undefined, 'stable', undefined, undefined, verifyAvailable)
    return { instance, downloadUpdate }
  }

  it('验签通过：进入「有新版」', async () => {
    const verify = vi.fn(async () => {})
    const { instance } = coordinator(verify)
    expect(await instance.check()).toMatchObject({ phase: 'available', version: '9.9.9' })
    expect(verify).toHaveBeenCalledWith({ version: '9.9.9' })
    instance.dispose()
  })

  it('验签失败：检查失败，不进入「有新版」，也不能下载', async () => {
    const { instance, downloadUpdate } = coordinator(async () => { throw new YunsunAppUpdateError('检查更新：签名验证失败') })
    const state = await instance.check(true)
    expect(state).toMatchObject({ phase: 'error', failedOperation: 'check' })
    expect(state.message).toContain('签名验证失败')
    await expect(instance.download('9.9.9')).rejects.toThrow('no checked update')
    expect(downloadUpdate).not.toHaveBeenCalled()
    instance.dispose()
  })

  it('没有新版时不请求清单', async () => {
    const verify = vi.fn(async () => {})
    const { instance } = coordinator(verify, { version: '1.0.0' }, false)
    expect(await instance.check()).toMatchObject({ phase: 'idle' })
    expect(verify).not.toHaveBeenCalled()
    instance.dispose()
  })

  it('没有注入验签函数（上游构建）：行为不变', async () => {
    const { instance } = coordinator(undefined)
    expect(await instance.check()).toMatchObject({ phase: 'available', version: '9.9.9' })
    instance.dispose()
  })
})

describe('打包', () => {
  const windows = { DSH_DESKTOP_UNSIGNED: '1', DSH_DESKTOP_TARGET_PLATFORM: 'win32', DSH_DESKTOP_TARGET_ARCH: 'x64', DSH_DESKTOP_APP_ID: 'com.example.upstream' }
  const feed = { feedUrl: 'https://updates.example.com/yunsun/', publicKeys }
  interface BuilderView {
    publish: unknown
    detectUpdateChannel: boolean
    extraMetadata: Record<string, unknown> & { dshDesktopUpdateChannel: string }
    nsis: { differentialPackage: boolean }
  }
  /** The declaration file types only part of the configuration; a JSON round trip exposes the update-related fields. */
  const builderConfig = (...args: Parameters<typeof createElectronBuilderConfig>): BuilderView =>
    JSON.parse(JSON.stringify(createElectronBuilderConfig(...args))) as BuilderView
  function resourcesDir(appUpdate: unknown): string {
    const root = temporaryRoot()
    writeFileSync(join(root, 'yunsun.json'), JSON.stringify({ schemaVersion: 1, ...appUpdate === undefined ? {} : { appUpdate } }))
    return root
  }

  it('win-x64 且带 appUpdate：无签名构建也写 generic 更新源和 stable 通道', () => {
    const env = { ...windows, YUNSUN_DESKTOP_PRODUCT_NAME: '云隼智教', YUNSUN_RESOURCES_DIR: resourcesDir(feed) }
    const config = builderConfig(env, 'win32', 'x64')
    expect(config.publish).toEqual([{ provider: 'generic', url: 'https://updates.example.com/yunsun/win-x64/', channel: 'stable' }])
    expect(config.extraMetadata.dshDesktopUpdateChannel).toBe('stable')
    expect(config.extraMetadata).not.toHaveProperty('dshMandatoryUpdatePolicy')
    expect(config.nsis.differentialPackage).toBe(true)
    expect(config.detectUpdateChannel).toBe(false)
  })

  it('没有上游 DeepSeek 更新环境变量也能打包，且不会回落到上游地址', () => {
    const env = { ...windows, DSH_DESKTOP_AUTO_UPDATE_ENV: 'production', YUNSUN_RESOURCES_DIR: resourcesDir(feed) }
    const [publish] = builderConfig(env, 'win32', 'x64').publish as { url: string }[]
    expect(publish?.url).not.toContain('deepseek')
  })

  it.each([
    ['没有 appUpdate', undefined, 'win32', 'x64'],
    ['mac-arm64', feed, 'darwin', 'arm64'],
  ])('%s：保持关闭（publish 为 null，不写策略）', (_name, appUpdate, platform, arch) => {
    const env = {
      ...windows, DSH_DESKTOP_TARGET_PLATFORM: platform, DSH_DESKTOP_TARGET_ARCH: arch, YUNSUN_RESOURCES_DIR: resourcesDir(appUpdate),
    }
    const config = builderConfig(env, platform as NodeJS.Platform, arch)
    expect(config.publish).toBeNull()
    expect(config.extraMetadata).not.toHaveProperty('dshMandatoryUpdatePolicy')
  })

  it('appUpdate 不合法：任何目标都打包失败，包括打包前校验', () => {
    const env = { ...windows, YUNSUN_RESOURCES_DIR: resourcesDir({ ...feed, feedUrl: 'http://updates.example.com/' }) }
    expect(() => createElectronBuilderConfig(env, 'win32', 'x64')).toThrow('appUpdate.feedUrl')
    expect(() => createElectronBuilderConfig({ ...env, DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64' }, 'darwin', 'arm64')).toThrow('appUpdate.feedUrl')
    expect(() => { validateDesktopPackageEnvironment(env, { platform: 'win32', arch: 'x64' }, { unsigned: true }) }).toThrow('appUpdate.feedUrl')
  })

  it('yunsun.json 不存在时与现在一致（不报错、不启用）；存在但不是 JSON 时报错', () => {
    expect(yunsunAppUpdateForPackaging({ YUNSUN_RESOURCES_DIR: temporaryRoot() }, 'win32', 'x64')).toBeUndefined()
    expect(yunsunAppUpdateForPackaging({}, 'win32', 'x64')).toBeUndefined()
    const root = temporaryRoot()
    writeFileSync(join(root, 'yunsun.json'), '{')
    expect(() => yunsunAppUpdateForPackaging({ YUNSUN_RESOURCES_DIR: root }, 'win32', 'x64')).toThrow('not valid JSON')
  })

  it('打包命令固定 --publish never，不会自动上传', () => {
    const target = resolveDesktopPackageTarget('win-x64', 'win32', 'x64')
    const args = desktopElectronBuilderArguments(target, false)
    expect(args.slice(args.indexOf('--publish'), args.indexOf('--publish') + 2)).toEqual(['--publish', 'never'])
  })
})

describe('YunsunUpdateOffers', () => {
  it('defers in background or during dialogs, then offers each version once', () => {
    const offers = new YunsunUpdateOffers()
    expect(offers.shouldOffer(undefined, true, false)).toBe(false)
    expect(offers.shouldOffer('3.0.5', false, false)).toBe(false)
    expect(offers.shouldOffer('3.0.5', true, true)).toBe(false)
    expect(offers.shouldOffer('3.0.5', true, false)).toBe(true)
    offers.presented('3.0.5')
    expect(offers.shouldOffer('3.0.5', true, false)).toBe(false)
    expect(offers.shouldOffer('3.0.6', true, false)).toBe(true)
  })
})
