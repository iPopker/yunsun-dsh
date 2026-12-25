/**
 * [yunsun] P2 整包在线更新的验签流程（ADR 0056）。不依赖 electron，网络和日志都由调用方注入。
 *
 * electron-updater 在安装包没有 publisherName 时不调用 verifyUpdateCodeSignature，而 stable.yml 的 sha512
 * 和安装包来自同一个源，所以另取一份 Ed25519 签名清单：
 *   1. 检查更新时（`verifyAvailable`）：取清单、验签、检查过期，并与 stable.yml 的版本、文件名、sha512、大小逐项比对。
 *   2. 安装前、停止 Host 之前（`verifyDownloadedBeforeInstall`）：重新计算已下载文件的 sha512 和大小。
 * 任何一步出错都抛出 YunsunAppUpdateError，同时写日志；调用方把它当作检查或安装失败，界面会显示原因。
 */

import { statSync } from 'node:fs'
import { basename } from 'node:path'
import {
  APP_UPDATE_MANIFEST_FILE,
  APP_UPDATE_SIGNATURE_FILE,
  assertUpdateInfoMatchesManifest,
  sha512Base64Of,
  verifyAppUpdateManifest,
  type AppUpdateManifest,
  type UpdateInfoLike,
} from './yunsun-app-update-manifest.ts'

/** 清单和签名各自的大小上限（字节）。 */
export const APP_UPDATE_MANIFEST_MAX_BYTES = 16 * 1024
/** 单个清单请求的总超时。 */
export const APP_UPDATE_REQUEST_TIMEOUT_MS = 15_000

/** 整包更新校验失败；message 面向老师可见的错误详情。 */
export class YunsunAppUpdateError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(`整包更新校验失败：${message}`, options)
    this.name = 'YunsunAppUpdateError'
  }
}

/** 最小的 fetch 形状；主进程注入 electron 的 net.fetch，测试注入假实现。 */
export type AppUpdateFetch = (url: string, init: { readonly redirect: 'error'; readonly signal: AbortSignal; readonly headers: Record<string, string> }) => Promise<Response>

export interface AppUpdateLog {
  info(message: string): void
  error(message: string): void
}

export interface YunsunAppUpdateVerifierOptions {
  /** `<feedUrl><target>/`，以 / 结尾。 */
  readonly sourceUrl: string
  readonly publicKeys: Readonly<Record<string, string>>
  readonly fetch: AppUpdateFetch
  readonly log?: AppUpdateLog
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly maxManifestBytes?: number
}

const consoleLog: AppUpdateLog = {
  info: (message) => { console.info(`[yunsun app-update] ${message}`) },
  error: (message) => { console.error(`[yunsun app-update] ${message}`) },
}

/** 保存一次检查得到的已验签清单和已下载文件路径，并执行两处校验。 */
export class YunsunAppUpdateVerifier {
  private verified: AppUpdateManifest | undefined
  private downloadedFile: string | undefined
  private readonly log: AppUpdateLog
  private readonly now: () => number

  constructor(private readonly options: YunsunAppUpdateVerifierOptions) {
    this.log = options.log ?? consoleLog
    this.now = options.now ?? Date.now
  }

  /**
   * 检查更新时调用：取清单、验签、与 updateInfo 比对。失败时丢弃之前的校验结果。
   * @param info - electron-updater 的 updateInfo（有新版时才调用）。
   */
  async verifyAvailable(info: UpdateInfoLike): Promise<void> {
    this.verified = undefined
    this.downloadedFile = undefined
    try {
      const base = this.options.sourceUrl
      const [manifestText, signatureText] = await Promise.all([
        this.fetchText(`${base}${APP_UPDATE_MANIFEST_FILE}`),
        this.fetchText(`${base}${APP_UPDATE_SIGNATURE_FILE}`),
      ])
      const manifest = verifyAppUpdateManifest(manifestText, signatureText, this.options.publicKeys)
      if (Date.parse(manifest.expiresAt) <= this.now()) throw new Error(`manifest: 已过期（expiresAt=${manifest.expiresAt}）`)
      assertUpdateInfoMatchesManifest(manifest, info)
      this.verified = manifest
      this.log.info(`检查通过：version=${manifest.version} file=${manifest.file} keyId=${manifest.keyId}`)
    } catch (error) {
      throw this.fail('检查更新', error)
    }
  }

  /**
   * 记录 electron-updater 的 `update-downloaded` 事件里的已下载文件。
   * @param file - 事件的 downloadedFile。
   */
  recordDownloaded(file: string): void {
    this.downloadedFile = file
  }

  /**
   * 安装前调用，必须在停止 Host 之前：重新计算已下载文件的 sha512 和大小。
   * @param version - 用户确认安装的版本。
   */
  async verifyDownloadedBeforeInstall(version: string): Promise<void> {
    try {
      const manifest = this.verified
      if (manifest === undefined) throw new Error('没有通过验签的检查结果，拒绝安装')
      if (manifest.version !== version) throw new Error(`确认安装的版本 ${version} 与已验签的版本 ${manifest.version} 不一致`)
      const file = this.downloadedFile
      if (file === undefined) throw new Error('没有记录到已下载的安装包')
      if (basename(file) !== manifest.file) throw new Error(`已下载文件名 ${basename(file)} 与签名清单 ${manifest.file} 不一致`)
      const size = statSync(file).size
      if (size !== manifest.size) throw new Error(`已下载文件大小 ${size} 与签名清单 ${manifest.size} 不一致`)
      const digest = await sha512Base64Of(file)
      if (digest !== manifest.sha512) throw new Error('已下载文件的 sha512 与签名清单不一致')
      this.log.info(`安装前复核通过：version=${manifest.version} size=${size}`)
    } catch (error) {
      throw this.fail('安装前复核', error)
    }
  }

  private fail(stage: string, error: unknown): YunsunAppUpdateError {
    const reason = error instanceof Error ? error.message : String(error)
    this.log.error(`${stage}失败：${reason}`)
    return new YunsunAppUpdateError(`${stage}：${reason}`, { cause: error })
  }

  /** 取一个小文本：禁止重定向，限制超时和大小，只接受 200。 */
  private async fetchText(url: string): Promise<string> {
    const limit = this.options.maxManifestBytes ?? APP_UPDATE_MANIFEST_MAX_BYTES
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, this.options.timeoutMs ?? APP_UPDATE_REQUEST_TIMEOUT_MS)
    try {
      const response = await this.options.fetch(url, { redirect: 'error', signal: controller.signal, headers: { 'Cache-Control': 'no-cache' } })
      if (response.redirected || (response.status >= 300 && response.status < 400)) throw new Error(`${url} 发生重定向，不接受`)
      if (response.status !== 200) throw new Error(`${url} 返回 HTTP ${response.status}`)
      const declared = Number(response.headers.get('content-length') ?? 0)
      if (declared > limit) throw new Error(`${url} 声明的大小 ${declared} 超过上限 ${limit}`)
      if (response.body === null) throw new Error(`${url} 没有响应体`)
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > limit) {
          await reader.cancel()
          throw new Error(`${url} 超过大小上限 ${limit}`)
        }
        chunks.push(value)
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`${url} 请求超时`, { cause: error })
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}
