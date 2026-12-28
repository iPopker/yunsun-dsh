/** One installer language as read by installer-locales.mjs; only the fields branding touches are named. */
export interface BrandableInstallerLocale {
  strings: Record<string, string>
  uninstaller: Record<string, string>
}

/** [yunsun] Absolute paths of the branded icon files. */
export interface YunsunPackagingIcons {
  macos: string
  windows: string
  tray: string
}

/** [yunsun] Branded packaging identity; absent for upstream builds. */
export interface YunsunPackaging {
  productName: string
  appId: string
  /** YUNSUN_DESKTOP_VERSION; undefined keeps the upstream build version. */
  version: string | undefined
  artifactPrefix: string
  icons: YunsunPackagingIcons
  installerAssets: string
}

/**
 * Resolve the Yunsun branded packaging settings.
 * @param env - Packaging environment.
 * @returns Branded settings, or undefined when YUNSUN_DESKTOP_PRODUCT_NAME is unset or blank (upstream build).
 */
export function resolveYunsunPackaging(env: NodeJS.ProcessEnv): YunsunPackaging | undefined

/**
 * Product name used for packaged application and executable names.
 * @param env - Packaging environment.
 * @returns The branded product name, or the upstream 'DeepSeek Harness'.
 */
export function desktopProductName(env: NodeJS.ProcessEnv): string

/**
 * Artifact file name stem, matching electron-builder's artifactName before the os, arch and suffix.
 * @param env - Packaging environment.
 * @param buildVersion - Version the upstream build would publish.
 * @returns `yunsun-edu-<version>` for branded builds, otherwise `deepseek-harness-<buildVersion>`.
 */
export function desktopArtifactStem(env: NodeJS.ProcessEnv, buildVersion: string): string

/**
 * [yunsun] P2: whether this packaging run is a Yunsun build, which never carries an update feed or a mandatory-update policy.
 * @param env - Packaging environment.
 * @returns True when update configuration must be neither resolved, validated, nor embedded.
 */
export function yunsunUpdatesDisabledForPackaging(env: NodeJS.ProcessEnv): boolean

/**
 * [yunsun] P2 (ADR 0056): validate `yunsun.json.appUpdate`.
 * @param value - The appUpdate value from yunsun.json.
 * @returns Validated configuration; throws with the field name when invalid.
 */
export function parseYunsunAppUpdate(value: unknown): { feedUrl: string, publicKeys: Record<string, string> }

/**
 * [yunsun] P2 (ADR 0056): the update feed a Windows x64 Yunsun build embeds, read from YUNSUN_RESOURCES_DIR/yunsun.json.
 * @param env - Packaging environment.
 * @param platform - Target platform.
 * @param arch - Target architecture.
 * @returns Feed for electron-builder's generic publisher, or undefined when the build has no appUpdate or targets another platform.
 */
export function yunsunAppUpdateForPackaging(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, arch: string): { channel: 'stable', target: 'win-x64', publicUrl: string } | undefined

/**
 * Replace the upstream product name in installer resources.
 * @param locales - Installer locales; not modified.
 * @param productName - Branded product name.
 * @returns New locale objects with the product name substituted in strings and uninstaller.
 */
export function brandInstallerLocales<T extends BrandableInstallerLocale>(locales: readonly T[], productName: string): T[]
