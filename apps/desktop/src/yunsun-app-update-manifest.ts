/**
 * [yunsun] P2 整包在线更新的公共部分（见 edu-agent 的 docs/decisions/0056-desktop-app-online-update.md）：
 * `yunsun.json.appUpdate` 解析、签名清单的解析与验签、清单与 electron-updater 的 updateInfo 的逐项比对、已下载文件的 sha512。
 * 只依赖 node 内置模块和 semver，不依赖 electron，主进程之外也能直接测试。
 * 清单的字段、规范化和签名方式与发布工具 packages/dsh-edu/scripts/sign-desktop-update.mjs 一致，
 * 两边用同一份交叉测试向量（tests/fixtures/yunsun-desktop-update-vector.json）。
 */

import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { valid } from 'semver'

/** 清单的 `kind`，防止和教育插件热更新的清单混用。 */
export const APP_UPDATE_KIND = 'yunsun-desktop-app'
/** 第一期只有 Windows x64；更新源目录为 `<feedUrl><target>/`。 */
export const APP_UPDATE_TARGET = 'win-x64'
/** 固定通道；electron-updater 据此读取 `stable.yml`。 */
export const APP_UPDATE_CHANNEL = 'stable'
/** 签名清单和签名在 `<feedUrl><target>/` 下的文件名。 */
export const APP_UPDATE_MANIFEST_FILE = 'stable-manifest.json'
export const APP_UPDATE_SIGNATURE_FILE = 'stable-manifest.sig'
/** 安装包大小上限（字节）。 */
export const APP_UPDATE_MAX_SIZE = 2 * 1024 * 1024 * 1024

const INSTALLER = /^[A-Za-z0-9][A-Za-z0-9._-]*\.exe$/u
const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/u
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u
const EXPIRES_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u
const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/u

/** `yunsun.json.appUpdate`：更新源基地址和验签公钥。 */
export interface YunsunAppUpdateConfig {
  /** 基地址：https，仅回环地址允许 http；以 / 结尾；没有账号、query、hash。实际源为 `<feedUrl><target>/`。 */
  readonly feedUrl: string
  /** keyId 到 Ed25519 公钥（SPKI PEM）。 */
  readonly publicKeys: Readonly<Record<string, string>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || LOOPBACK_IPV4.test(hostname)
}

/**
 * 校验 `appUpdate` 字段；任何一项不合法都抛出带字段名的错误。
 * @param value - yunsun.json 里的 appUpdate 值（已确认存在）。
 */
export function parseAppUpdateConfig(value: unknown): YunsunAppUpdateConfig {
  if (!isRecord(value)) throw new Error('yunsun.json: appUpdate 必须是对象')
  const feed = value.feedUrl
  if (typeof feed !== 'string') throw new Error('yunsun.json: appUpdate.feedUrl 必须是字符串')
  let url: URL
  try { url = new URL(feed) } catch { throw new Error('yunsun.json: appUpdate.feedUrl 不是合法 URL') }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new Error(`yunsun.json: appUpdate.feedUrl 必须是 https（只有本机回环地址允许 http），收到 ${url.protocol}//${url.hostname}`)
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error('yunsun.json: appUpdate.feedUrl 不能带账号、query 或 hash')
  }
  if (!feed.endsWith('/')) throw new Error('yunsun.json: appUpdate.feedUrl 必须以 / 结尾')
  const keys = value.publicKeys
  if (!isRecord(keys) || Object.keys(keys).length === 0) throw new Error('yunsun.json: appUpdate.publicKeys 至少要有一项')
  const publicKeys: Record<string, string> = {}
  for (const [keyId, pem] of Object.entries(keys)) {
    if (!KEY_ID.test(keyId)) throw new Error(`yunsun.json: appUpdate.publicKeys 的 keyId ${JSON.stringify(keyId)} 不合法`)
    if (typeof pem !== 'string') throw new Error(`yunsun.json: appUpdate.publicKeys.${keyId} 必须是 PEM 字符串`)
    let type: string | undefined
    try { type = createPublicKey(pem).asymmetricKeyType } catch (error) {
      throw new Error(`yunsun.json: appUpdate.publicKeys.${keyId} 不是可解析的公钥：${(error as Error).message}`)
    }
    if (type !== 'ed25519') throw new Error(`yunsun.json: appUpdate.publicKeys.${keyId} 必须是 ed25519 公钥，收到 ${String(type)}`)
    publicKeys[keyId] = pem
  }
  return { feedUrl: feed, publicKeys }
}

