/** [yunsun] 品牌打包配置：只在设置 YUNSUN_DESKTOP_PRODUCT_NAME 时生效，不设则与上游构建完全一致。 */
import { createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const UPSTREAM_PRODUCT_NAME = 'DeepSeek Harness'
const DEFAULT_APP_ID = 'com.yunsun.edu'
const APP_ID_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u
// 应用版本必须是 semver：electron-builder 和 Electron 的 app.getVersion() 都按 semver 处理。
const VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u

/**
 * Resolve the Yunsun branded packaging settings.
 * YUNSUN_DESKTOP_VERSION overrides the packaged application version (for example 3.0.0) while the
 * bundled runtime keeps verifying against the upstream product version in package.json. It takes
 * precedence over DSH_DESKTOP_BUILD_VERSION, which package-target.ts always sets to the upstream build version.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {{ productName: string, appId: string, version: string | undefined, artifactPrefix: string, icons: { macos: string, windows: string, tray: string }, installerAssets: string } | undefined}
 *   Branded settings, or undefined when YUNSUN_DESKTOP_PRODUCT_NAME is unset or blank (upstream build).
 */
export function resolveYunsunPackaging(env) {
  const productName = env.YUNSUN_DESKTOP_PRODUCT_NAME?.trim()
  if (productName === undefined || productName === '') return undefined
  const appId = env.YUNSUN_DESKTOP_APP_ID?.trim() || DEFAULT_APP_ID
  if (!APP_ID_PATTERN.test(appId)) throw new Error('yunsun packaging: YUNSUN_DESKTOP_APP_ID must be a reverse-DNS identifier')
  const version = env.YUNSUN_DESKTOP_VERSION?.trim() || undefined
  if (version !== undefined && !VERSION_PATTERN.test(version)) {
    throw new Error(`yunsun packaging: YUNSUN_DESKTOP_VERSION must be a semver version such as 3.0.0, got ${JSON.stringify(version)}`)
  }
  return {
    productName,
    appId,
    version,
    artifactPrefix: 'yunsun-edu',
    icons: {
      macos: fileURLToPath(new URL('../resources/yunsun/icon-macos.png', import.meta.url)),
      windows: fileURLToPath(new URL('../resources/yunsun/icon-windows.png', import.meta.url)),
      tray: fileURLToPath(new URL('../resources/yunsun/tray-windows.ico', import.meta.url)),
    },
    installerAssets: fileURLToPath(new URL('../resources/yunsun/installer', import.meta.url)),
  }
}

/**
 * Product name used for packaged application and executable names.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {string} The branded product name, or the upstream 'DeepSeek Harness'.
 */
export function desktopProductName(env) {
  return resolveYunsunPackaging(env)?.productName ?? UPSTREAM_PRODUCT_NAME
}

/**
 * Artifact file name stem, matching electron-builder's artifactName before the os, arch and suffix.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @param {string} buildVersion - Version the upstream build would publish.
 * @returns {string} `yunsun-edu-<version>` for branded builds, otherwise `deepseek-harness-<buildVersion>`.
 */
export function desktopArtifactStem(env, buildVersion) {
  const yunsun = resolveYunsunPackaging(env)
  if (yunsun === undefined) return `deepseek-harness-${buildVersion}`
  return `${yunsun.artifactPrefix}-${yunsun.version ?? buildVersion}`
}

/**
 * [yunsun] P2: whether this packaging run is a Yunsun build, which never carries an update feed or a mandatory-update policy.
 * A build is Yunsun when branded packaging is on or the Yunsun resources directory is bundled (its yunsun.json is the runtime marker).
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {boolean} True when update configuration must be neither resolved, validated, nor embedded.
 */
export function yunsunUpdatesDisabledForPackaging(env) {
  return resolveYunsunPackaging(env) !== undefined || env.YUNSUN_RESOURCES_DIR !== undefined
}

const APP_UPDATE_TARGET = 'win-x64'
const APP_UPDATE_CHANNEL = 'stable'
const APP_UPDATE_KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u
const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/u

/**
 * [yunsun] P2 (ADR 0056): validate `yunsun.json.appUpdate`. Mirrors src/yunsun-app-update-manifest.ts parseAppUpdateConfig;
 * tests/yunsun-app-update.spec.ts runs both against the same cases.
 * @param {unknown} value - The appUpdate value from yunsun.json.
 * @returns {{ feedUrl: string, publicKeys: Record<string, string> }} Validated configuration.
 */
export function parseYunsunAppUpdate(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('yunsun.json: appUpdate 必须是对象')
  const feed = value.feedUrl
  if (typeof feed !== 'string') throw new Error('yunsun.json: appUpdate.feedUrl 必须是字符串')
  let url
  try { url = new URL(feed) } catch { throw new Error('yunsun.json: appUpdate.feedUrl 不是合法 URL') }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || LOOPBACK_IPV4.test(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(`yunsun.json: appUpdate.feedUrl 必须是 https（只有本机回环地址允许 http），收到 ${url.protocol}//${url.hostname}`)
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error('yunsun.json: appUpdate.feedUrl 不能带账号、query 或 hash')
  }
  if (!feed.endsWith('/')) throw new Error('yunsun.json: appUpdate.feedUrl 必须以 / 结尾')
  const keys = value.publicKeys
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys) || Object.keys(keys).length === 0) {
    throw new Error('yunsun.json: appUpdate.publicKeys 至少要有一项')
  }
  const publicKeys = {}
  for (const [keyId, pem] of Object.entries(keys)) {
    if (!APP_UPDATE_KEY_ID.test(keyId)) throw new Error(`yunsun.json: appUpdate.publicKeys 的 keyId ${JSON.stringify(keyId)} 不合法`)
    if (typeof pem !== 'string') throw new Error(`yunsun.json: appUpdate.publicKeys.${keyId} 必须是 PEM 字符串`)
    let type
    try { type = createPublicKey(pem).asymmetricKeyType } catch (error) {
      throw new Error(`yunsun.json: appUpdate.publicKeys.${keyId} 不是可解析的公钥：${error.message}`)
    }
    if (type !== 'ed25519') throw new Error(`yunsun.json: appUpdate.publicKeys.${keyId} 必须是 ed25519 公钥，收到 ${String(type)}`)
    publicKeys[keyId] = pem
  }
  return { feedUrl: feed, publicKeys }
}

