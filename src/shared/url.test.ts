import { describe, expect, it } from 'vitest'
import {
  apiUrlToWebUrl,
  classifyIncomingUrl,
  extractIncomingUrlFromArgv,
  extractWorkflowRunRef,
  isGitHubUrl,
  isHttpUrl,
  resolveNotificationWebUrl,
  resolveSubjectNumber,
  stripNotificationReferrer,
} from './url'

describe('url helpers', () => {
  it('strips notification_referrer_id while preserving other params and hashes', () => {
    expect(
      stripNotificationReferrer('https://github.com/antfu/unocss/issues/1?notification_referrer_id=abc&tab=1#issuecomment-5'),
    ).toBe('https://github.com/antfu/unocss/issues/1?tab=1#issuecomment-5')
  })

  it('converts GitHub API URLs to web URLs', () => {
    expect(apiUrlToWebUrl('https://api.github.com/repos/antfu/unocss/pulls/123'))
      .toBe('https://github.com/antfu/unocss/pull/123')
    expect(apiUrlToWebUrl('https://api.github.com/repos/antfu/unocss/issues/45'))
      .toBe('https://github.com/antfu/unocss/issues/45')
    expect(apiUrlToWebUrl('https://api.github.com/repos/antfu/unocss/commits/deadbeef'))
      .toBe('https://github.com/antfu/unocss/commit/deadbeef')
  })

  it('resolves notification subjects to clean web URLs', () => {
    expect(resolveNotificationWebUrl({
      repoOwner: 'vitejs',
      repoName: 'vite',
      subjectKind: 'pull_request',
      subjectNumber: 99,
    })).toBe('https://github.com/vitejs/vite/pull/99')

    expect(resolveNotificationWebUrl({
      repoOwner: 'vitejs',
      repoName: 'vite',
      subjectKind: 'check_suite',
    })).toBe('https://github.com/vitejs/vite/actions')
  })

  it('identifies GitHub hosts safely', () => {
    expect(isGitHubUrl('https://github.com/antfu/unocss')).toBe(true)
    expect(isGitHubUrl('https://gist.github.com/antfu/123')).toBe(true)
    expect(isGitHubUrl('https://forges.link/')).toBe(false)
    expect(isGitHubUrl('javascript:alert(1)')).toBe(false)
  })

  it('resolves subject numbers from explicit field or GitHub web/API URLs', () => {
    expect(resolveSubjectNumber({
      subjectNumber: 42,
      subjectUrl: 'https://github.com/made-in-common/icones/pull/99',
    })).toBe(42)

    expect(resolveSubjectNumber({
      subjectUrl: 'https://github.com/made-in-common/icones/pull/123/files',
    })).toBe(123)

    expect(resolveSubjectNumber({
      subjectUrl: 'https://github.com/made-in-common/icones/issues/45#issuecomment-1',
    })).toBe(45)

    expect(resolveSubjectNumber({
      subjectUrl: 'https://github.com/made-in-common/icones/discussions/78?tab=1',
    })).toBe(78)

    expect(resolveSubjectNumber({
      subjectUrl: 'https://github.com/made-in-common/icones',
      apiSubjectUrl: 'https://api.github.com/repos/made-in-common/icones/pulls/321',
    })).toBe(321)

    expect(resolveSubjectNumber({
      subjectUrl: 'https://github.com/made-in-common/icones/releases/tag/v1.0.0',
      apiSubjectUrl: 'https://api.github.com/repos/made-in-common/icones/releases/987654',
    })).toBeUndefined()

    expect(resolveSubjectNumber({
      subjectUrl: 'https://github.com/made-in-common/icones/commit/deadbeef',
    })).toBeUndefined()

    expect(resolveSubjectNumber({
      subjectUrl: 'https://github.com/made-in-common/icones/actions',
    })).toBeUndefined()

    expect(resolveSubjectNumber({
      subjectNumber: 0,
      subjectUrl: 'not-a-url',
    })).toBeUndefined()
  })

  it('extracts GitHub Actions workflow run refs from API and web URLs', () => {
    expect(extractWorkflowRunRef({
      apiSubjectUrl: 'https://api.github.com/repos/vite-pwa/astro/actions/runs/987654321',
    })).toEqual({
      owner: 'vite-pwa',
      repo: 'astro',
      runId: '987654321',
    })

    expect(extractWorkflowRunRef({
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/123456/attempts/2?tab=1',
    })).toEqual({
      owner: 'vite-pwa',
      repo: 'astro',
      runId: '123456',
    })

    expect(extractWorkflowRunRef({
      subjectUrl: 'https://github.com/vite-pwa/astro/actions',
      apiSubjectUrl: 'https://api.github.com/repos/vite-pwa/astro/actions/runs/42/pending_deployments',
    })).toEqual({
      owner: 'vite-pwa',
      repo: 'astro',
      runId: '42',
    })

    expect(extractWorkflowRunRef({
      subjectUrl: 'https://github.com/vite-pwa/astro/actions',
      apiSubjectUrl: 'https://api.github.com/notifications/threads/999',
    })).toBeNull()

    expect(extractWorkflowRunRef({
      subjectUrl: 'https://example.com/vite-pwa/astro/actions/runs/123',
      apiSubjectUrl: 'not-a-url',
    })).toBeNull()
  })

  it('validates HTTP(S) URLs strictly', () => {
    expect(isHttpUrl('https://github.com/antfu/inbox')).toBe(true)
    expect(isHttpUrl('http://localhost:3000/callback')).toBe(true)
    expect(isHttpUrl('antfu-inbox://open?url=https://github.com')).toBe(false)
    expect(isHttpUrl('javascript:alert(1)')).toBe(false)
    expect(isHttpUrl('file:///etc/passwd')).toBe(false)
    expect(isHttpUrl('not a url')).toBe(false)
  })

  it('routes GitHub web URLs to Inbox while excluding OAuth, SSO, API, and docs flows', () => {
    expect(classifyIncomingUrl('https://github.com/antfu/inbox/pull/18')).toEqual({
      action: 'open-in-inbox',
      url: 'https://github.com/antfu/inbox/pull/18',
      source: 'web',
    })

    expect(classifyIncomingUrl('https://www.github.com/antfu/inbox/issues/1')).toEqual({
      action: 'open-in-inbox',
      url: 'https://www.github.com/antfu/inbox/issues/1',
      source: 'web',
    })

    expect(classifyIncomingUrl('https://gist.github.com/antfu/abcdef1234')).toEqual({
      action: 'open-in-inbox',
      url: 'https://gist.github.com/antfu/abcdef1234',
      source: 'web',
    })

    const excludedToFallback = [
      'https://github.com/login',
      'https://github.com/login/oauth/authorize?client_id=abc&redirect_uri=http://localhost:3000',
      'https://github.com/login/device',
      'https://github.com/logout',
      'https://github.com/session',
      'https://github.com/sessions/two-factor',
      'https://github.com/signup',
      'https://github.com/password_reset',
      'https://github.com/orgs/vercel/sso?return_to=https://github.com',
      'https://github.com/enterprises/acme/saml/initiate',
      'https://github.com/antfu/inbox?SAMLRequest=xyz',
      'https://github.com/antfu/inbox?client_id=abc&redirect_uri=https://app.example.com/cb',
      'https://api.github.com/repos/antfu/inbox',
      'https://docs.github.com/en/get-started',
      'https://raw.githubusercontent.com/antfu/inbox/main/README.md',
      'https://example.com/hello',
    ]

    for (const url of excludedToFallback) {
      expect(classifyIncomingUrl(url)).toEqual({
        action: 'open-fallback',
        url,
      })
    }
  })

  it('unwraps antfu-inbox:// deep links safely and rejects unsafe schemes', () => {
    expect(
      classifyIncomingUrl('antfu-inbox://open?url=https%3A%2F%2Fgithub.com%2Fantfu%2Finbox%2Fpull%2F5'),
    ).toEqual({
      action: 'open-in-inbox',
      url: 'https://github.com/antfu/inbox/pull/5',
      source: 'deep-link',
    })

    expect(
      classifyIncomingUrl('antfu-inbox:///open?url=https%3A%2F%2Fgithub.com%2Fantfu%2Finbox'),
    ).toEqual({
      action: 'open-in-inbox',
      url: 'https://github.com/antfu/inbox',
      source: 'deep-link',
    })

    expect(
      classifyIncomingUrl('antfu-inbox://github.com/antfu/inbox/issues/12?tab=1#top'),
    ).toEqual({
      action: 'open-in-inbox',
      url: 'https://github.com/antfu/inbox/issues/12?tab=1#top',
      source: 'deep-link',
    })

    expect(
      classifyIncomingUrl('antfu-inbox://open?url=https%3A%2F%2Fexample.com%2Fdocs'),
    ).toEqual({
      action: 'open-fallback',
      url: 'https://example.com/docs',
    })

    expect(
      classifyIncomingUrl('antfu-inbox://open?url=https%3A%2F%2Fgithub.com%2Flogin%2Foauth%2Fauthorize'),
    ).toEqual({
      action: 'open-fallback',
      url: 'https://github.com/login/oauth/authorize',
    })

    expect(classifyIncomingUrl('antfu-inbox://open?url=javascript:alert(1)')).toEqual({ action: 'ignore' })
    expect(classifyIncomingUrl('antfu-inbox://open?url=file:///etc/passwd')).toEqual({ action: 'ignore' })
    expect(classifyIncomingUrl('antfu-inbox://open')).toEqual({ action: 'ignore' })
    expect(classifyIncomingUrl('javascript:alert(1)')).toEqual({ action: 'ignore' })
    expect(classifyIncomingUrl('')).toEqual({ action: 'ignore' })
  })

  it('extracts incoming URLs from argv while skipping executable and CLI flags', () => {
    expect(extractIncomingUrlFromArgv(['/usr/bin/inbox', '--inspect', 'https://github.com/antfu/inbox'])).toBe(
      'https://github.com/antfu/inbox',
    )
    expect(extractIncomingUrlFromArgv([
      'C:\\Inbox\\Inbox.exe',
      'antfu-inbox://open?url=https%3A%2F%2Fgithub.com%2Fantfu%2Finbox',
    ])).toBe('antfu-inbox://open?url=https%3A%2F%2Fgithub.com%2Fantfu%2Finbox')
    expect(extractIncomingUrlFromArgv(['/usr/bin/inbox', '--dev', 'antfu-inbox://open?url=javascript:alert(1)'])).toBeNull()
    expect(extractIncomingUrlFromArgv(['https://github.com/antfu/inbox'])).toBeNull()
  })
})