/** 签名清单（全部字段必填）。 */
export interface AppUpdateManifest {
  readonly schemaVersion: 1
  readonly kind: typeof APP_UPDATE_KIND
  readonly version: string
  readonly target: typeof APP_UPDATE_TARGET
  readonly file: string
  /** 安装包的 sha512，base64（与 stable.yml 的 sha512 同格式）。 */
  readonly sha512: string
  readonly size: number
  readonly keyId: string
  readonly expiresAt: string
}

/** 契约的 9 个字段，键名字典序。 */
const MANIFEST_KEYS = ['expiresAt', 'file', 'keyId', 'kind', 'schemaVersion', 'sha512', 'size', 'target', 'version'] as const

/**
 * 规范化字节：9 个字段按键名字典序 JSON.stringify（无空格），UTF-8。
 * @param manifest - 已校验的清单。
 */
export function canonicalAppManifestBytes(manifest: AppUpdateManifest): Buffer {
  const ordered: Record<string, unknown> = {}
  for (const key of MANIFEST_KEYS) ordered[key] = manifest[key]
  return Buffer.from(JSON.stringify(ordered), 'utf8')
}

/**
 * 校验清单：必须恰好是 9 个字段，kind、target 固定，file 是 .exe 文件名，version 是 semver 且文件名里带该版本。
 * @param value - 解析后的 JSON。
 */
export function parseAppUpdateManifest(value: unknown): AppUpdateManifest {
  if (!isRecord(value) || value.schemaVersion !== 1) throw new Error('manifest: schemaVersion 必须是 1')
  const keys = Object.keys(value).sort()
  if (keys.length !== MANIFEST_KEYS.length || keys.some((key, index) => key !== MANIFEST_KEYS[index])) {
    throw new Error(`manifest: 字段必须恰好是 ${MANIFEST_KEYS.join(', ')}，收到 ${keys.join(', ')}`)
  }
  if (value.kind !== APP_UPDATE_KIND) throw new Error(`manifest: kind 必须是 ${APP_UPDATE_KIND}`)
  if (value.target !== APP_UPDATE_TARGET) throw new Error(`manifest: target 必须是 ${APP_UPDATE_TARGET}`)
  const text = (key: string): string => {
    const field = value[key]
    if (typeof field !== 'string' || field === '') throw new Error(`manifest: ${key} 必须是非空字符串`)
    return field
  }
  const manifest: AppUpdateManifest = {
    schemaVersion: 1, kind: APP_UPDATE_KIND, version: text('version'), target: APP_UPDATE_TARGET, file: text('file'),
    sha512: text('sha512'), size: value.size as number, keyId: text('keyId'), expiresAt: text('expiresAt'),
  }
  if (valid(manifest.version) === null) throw new Error('manifest: version 必须是 semver')
  if (!INSTALLER.test(manifest.file)) throw new Error('manifest: file 必须是不含路径的 .exe 文件名')
  if (!SHA512_BASE64.test(manifest.sha512)) throw new Error('manifest: sha512 必须是 base64（88 字符）')
  if (!Number.isSafeInteger(manifest.size) || manifest.size <= 0 || manifest.size > APP_UPDATE_MAX_SIZE) throw new Error('manifest: size 超出范围')
  if (!KEY_ID.test(manifest.keyId)) throw new Error('manifest: keyId 格式不合法')
  if (!EXPIRES_AT.test(manifest.expiresAt) || Number.isNaN(Date.parse(manifest.expiresAt))) throw new Error('manifest: expiresAt 必须是 toISOString() 格式')
  return manifest
}

