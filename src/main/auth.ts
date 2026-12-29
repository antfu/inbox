// @env node
import type { AuthStatus, ResolvedLocale } from '../shared/types'
import type { AppDatabase } from './database'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import { delimiter } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { safeStorage } from 'electron'
import { createTranslator } from '../shared/i18n'

const execFileAsync = promisify(execFile)

const MANUAL_TOKEN_KEY = 'manual_github_token'
const GH_CANDIDATE_PATHS = [
  'gh',
  '/opt/homebrew/bin/gh',
  '/usr/local/bin/gh',
  '/usr/bin/gh',
]

export interface ResolvedToken {
  token: string | null
  source: AuthStatus['source']
  ghCliAvailable: boolean
  error?: string
}

export function maskToken(token: string): string {
  if (token.length <= 10)
    return '••••••••'
  return `${token.slice(0, 4)}••••••••${token.slice(-4)}`
}

function validateTokenKind(token: string, locale: ResolvedLocale): string | undefined {
  if (token.startsWith('github_pat_')) {
    const t = createTranslator(locale)
    return t('auth.fineGrainedPatError')
  }
  return undefined
}

function resolveGhBinary(): string | null {
  for (const candidate of GH_CANDIDATE_PATHS) {
    if (candidate === 'gh')
      continue
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    }
    catch {
      // try next path
    }
  }
  return 'gh'
}

async function readGhCliToken(): Promise<{ token: string | null, available: boolean }> {
  const binary = resolveGhBinary() ?? 'gh'
  const extraPaths = process.platform === 'win32'
    ? []
    : ['/opt/homebrew/bin', '/usr/local/bin']
  const pathEntries = [process.env.PATH, ...extraPaths].filter(Boolean)
  try {
    const { stdout } = await execFileAsync(binary, ['auth', 'token'], {
      timeout: 5000,
      env: {
        ...process.env,
        PATH: pathEntries.join(delimiter),
      },
    })
    const trimmed = stdout.trim()
    return { token: trimmed || null, available: true }
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return { token: null, available: code !== 'ENOENT' }
  }
}

export class AuthManager {
  constructor(
    private readonly db: AppDatabase,
    private readonly getLocale: () => ResolvedLocale = () => 'en',
  ) {}

  private readManualToken(): string | null {
    const stored = this.db.getKv(MANUAL_TOKEN_KEY)
    if (!stored)
      return null

    try {
      if (stored.startsWith('enc:') && safeStorage.isEncryptionAvailable()) {
        const buf = Buffer.from(stored.slice(4), 'base64')
        return safeStorage.decryptString(buf)
      }
      if (stored.startsWith('plain:'))
        return stored.slice(6)
      return stored
    }
    catch {
      return null
    }
  }

  saveManualToken(token: string | null): void {
    const trimmed = token?.trim()
    if (!trimmed) {
      this.db.deleteKv(MANUAL_TOKEN_KEY)
      return
    }
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(trimmed).toString('base64')
      this.db.setKv(MANUAL_TOKEN_KEY, `enc:${encrypted}`)
    }
    else {
      this.db.setKv(MANUAL_TOKEN_KEY, `plain:${trimmed}`)
    }
  }

  async resolveToken(): Promise<ResolvedToken> {
    const locale = this.getLocale()
    const t = createTranslator(locale)
    const manual = this.readManualToken()
    const ghProbe = await readGhCliToken()

    if (manual) {
      return {
        token: manual,
        source: 'manual',
        ghCliAvailable: ghProbe.available,
        error: validateTokenKind(manual, locale),
      }
    }

    const envToken = (process.env.FORGES_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '').trim()
    if (envToken) {
      return {
        token: envToken,
        source: 'env',
        ghCliAvailable: ghProbe.available,
        error: validateTokenKind(envToken, locale),
      }
    }

    if (ghProbe.token) {
      return {
        token: ghProbe.token,
        source: 'gh-cli',
        ghCliAvailable: true,
        error: validateTokenKind(ghProbe.token, locale),
      }
    }

    return {
      token: null,
      source: 'none',
      ghCliAvailable: ghProbe.available,
      error: ghProbe.available
        ? t('auth.notSignedInGhError')
        : t('auth.noTokenError'),
    }
  }
}
