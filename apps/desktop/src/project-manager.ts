/** Desktop profile initialization and native recovery. */

import {
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  closeSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { execFile } from 'node:child_process'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  DESKTOP_HOST_PACKAGE,
  desktopCorePackageOverrides,
  verifyDesktopCorePackageSet,
} from './core-package-set.ts'
import type { DesktopPaths } from './paths.ts'
import type { DesktopRelease } from './release.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import { initProfile, readProfileManifest, writeProfileBundles, removeLinkProjections, sanitizeProfile } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES, type ProfileTemplate } from '@deepseek-ai/dsh-official-bundles'
import { preinstallYunsunBundle, readYunsunPackagedResources, type RunPnpm } from './yunsun-preinstall.ts'

const PROJECT_NAME = '@deepseek-ai/dsh-desktop-runtime'
const DSH_PACKAGE = '@deepseek-ai/dsh'
const CORE_BUILD_PACKAGE = '@deepseek-ai/dsh-subprocess-local'
const WEB_PROFILE = PROFILE_TEMPLATES.web as ProfileTemplate
const DESKTOP_BUNDLES = [...WEB_PROFILE.bundles, DESKTOP_HOST_PACKAGE]
const WORKSPACE_SETTINGS = 'nodeLinker: hoisted\nautoInstallPeers: false\n'
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`, { mode: 0o600 })
}

function workspaceFile(overrides: Readonly<Record<string, string>> = {}): string {
  const entries = Object.entries(overrides).sort(([left], [right]) => left.localeCompare(right))
  const overrideSection = entries.length === 0
    ? ''
    : `overrides:\n${entries.map(([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`).join('\n')}\n`
  if (entries.length === 0) return `packages:\n  - .\n\n${WORKSPACE_SETTINGS}`
  const coreBuildSpec = overrides[CORE_BUILD_PACKAGE]
  const coreBuildKey = coreBuildSpec === undefined
    ? CORE_BUILD_PACKAGE
    : `${CORE_BUILD_PACKAGE}@${coreBuildSpec.replace('file:./', 'file:')}`
  return `packages:\n  - .\n\n${overrideSection}${WORKSPACE_SETTINGS}allowBuilds:\n  node-pty: true\n  koffi: false\n  fs-ext: true\n  ${JSON.stringify(coreBuildKey)}: true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`
}

function migrateProfileSettings(projectDir: string): void {
  const path = join(projectDir, 'pnpm-workspace.yaml')
  if (!existsSync(path)) return
  const legacy = `packages:\n  - .\n\n${WORKSPACE_SETTINGS}strictDepBuilds: true\nallowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  "${CORE_BUILD_PACKAGE}": true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`
  if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') === legacy) {
    writeFileSync(path, workspaceFile())
  }
}

/** Initializes the Desktop profile and disables third-party bundles during recovery. */
export class DesktopProjectManager {
  /**
   * @param paths - Electron-owned package state and reserved desktop profile paths.
   * @param runtime - location of the bundled application runtime.
   */
  constructor(
    readonly paths: DesktopPaths,
    readonly runtime: { readonly dsh: string; readonly node?: string; readonly nodeBin?: string; readonly pnpm?: string },
  ) {}

  /**
   * Back up the profile patch and disable third-party bundles without loading application resources.
   * The caller must stop the Host first.
   * @returns Backup path after the locked profile write, or undefined if the patch was absent.
   */
  async disableAllPlugins(): Promise<string | undefined> {
    return this.withLock(() => sanitizeProfile('dsh', this.paths.profile, DESKTOP_BUNDLES))
  }

  /**
   * Load application metadata and prepare the external plugin profile without installing packages.
   */
  async applyRelease(): Promise<void> {
    await this.withLock(() => {
      // Validation only: an unreadable or mismatched runtime descriptor stops preparation before the Host starts.
      readDesktopRuntime(this.runtime.dsh)
      migrateProfileSettings(this.paths.profile)
      createPluginProfile(this.paths.profile)
      removeLinkProjections(this.paths.profile)
    })
    await this.preinstallYunsun()
  }

  /** [yunsun] P4：云隼智教构建（resources/yunsun 存在）首次启动或升级后，离线预装教育 bundle。 */
  private async preinstallYunsun(): Promise<void> {
    const resources = readYunsunPackagedResources((process as { resourcesPath?: string }).resourcesPath)
    if (resources === undefined) return
    const { node, nodeBin, pnpm } = this.runtime
    if (node === undefined || nodeBin === undefined || pnpm === undefined) {
      throw new Error('yunsun preinstall: 缺少内置 node 或 pnpm 路径')
    }
    const run = promisify(execFile)
    const runPnpm: RunPnpm = async (args, cwd) => {
      const path = [nodeBin, process.env.PATH].filter(Boolean).join(delimiter)
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', PATH: path }
      const formatFailure = (error: unknown): string => {
        const detail = error as { stderr?: string; stdout?: string; message: string }
        return [detail.stderr, detail.stdout].map(part => part?.trim()).filter(Boolean).join('\n') || detail.message
      }
      try {
        await run(node, [pnpm, ...args], { cwd, timeout: 120_000, env })
      } catch (error) {
        const firstOutput = formatFailure(error)
        // Profile 里装过外部第三方插件（如 GitHub 依赖）且离线缓存缺失时，--offline 会整包失败；
        // 回退为 --prefer-offline，保留本地包优先同时允许补拉缺失的第三方依赖。
        if (args.includes('--offline') && firstOutput.includes('ERR_PNPM_NO_OFFLINE_TARBALL')) {
          const fallbackArgs = args.map(arg => arg === '--offline' ? '--prefer-offline' : arg)
          try {
            await run(node, [pnpm, ...fallbackArgs], { cwd, timeout: 120_000, env })
            return
          } catch (fallbackError) {
            throw new Error(`yunsun preinstall: pnpm ${fallbackArgs.join(' ')} 失败：${formatFailure(fallbackError)}`)
          }
        }
        throw new Error(`yunsun preinstall: pnpm ${args.join(' ')} 失败：${firstOutput}`)
      }
    }
    await this.withLock(async () => {
      // [yunsun] P4：dshVersion 用于已装版本的 engines.dsh 判断和 staged 清单校验；dshHome 是 profile 的上两级（paths.ts）。
      const dshVersion = readDesktopRuntime(this.runtime.dsh).release.version
      const result = await preinstallYunsunBundle({
        profileDir: this.paths.profile, resources, runPnpm, dshVersion, dshHome: dirname(dirname(this.paths.profile)),
      })
      console.info('yunsun preinstall:', result, resources.config.bundle.version)
    })
  }

  private async withLock<T>(operation: () => T | Promise<T>): Promise<T> {
    mkdirSync(this.paths.profile, { recursive: true, mode: 0o700 })
    const lockPath = join(realpathSync(this.paths.profile), 'lock')
    let descriptor: number
    try {
      descriptor = openSync(lockPath, 'wx', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const lock = lstatSync(lockPath)
        if (lock.isSymbolicLink() || !lock.isFile()) {
          throw new Error('desktop project: profile lock is not a regular file')
        }
        const owner = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10)
        let active = !Number.isSafeInteger(owner) || owner <= 0
        if (!active) {
          try {
            process.kill(owner, 0)
            active = true
          } catch (signalError) {
            active = (signalError as NodeJS.ErrnoException).code !== 'ESRCH'
          }
        }
        if (active) throw new Error('desktop project: another profile operation is active')
        unlinkSync(lockPath)
        descriptor = openSync(lockPath, 'wx', 0o600)
      } else {
        throw error
      }
    }
    try {
      writeSync(descriptor, `${String(process.pid)}\n`)
      fsyncSync(descriptor)
      return await operation()
    } finally {
      closeSync(descriptor)
      unlinkSync(lockPath)
    }
  }
}

/** Create build-only project metadata for materializing the signed runtime. */
export function createRuntimeProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const packageSet = verifyDesktopCorePackageSet(projectDir, release.version)
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: desktopCorePackageOverrides(packageSet),
    dsh: { profile: { bundles: [...DESKTOP_BUNDLES] } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(
    join(projectDir, 'pnpm-workspace.yaml'),
    workspaceFile(desktopCorePackageOverrides(packageSet)),
    { mode: 0o600 },
  )
}

/**
 * Create metadata for the unpackaged development project that links the current workspace.
 * @param projectDir - Disposable development profile directory.
 * @param release - Release identity shared by the linked CLI package and Electron shell.
 */
export function createDevelopmentProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: {
      [DSH_PACKAGE]: release.version,
      [DESKTOP_HOST_PACKAGE]: release.version,
    },
    dsh: { profile: { bundles: [...DESKTOP_BUNDLES] } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(join(projectDir, 'pnpm-workspace.yaml'), workspaceFile(), { mode: 0o600 })
}

/** Initialize the desktop profile and retain its private bundle in existing compositions. */
export function createPluginProfile(projectDir: string): void {
  initProfile(projectDir, DESKTOP_BUNDLES)
  const manifest = readProfileManifest('dsh', projectDir)
  const bundles = manifest.dsh?.profile?.bundles ?? []
  if (bundles.includes(DESKTOP_HOST_PACKAGE)) return
  const hostIndex = bundles.findLastIndex(name => WEB_PROFILE.bundles.includes(name)) + 1
  writeProfileBundles(projectDir, manifest, [
    ...bundles.slice(0, hostIndex), DESKTOP_HOST_PACKAGE, ...bundles.slice(hostIndex),
  ])
}