/**
 * 解析并验签清单文本。不检查过期（调用方按场景决定）。
 * @param manifestText - stable-manifest.json 的内容。
 * @param signatureText - stable-manifest.sig 的内容（base64）。
 * @param publicKeys - yunsun.json 里的公钥集合。
 * @returns 通过的清单；任何问题都抛出带原因的错误。
 */
export function verifyAppUpdateManifest(
  manifestText: string, signatureText: string, publicKeys: Readonly<Record<string, string>>,
): AppUpdateManifest {
  let parsed: unknown
  try { parsed = JSON.parse(manifestText) } catch (error) { throw new Error(`manifest: 不是合法 JSON：${(error as Error).message}`) }
  const manifest = parseAppUpdateManifest(parsed)
  const publicKey = publicKeys[manifest.keyId]
  if (publicKey === undefined) throw new Error(`manifest: 未知 keyId ${manifest.keyId}`)
  const signature = signatureText.trim()
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(signature)) throw new Error('manifest: 签名不是 base64')
  if (!verify(null, canonicalAppManifestBytes(manifest), createPublicKey(publicKey), Buffer.from(signature, 'base64'))) {
    throw new Error('manifest: 签名验证失败')
  }
  return manifest
}

/** electron-updater 的 `UpdateInfo` 中参与比对的字段（只取需要的，便于测试）。 */
export interface UpdateInfoLike {
  readonly version: string
  readonly files?: ReadonlyArray<{ readonly url: string; readonly sha512?: string; readonly size?: number }>
  readonly path?: string
  readonly sha512?: string
  readonly packages?: unknown
}

/**
 * 要求 updateInfo 与已验签的清单逐项一致：版本、文件名、sha512、大小。
 * 文件 url 必须就是清单里的文件名（相对路径，不接受绝对地址或子目录），所以安装包只可能来自同一个更新源目录。
 * @param manifest - 已验签的清单。
 * @param info - electron-updater 读到的 stable.yml。
 */
export function assertUpdateInfoMatchesManifest(manifest: AppUpdateManifest, info: UpdateInfoLike): void {
  if (info.version !== manifest.version) throw new Error(`stable.yml 版本 ${info.version} 与签名清单 ${manifest.version} 不一致`)
  if (info.packages !== undefined) throw new Error('stable.yml 含 packages（web 安装包），不接受')
  const installers = (info.files ?? []).filter(file => file.url.toLowerCase().endsWith('.exe'))
  if (installers.length !== 1) throw new Error(`stable.yml 必须恰好有一个 .exe 文件，实际 ${installers.length} 个`)
  const [installer] = installers
  if (installer === undefined) throw new Error('stable.yml 没有 .exe 文件')
  if (installer.url !== manifest.file) throw new Error(`stable.yml 文件名 ${installer.url} 与签名清单 ${manifest.file} 不一致`)
  if (installer.sha512 !== manifest.sha512) throw new Error('stable.yml 的 sha512 与签名清单不一致')
  if (installer.size !== manifest.size) throw new Error(`stable.yml 的 size ${String(installer.size)} 与签名清单 ${manifest.size} 不一致`)
  if (info.path !== undefined && info.path !== manifest.file) throw new Error('stable.yml 的 path 与签名清单不一致')
  if (info.sha512 !== undefined && info.sha512 !== manifest.sha512) throw new Error('stable.yml 顶层 sha512 与签名清单不一致')
}

/**
 * 流式计算文件的 sha512（base64）。
 * @param path - 文件路径。
 */
export function sha512Base64Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(path).on('data', (chunk) => { hash.update(chunk) }).on('error', reject).on('end', () => { resolve(hash.digest('base64')) })
  })
}
