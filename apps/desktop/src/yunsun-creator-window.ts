import { randomUUID } from 'node:crypto'
import { BrowserWindow, dialog, session } from 'electron'
import { CREATOR_LEAVE_BUTTONS, creatorRequestUsesAccount, creatorWindowPaths, isYunsunCreatorPath, MARKET_APP_NATIVE_ACTION, marketNativeActionSourceAllowed, parseMarketAppNativeAction, shouldLeaveCreatorPage, type YunsunCreatorRequest } from './yunsun-creator-request.ts'

/** frame.url 在首次导航提交前可能为空或不可解析：解析不出绝对地址时按「不是已提交的创作页」处理。 */
function pageUrlOf(value: string | undefined): URL | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  return new URL(value)
}

/**
 * Open the creator in an isolated, in-memory browser session.
 * @param owner Parent window for placement and native errors.
 * @param request Validated Host message containing the origin, path and account token.
 * @returns When the creator is shown or its load failure has been reported.
 */
export async function openYunsunCreatorWindow(owner: BrowserWindow, request: YunsunCreatorRequest): Promise<void> {
  const { origin, path, token } = request
  const title = path.startsWith('/market-app') && !path.startsWith('/market-app/creator/') ? '教育工具市场' : '创作中心'
  const browserSession = session.fromPartition(`yunsun-creator-${randomUUID()}`, { cache: false })
  const isCreatorPage = (url: URL): boolean => url.origin === origin
    && (url.pathname === '/creator' || isYunsunCreatorPath(url.pathname))

  browserSession.setPermissionCheckHandler(() => false)
  browserSession.setPermissionRequestHandler((_contents, _permission, respond) => { respond(false) })
  browserSession.on('will-download', (event) => { event.preventDefault() })
  browserSession.webRequest.onBeforeRequest((details, respond) => {
    const url = new URL(details.url)
    const allowed = url.origin === origin && !url.username && !url.password
      && (details.resourceType !== 'mainFrame' || isCreatorPage(url))
    respond({ cancel: !allowed })
  })
  // 钩子里抛错会让这次请求永远等不到响应（创作窗口于是白屏卡住），所以这里只做判定、不抛。
  browserSession.webRequest.onBeforeSendHeaders((details, respond) => {
    const requestHeaders = Object.fromEntries(Object.entries(details.requestHeaders)
      .filter(([name]) => name.toLowerCase() !== 'authorization'))
    const url = new URL(details.url)
    const frame = details.frame
    const framePage = pageUrlOf(frame?.url)
    const authenticatedMainFrame = frame?.parent === null && framePage !== undefined
      && isCreatorPage(framePage) && details.initiatorOrigin === origin
    if (authenticatedMainFrame && creatorRequestUsesAccount(url, origin, details.resourceType, details.method)) {
      requestHeaders.Authorization = `Bearer ${token}`
    }
    respond({ requestHeaders })
  })
  browserSession.webRequest.onHeadersReceived((details, respond) => {
    const responseHeaders = Object.fromEntries(Object.entries(details.responseHeaders ?? {})
      .filter(([name]) => name.toLowerCase() !== 'set-auth-token'))
    respond({ responseHeaders })
  })

  const window = new BrowserWindow({
    parent: owner, width: 1080, height: 820, show: false, title,
    webPreferences: {
      session: browserSession, sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true, devTools: false,
    },
  })
  if (process.platform !== 'darwin') window.removeMenu()
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, destination) => {
    if (!destination.startsWith('yunsun-market:')) return
    event.preventDefault()
    const source = new URL(window.webContents.getURL())
    if (!marketNativeActionSourceAllowed(source, origin)) return
    const action = parseMarketAppNativeAction(destination)
    if (action && !owner.isDestroyed()) {
      owner.webContents.send(MARKET_APP_NATIVE_ACTION, action)
      owner.focus()
    }
  })
  // Electron 不会为 beforeunload 弹框，页面有未保存修改时会静默取消关闭/刷新；这里补一个原生确认。
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'question', buttons: [...CREATOR_LEAVE_BUTTONS], defaultId: 1, cancelId: 1, title,
      message: '有未保存的修改，确定离开吗？', detail: '离开后未保存的修改会丢失。',
    })
    if (shouldLeaveCreatorPage(choice)) event.preventDefault()
  })
  window.once('closed', () => {
    browserSession.webRequest.onBeforeRequest(null)
    browserSession.webRequest.onBeforeSendHeaders(null)
    browserSession.webRequest.onHeadersReceived(null)
  })
  // A failed navigation or a backend that has no creator bundle is reported in the client.
  try {
    let documentLoaded = false
    window.webContents.on('did-navigate', (_event, _url, status) => {
      documentLoaded = status === 200
    })
    const paths = creatorWindowPaths(path)
    for (const [index, candidate] of paths.entries()) {
      documentLoaded = false
      const address = new URL(candidate, origin)
      address.searchParams.set('from', 'desktop')
      try {
        await window.loadURL(address.href)
      } catch (error) {
        if (index === paths.length - 1 || window.isDestroyed()) throw error
      }
      if (documentLoaded) break
    }
    if (!documentLoaded) throw new Error('creator document unavailable')
    if (!window.isDestroyed()) window.show()
  } catch {
    if (window.isDestroyed()) return
    window.destroy()
    if (!owner.isDestroyed()) await dialog.showMessageBox(owner, {
      type: 'error', title, message: `无法打开${title}页，请确认创作网页服务已启动后重试。`,
    })
  }
}
