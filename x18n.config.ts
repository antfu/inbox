import { defineConfig } from '@x18n/core'

export default defineConfig({
  sourceLocale: 'en',
  presets: [],
  plugins: [
    './.x18n/inbox.x18n-plugin.yml',
  ],
  resources: [
    {
      pattern: 'src/shared/locales/{locale}.json',
    },
  ],
  usage: {
    include: [
      'src/**/*.{ts,vue}',
    ],
    exclude: [
      '**/*.test.ts',
      'src/shared/i18n/**',
      'src/main/userscript/**',
    ],
  },
  history: false,
  checks: {
    'x18n:required-locales': [
      'error',
      {
        locales: ['en', 'zh-CN', 'zh-TW'],
      },
    ],
    'missing-key': 'error',
    'missing-translation': 'error',
    'empty-translation': 'error',
    'unused-key': 'error',
    'placeholder-mismatch': 'error',
    'param-mismatch': 'error',
    'stale-translation': 'off',
  },
})