/**
 * [yunsun] P2 (ADR 0056): the update feed a Windows x64 Yunsun build embeds, read from the `yunsun.json` under
 * YUNSUN_RESOURCES_DIR (the same file the packaged application reads at runtime).
 * A present but invalid appUpdate fails the build for every target; other targets and builds without appUpdate return undefined.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @param {NodeJS.Platform} platform - Target platform.
 * @param {string} arch - Target architecture.
 * @returns {{ channel: 'stable', target: 'win-x64', publicUrl: string } | undefined} Feed for electron-builder's generic publisher.
 */
export function yunsunAppUpdateForPackaging(env, platform, arch) {
  const dir = env.YUNSUN_RESOURCES_DIR
  if (dir === undefined) return undefined
  const file = join(dir, 'yunsun.json')
  let text
  try { text = readFileSync(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw new Error(`yunsun packaging: cannot read ${file}: ${error.message}`)
  }
  let config
  try { config = JSON.parse(text) } catch (error) { throw new Error(`yunsun packaging: ${file} is not valid JSON: ${error.message}`) }
  if (config.appUpdate === undefined) return undefined
  const appUpdate = parseYunsunAppUpdate(config.appUpdate)
  if (platform !== 'win32' || arch !== 'x64') return undefined
  return { channel: APP_UPDATE_CHANNEL, target: APP_UPDATE_TARGET, publicUrl: `${appUpdate.feedUrl}${APP_UPDATE_TARGET}/` }
}

function escapeRegExp(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function brandRecord(record, productName) {
  const name = escapeRegExp(productName)
  const beforeName = new RegExp(`(\\p{Script=Han}) (?=${name})`, 'gu')
  const afterName = new RegExp(`(${name}) (?=\\p{Script=Han})`, 'gu')
  return Object.fromEntries(Object.entries(record).map(([key, text]) => [key, text
    .replaceAll(UPSTREAM_PRODUCT_NAME, () => productName)
    // 中文产品名和汉字之间不留空格（与 src/yunsun-brand.ts 的 applyYunsunBrand 一致）。
    .replaceAll(beforeName, '$1')
    .replaceAll(afterName, '$1')]))
}

/**
 * Replace the upstream product name in installer resources.
 * @param {ReadonlyArray<{ strings: Record<string, string>, uninstaller: Record<string, string> }>} locales - Installer locales; not modified.
 * @param {string} productName - Branded product name.
 * @returns {Array<object>} New locale objects with the product name substituted in strings and uninstaller.
 */
export function brandInstallerLocales(locales, productName) {
  return locales.map(locale => ({
    ...locale,
    strings: brandRecord(locale.strings, productName),
    uninstaller: brandRecord(locale.uninstaller, productName),
  }))
}
