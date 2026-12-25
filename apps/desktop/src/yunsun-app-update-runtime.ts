/**
 * [yunsun] P2 整包在线更新的主进程接线（ADR 0056）：把 yunsun.json 的 appUpdate 接到 electron-updater，
 * 并把验签流程（yunsun-app-update.ts）接到 Electron 的网络栈。只给 main.ts 使用，依赖 electron，不做单元测试。
 */

import { net } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateDownloadedEvent, UpdateInfo } from 'electron-updater'
import { APP_UPDATE_CHANNEL } from './yunsun-app-update-manifest.ts'
import { YunsunAppUpdateVerifier } from './yunsun-app-update.ts'
import type { YunsunAppUpdateRuntimeConfig } from './yunsun-updates.ts'

/** 主进程使用的整包更新接线。 */
export interface YunsunAppUpdateRuntime {
  /** 传给更新协调器：有新版时验签并与 stable.yml 比对，失败即检查失败。 */
  readonly verifyAvailable: (info: UpdateInfo) => Promise<void>
  /** 安装前、停止 Host 之前调用：重新计算已下载文件的 sha512 和大小。 */
  readonly verifyBeforeInstall: (version: string) => Promise<void>
  /**
   * 更新协调器创建之后调用一次：更新源以 yunsun.json 为准（不信任 app-update.yml），通道固定 stable，并记录已下载文件。
   * 必须在协调器替换 autoUpdater.httpExecutor 之后调用，因为 provider 在 setFeedURL 时取走当时的 executor。
   */
  readonly attach: () => void
}

/**
 * @param config - 已解析的运行时配置。
 */
export function createYunsunAppUpdateRuntime(config: YunsunAppUpdateRuntimeConfig): YunsunAppUpdateRuntime {
  const { autoUpdater } = electronUpdater
  const verifier = new YunsunAppUpdateVerifier({
    sourceUrl: config.sourceUrl,
    publicKeys: config.publicKeys,
    fetch: (url, init) => net.fetch(url, init),
  })
  return {
    verifyAvailable: info => verifier.verifyAvailable(info),
    verifyBeforeInstall: version => verifier.verifyDownloadedBeforeInstall(version),
    attach: () => {
      autoUpdater.setFeedURL({ provider: 'generic', url: config.sourceUrl, channel: APP_UPDATE_CHANNEL })
      autoUpdater.on('update-downloaded', (event: UpdateDownloadedEvent) => { verifier.recordDownloaded(event.downloadedFile) })
    },
  }
}
