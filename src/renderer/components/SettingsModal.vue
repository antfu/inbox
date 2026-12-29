<script setup lang="ts">
import type {
  AppLanguage,
  AppSettings,
  AuthStatus,
  CustomRule,
  DefaultAppState,
  EnrichedState,
  NotificationReason,
  OpenNotificationsIn,
  RefinedGitHubExtensionState,
  RefinedGitHubUserscriptSettings,
  RuleAction,
  ThemeMode,
  UpdateState,
} from '../../shared/types'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { getReasonLabel, REFINED_GITHUB_EXTENSION_REPO_URL } from '../../shared/constants'
import { APP_LANGUAGE_OPTIONS } from '../../shared/i18n'
import {
  areAllUserscriptFeaturesEnabled,
  isAnyUserscriptFeatureEnabled,
  REFINED_GITHUB_USERSCRIPT_FEATURES,
  REFINED_GITHUB_USERSCRIPT_REPO_URL,
  setAllUserscriptFeatures,
} from '../../shared/refined-github-userscript'
import { formatRuleActionLabel } from '../../shared/rules'
import { useI18n } from '../composables/useI18n'
import ToggleSwitch from './ToggleSwitch.vue'

export type SettingsSection = 'general' | 'userscript' | 'presets' | 'custom'

interface Props {
  settings: AppSettings
  customRules: CustomRule[]
  authStatus: AuthStatus
  updateState: UpdateState
  refinedGithubExtensionState: RefinedGitHubExtensionState
  initialSection?: SettingsSection
  defaultAppState: DefaultAppState | null
  defaultAppBusy: boolean
}

interface Emits {
  (e: 'close'): void
  (e: 'updateSettings', partial: Partial<AppSettings>): void
  (e: 'saveCustomRules', rules: CustomRule[]): void
  (e: 'setManualToken', token: string | null): void
  (e: 'refreshAuth'): void
  (e: 'openExternal', url: string): void
  (e: 'checkForUpdates'): void
  (e: 'downloadUpdate'): void
  (e: 'installUpdate'): void
  (e: 'reinstallRefinedGithubExtension'): void
  (e: 'openRefinedGithubOptions'): void
  (e: 'registerDefaultGithubApp'): void
  (e: 'restoreFallbackBrowser'): void
  (e: 'refreshDefaultApp'): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { locale, t } = useI18n()

const activeSection = shallowRef<SettingsSection>(props.initialSection ?? 'general')
const tokenInput = shallowRef('')
const botLoginsDraft = shallowRef(props.settings.presets.dependencyBotLogins.join(', '))
const botLoginsSaved = shallowRef(false)
let botLoginsSavedTimer: ReturnType<typeof setTimeout> | null = null

function parseBotLogins(raw: string): string[] {
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

const botLoginsDirty = computed(() => {
  const draft = parseBotLogins(botLoginsDraft.value)
  const saved = props.settings.presets.dependencyBotLogins
  return draft.length !== saved.length || draft.some((login, index) => login !== saved[index])
})

watch(
  () => props.settings.presets.dependencyBotLogins,
  (logins) => {
    botLoginsDraft.value = logins.join(', ')
  },
)

onBeforeUnmount(() => {
  if (botLoginsSavedTimer)
    clearTimeout(botLoginsSavedTimer)
})

const allUserscriptFeaturesEnabled = computed(() => {
  return areAllUserscriptFeaturesEnabled(props.settings.refinedGitHubUserscript)
})

const anyUserscriptFeatureEnabled = computed(() => {
  return isAnyUserscriptFeatureEnabled(props.settings.refinedGitHubUserscript)
})

const extensionBadge = computed<{ label: string, className: string }>(() => {
  const state = props.refinedGithubExtensionState
  switch (state.status) {
    case 'installed':
      return {
        label: state.version
          ? t('settings.extensions.installedVersion', { version: state.version })
          : t('settings.extensions.installed'),
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      }
    case 'installing':
      return {
        label: t('settings.extensions.installing'),
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      }
    case 'error':
      return {
        label: t('settings.extensions.installFailed'),
        className: 'bg-red-500/15 text-red-700 dark:text-red-300',
      }
    default:
      return {
        label: t('settings.extensions.disabled'),
        className: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
      }
  }
})

const updateBadge = computed<{ label: string, className: string } | null>(() => {
  switch (props.updateState.status) {
    case 'checking':
      return {
        label: t('settings.updates.checking'),
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      }
    case 'available':
      return {
        label: props.updateState.latestVersion
          ? t('settings.updates.versionAvailable', { version: props.updateState.latestVersion })
          : t('settings.updates.updateAvailable'),
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      }
    case 'downloading':
      return {
        label: t('settings.updates.downloading', { percent: props.updateState.progress?.percent ?? 0 }),
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 tabular-nums',
      }
    case 'downloaded':
      return {
        label: t('settings.updates.readyToInstall'),
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      }
    case 'up-to-date':
      return {
        label: t('settings.updates.upToDate'),
        className: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
      }
    case 'error':
      return {
        label: t('settings.updates.checkFailed'),
        className: 'bg-red-500/15 text-red-700 dark:text-red-300',
      }
    default:
      return null
  }
})

const downloadProgressLabel = computed(() => {
  const progress = props.updateState.progress
  if (!progress || progress.total <= 0)
    return ''
  const toMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${toMb(progress.transferred)} / ${toMb(progress.total)}`
})

const defaultAppBadge = computed<{ label: string, className: string }>(() => {
  const state = props.defaultAppState
  if (!state) {
    return {
      label: t('settings.defaultApp.checking'),
      className: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
    }
  }
  if (state.isDefaultForHttp) {
    return {
      label: t('settings.defaultApp.registered'),
      className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    }
  }
  if (!state.isPackaged && state.platform !== 'win32') {
    return {
      label: t('settings.defaultApp.packagedOnly'),
      className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    }
  }
  return {
    label: t('settings.defaultApp.notRegistered'),
    className: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
  }
})

const selectedFallbackBrowser = computed(() => {
  return props.settings.fallbackBrowser ?? props.defaultAppState?.fallbackBrowser ?? ''
})

const fallbackBrowserOptions = computed(() => {
  const installed = props.defaultAppState?.installedBrowsers ?? []
  const selected = selectedFallbackBrowser.value
  if (selected && !installed.some(browser => browser.id === selected)) {
    return [
      ...installed,
      { id: selected, name: selected },
    ]
  }
  return installed
})

const fallbackBrowserLabel = computed(() => {
  const selected = selectedFallbackBrowser.value
  if (!selected)
    return t('settings.defaultApp.defaultBrowserFallback')
  const match = fallbackBrowserOptions.value.find(browser => browser.id === selected)
  return match?.name ?? selected
})

const authSourceLabel = computed(() => {
  switch (props.authStatus.source) {
    case 'manual':
      return t('settings.auth.sourceManual')
    case 'env':
      return t('settings.auth.sourceEnv')
    case 'gh-cli':
      return t('settings.auth.sourceGhCli')
    default:
      return t('settings.auth.sourceNone')
  }
})

const sectionTabs = computed<ReadonlyArray<{ id: SettingsSection, label: string }>>(() => [
  {
    id: 'general',
    label: t('settings.tabs.general'),
  },
  {
    id: 'userscript',
    label: t('settings.tabs.userscript'),
  },
  {
    id: 'presets',
    label: t('settings.tabs.presets'),
  },
  {
    id: 'custom',
    label: t('settings.tabs.custom', { count: props.customRules.length }),
  },
])

const canClickRegisterDefaultApp = computed(() => {
  const state = props.defaultAppState
  if (!state || props.defaultAppBusy)
    return false
  return state.isPackaged || state.platform === 'win32'
})

const newRule = ref<{
  name: string
  repoPattern: string
  reason: NotificationReason | ''
  authorPattern: string
  botOnly: boolean
  titleRegex: string
  state: EnrichedState | ''
  olderThanDays: string
  readState: 'any' | 'unread' | 'read'
  action: RuleAction
}>({
  name: '',
  repoPattern: '',
  reason: '',
  authorPattern: '',
  botOnly: false,
  titleRegex: '',
  state: '',
  olderThanDays: '',
  readState: 'any',
  action: 'markDone',
})

const reasonOptions: NotificationReason[] = [
  'subscribed',
  'ci_activity',
  'review_requested',
  'approval_requested',
  'state_change',
  'comment',
  'mention',
  'author',
  'assigned',
  'team_mention',
  'security_alert',
]

const stateOptions: Array<Exclude<EnrichedState, 'unknown'>> = ['open', 'closed', 'merged', 'draft']

function saveToken(): void {
  const trimmed = tokenInput.value.trim()
  if (!trimmed)
    return
  emit('setManualToken', trimmed)
  tokenInput.value = ''
}

function clearManualToken(): void {
  emit('setManualToken', null)
}

function updatePreset<K extends keyof AppSettings['presets']>(key: K, value: AppSettings['presets'][K]): void {
  emit('updateSettings', {
    presets: {
      ...props.settings.presets,
      [key]: value,
    },
  })
}

function updateUserscriptSetting<K extends keyof RefinedGitHubUserscriptSettings>(
  key: K,
  value: RefinedGitHubUserscriptSettings[K],
): void {
  emit('updateSettings', {
    refinedGitHubUserscript: {
      ...props.settings.refinedGitHubUserscript,
      [key]: value,
    },
  })
}

function toggleAllUserscriptFeatures(enabled: boolean): void {
  emit('updateSettings', {
    refinedGitHubUserscript: setAllUserscriptFeatures(props.settings.refinedGitHubUserscript, enabled),
  })
}

function saveBotLogins(): void {
  if (!botLoginsDirty.value)
    return
  const parsed = parseBotLogins(botLoginsDraft.value)
  botLoginsDraft.value = parsed.join(', ')
  updatePreset('dependencyBotLogins', parsed)
  botLoginsSaved.value = true
  if (botLoginsSavedTimer)
    clearTimeout(botLoginsSavedTimer)
  botLoginsSavedTimer = setTimeout(() => {
    botLoginsSaved.value = false
    botLoginsSavedTimer = null
  }, 1600)
}

function addCustomRule(): void {
  const name = newRule.value.name.trim()
  if (!name)
    return

  const olderNum = Number.parseInt(newRule.value.olderThanDays, 10)
  const rule: CustomRule = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    enabled: true,
    repoPattern: newRule.value.repoPattern.trim() || undefined,
    reasons: newRule.value.reason
      ? [newRule.value.reason]
      : undefined,
    authorPattern: newRule.value.authorPattern.trim() || undefined,
    isBotAuthor: newRule.value.botOnly ? true : undefined,
    titleRegex: newRule.value.titleRegex.trim() || undefined,
    states: newRule.value.state
      ? [newRule.value.state]
      : undefined,
    olderThanDays: !Number.isNaN(olderNum) && olderNum > 0
      ? olderNum
      : undefined,
    readState: newRule.value.readState,
    action: newRule.value.action,
  }

  emit('saveCustomRules', [...props.customRules, rule])
  newRule.value = {
    name: '',
    repoPattern: '',
    reason: '',
    authorPattern: '',
    botOnly: false,
    titleRegex: '',
    state: '',
    olderThanDays: '',
    readState: 'any',
    action: 'markDone',
  }
}

function toggleCustomRule(id: string): void {
  emit('saveCustomRules', props.customRules.map(r => (r.id === id
    ? { ...r, enabled: !r.enabled }
    : r)))
}

function deleteCustomRule(id: string): void {
  emit('saveCustomRules', props.customRules.filter(r => r.id !== id))
}

function getStateOptionLabel(state: Exclude<EnrichedState, 'unknown'>): string {
  return t(`state.${state}`)
}

function formatRuleSummary(rule: CustomRule): string {
  const parts: string[] = []
  if (rule.repoPattern)
    parts.push(t('settings.custom.summaryRepo', { pattern: rule.repoPattern }))
  if (rule.reasons?.length) {
    parts.push(t('settings.custom.summaryReason', {
      reasons: rule.reasons.map(reason => getReasonLabel(reason, locale.value)).join('|'),
    }))
  }
  if (rule.states?.length) {
    const stateLabels = rule.states.map(state => (state === 'unknown'
      ? state
      : getStateOptionLabel(state)))
    parts.push(t('settings.custom.summaryState', {
      states: stateLabels.join('|'),
    }))
  }
  if (rule.isBotAuthor)
    parts.push(t('settings.custom.summaryBot'))
  if (rule.authorPattern)
    parts.push(t('settings.custom.summaryAuthor', { pattern: rule.authorPattern }))
  if (rule.titleRegex)
    parts.push(`/${rule.titleRegex}/`)
  if (rule.olderThanDays)
    parts.push(t('settings.custom.summaryOlderThan', { days: rule.olderThanDays }))
  if (rule.readState === 'unread')
    parts.push(t('settings.custom.summaryUnread'))
  else if (rule.readState === 'read')
    parts.push(t('settings.custom.summaryRead'))
  return parts.join(' · ') || t('settings.custom.summaryNoConditions')
}
</script>

<template>
  <div
    role="dialog"
    aria-modal="true"
    aria-labelledby="settings-modal-title"
    class="p-6 bg-black/45 flex items-center inset-0 justify-center fixed z-50 backdrop-blur-xs"
    @click.self="emit('close')"
  >
    <div class="border panel-border rounded-xl bg-white flex flex-col h-[min(640px,85vh)] max-h-full max-w-2xl w-full shadow-2xl overflow-hidden dark:bg-neutral-900">
      <div class="px-5 py-3.5 border-b panel-border flex shrink-0 items-center justify-between">
        <div class="flex gap-2 items-center">
          <span class="i-lucide-sliders-horizontal text-sm text-neutral-600 dark:text-neutral-400" aria-hidden="true" />
          <h2 id="settings-modal-title" class="text-sm font-semibold m-0">
            {{ t('settings.title') }}
          </h2>
        </div>
        <button
          type="button"
          class="icon-btn"
          :title="t('settings.closeTooltip')"
          :aria-label="t('settings.closeAria')"
          @click="emit('close')"
        >
          <span class="i-lucide-x text-sm" aria-hidden="true" />
        </button>
      </div>

      <div
        role="tablist"
        :aria-label="t('settings.sectionsAria')"
        class="px-5 py-2 border-b panel-border bg-neutral-50/70 flex shrink-0 gap-1 dark:bg-neutral-950"
      >
        <button
          v-for="tab in sectionTabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeSection === tab.id"
          class="text-xs font-medium px-3 py-1.25 border-0 rounded-md cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
          :class="activeSection === tab.id
            ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
            : 'bg-transparent text-neutral-600 hover:bg-neutral-200/70 dark:text-neutral-400 dark:hover:bg-neutral-800'"
          @click="activeSection = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>

      <div class="p-5 flex-1 min-h-0 [scrollbar-gutter:stable] overflow-y-auto">
        <div v-if="activeSection === 'general'" class="space-y-5">
          <section class="p-4 border panel-border rounded-lg">
            <div class="flex items-center justify-between">
              <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                {{ t('settings.auth.title') }}
              </h3>
              <span
                class="text-[11px] font-medium px-2 py-0.5 rounded-full"
                :class="authStatus.configured
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'"
              >
                {{ authStatus.configured ? t('settings.auth.connected', { source: authSourceLabel }) : t('settings.auth.notConnected') }}
              </span>
            </div>

            <p class="text-xs text-neutral-600 mt-2 dark:text-neutral-400">
              {{ t('settings.auth.description') }}
            </p>

            <div
              v-if="authStatus.configured"
              class="text-xs mt-2.5 px-3 py-2 rounded-md bg-neutral-100 flex items-center justify-between dark:bg-neutral-950"
            >
              <div class="flex gap-2 items-center">
                <img
                  v-if="authStatus.avatarUrl"
                  :src="authStatus.avatarUrl"
                  alt=""
                  aria-hidden="true"
                  class="rounded-full h-5 w-5"
                >
                <span class="font-medium">@{{ authStatus.login }}</span>
                <span class="text-[11px] text-neutral-600 font-mono dark:text-neutral-400">{{ authStatus.maskedToken }}</span>
              </div>
              <div class="flex gap-2 items-center">
                <button
                  v-if="authStatus.source === 'manual'"
                  type="button"
                  class="text-xs text-red-600 border-0 rounded bg-transparent cursor-pointer dark:text-red-400 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
                  @click="clearManualToken"
                >
                  {{ t('settings.auth.removeManualToken') }}
                </button>
                <button
                  type="button"
                  class="text-[11px] text-neutral-700 px-2 py-0.75 border panel-border rounded bg-white cursor-pointer dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                  @click="emit('refreshAuth')"
                >
                  {{ t('settings.auth.recheck') }}
                </button>
              </div>
            </div>

            <div class="mt-3 flex gap-2">
              <input
                v-model="tokenInput"
                type="password"
                :aria-label="t('settings.auth.tokenAria')"
                :placeholder="t('settings.auth.tokenPlaceholder')"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded-md bg-white flex-1 dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
                @keydown.enter="saveToken"
              >
              <button
                type="button"
                class="text-xs text-white font-medium px-3 py-1.5 border-0 rounded-md bg-neutral-900 cursor-pointer dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 disabled:opacity-40 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                :disabled="!tokenInput.trim()"
                @click="saveToken"
              >
                {{ t('settings.auth.saveToken') }}
              </button>
            </div>
          </section>

          <section class="p-4 border panel-border rounded-lg space-y-3">
            <div class="flex gap-2 items-center justify-between">
              <div class="flex gap-2 items-center">
                <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                  {{ t('settings.updates.title') }}
                </h3>
                <span
                  v-if="updateState.currentVersion"
                  class="text-[11px] text-neutral-600 font-mono px-1.5 py-0.25 rounded bg-neutral-100 dark:text-neutral-300 dark:bg-neutral-800"
                >
                  v{{ updateState.currentVersion }}
                </span>
              </div>
              <span
                v-if="updateBadge"
                role="status"
                aria-live="polite"
                class="text-[11px] font-medium px-2 py-0.5 rounded-full"
                :class="updateBadge.className"
              >
                {{ updateBadge.label }}
              </span>
            </div>

            <div v-if="updateState.status === 'downloading'" class="space-y-1.5">
              <div class="rounded-full bg-neutral-200 h-1.5 w-full overflow-hidden dark:bg-neutral-800">
                <div
                  class="rounded-full bg-sky-600 h-full transition-all duration-150 dark:bg-sky-500"
                  :style="{ width: `${updateState.progress?.percent ?? 0}%` }"
                />
              </div>
              <div class="text-[11px] text-neutral-600 flex items-center justify-between tabular-nums dark:text-neutral-400">
                <span>{{ t('settings.updates.downloadingVersion', { version: updateState.latestVersion ?? '' }) }}</span>
                <span>{{ downloadProgressLabel || `${updateState.progress?.percent ?? 0}%` }}</span>
              </div>
            </div>

            <p v-else-if="updateState.status === 'downloaded'" class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              {{ t('settings.updates.downloadedPrefix') }}<strong class="font-mono">v{{ updateState.latestVersion }}</strong>{{ t('settings.updates.downloadedSuffix') }}
            </p>

            <div v-else-if="updateState.status === 'available'" class="space-y-1">
              <p class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
                {{ t('settings.updates.versionAvailablePrefix') }}<strong class="font-mono">v{{ updateState.latestVersion }}</strong>{{ t('settings.updates.versionAvailableSuffix') }}
              </p>
              <p v-if="updateState.error" class="text-[11px] text-amber-700 m-0 dark:text-amber-300">
                {{ updateState.error }}
              </p>
            </div>

            <p v-else-if="updateState.status === 'up-to-date'" class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              {{ t('settings.updates.runningLatest') }}
            </p>

            <p v-else-if="updateState.status === 'checking'" class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              {{ t('settings.updates.checkingReleases') }}
            </p>

            <p v-else-if="updateState.status === 'error'" role="alert" class="text-xs text-red-600 m-0 dark:text-red-400">
              {{ updateState.error || t('settings.updates.checkErrorFallback') }}
            </p>

            <p v-else class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              {{ t('settings.updates.autoCheckDesc') }}
            </p>

            <div class="flex flex-wrap gap-2 items-center">
              <button
                type="button"
                class="text-xs text-neutral-700 font-medium px-2.5 py-1.25 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
                :disabled="updateState.status === 'checking' || updateState.status === 'downloading'"
                @click="emit('checkForUpdates')"
              >
                <span
                  class="i-lucide-refresh-cw text-xs"
                  :class="updateState.status === 'checking' ? 'animate-spin' : ''"
                  aria-hidden="true"
                />
                <span>{{ t('settings.updates.checkForUpdates') }}</span>
              </button>

              <button
                v-if="updateState.status === 'downloaded'"
                type="button"
                class="text-xs text-white font-medium px-3 py-1.25 border-0 rounded-md bg-emerald-700 inline-flex gap-1.5 cursor-pointer items-center focus-visible:outline-none dark:bg-emerald-600 hover:bg-emerald-600 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:hover:bg-emerald-500 dark:focus-visible:ring-offset-neutral-900"
                @click="emit('installUpdate')"
              >
                <span class="i-lucide-rotate-ccw text-xs" aria-hidden="true" />
                <span>{{ t('settings.updates.restartToUpdate') }}</span>
              </button>

              <template v-else-if="updateState.status === 'available'">
                <button
                  v-if="updateState.canAutoInstall"
                  type="button"
                  class="text-xs text-white font-medium px-3 py-1.25 border-0 rounded-md bg-neutral-900 inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                  @click="emit('downloadUpdate')"
                >
                  <span class="i-lucide-download text-xs" aria-hidden="true" />
                  <span>{{ t('settings.updates.downloadAndInstall') }}</span>
                </button>

                <button
                  v-else-if="updateState.downloadUrl"
                  type="button"
                  class="text-xs text-white font-medium px-3 py-1.25 border-0 rounded-md bg-neutral-900 inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                  @click="emit('openExternal', updateState.downloadUrl)"
                >
                  <span class="i-lucide-download text-xs" aria-hidden="true" />
                  <span>{{ t('settings.updates.downloadInstaller') }}</span>
                </button>

                <button
                  v-if="updateState.releaseUrl"
                  type="button"
                  class="text-xs text-sky-700 font-medium px-2 py-1.25 border-0 rounded bg-transparent inline-flex gap-1 cursor-pointer items-center dark:text-sky-400 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
                  @click="emit('openExternal', updateState.releaseUrl)"
                >
                  <span>{{ t('settings.updates.viewRelease') }}</span>
                  <span class="i-lucide-external-link text-[11px]" aria-hidden="true" />
                </button>
              </template>
            </div>
          </section>

          <section class="p-4 border panel-border rounded-lg space-y-3">
            <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
              {{ t('settings.behavior.title') }}
            </h3>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">{{ t('settings.behavior.autoDismissTitle') }}</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">{{ t('settings.behavior.autoDismissDesc') }}</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.autoDismissEnabled"
                @change="emit('updateSettings', { autoDismissEnabled: ($event.target as HTMLInputElement).checked })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">{{ t('settings.behavior.dryRunTitle') }}</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">{{ t('settings.behavior.dryRunDesc') }}</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.dryRun"
                @change="emit('updateSettings', { dryRun: ($event.target as HTMLInputElement).checked })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">{{ t('settings.behavior.hideIssueNumberTitle') }}</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">{{ t('settings.behavior.hideIssueNumberDesc') }}</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.hideIssueNumber"
                @change="emit('updateSettings', { hideIssueNumber: ($event.target as HTMLInputElement).checked })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">{{ t('settings.behavior.showReactionsTitle') }}</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">{{ t('settings.behavior.showReactionsDesc') }}</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.rowDisplay.reactions"
                @change="emit('updateSettings', { rowDisplay: { ...settings.rowDisplay, reactions: ($event.target as HTMLInputElement).checked } })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">{{ t('settings.behavior.injectMinimalCssTitle') }}</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">{{ t('settings.behavior.injectMinimalCssDesc') }}</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.injectMinimalCss"
                @change="emit('updateSettings', { injectMinimalCss: ($event.target as HTMLInputElement).checked })"
              >
            </label>

            <div class="pt-1 flex gap-4 items-center justify-between">
              <div>
                <div class="text-xs font-medium">
                  {{ t('settings.behavior.openInTitle') }}
                </div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">
                  {{ t('settings.behavior.openInDesc') }}
                </div>
              </div>
              <select
                :aria-label="t('settings.behavior.openInTitle')"
                :value="settings.openNotificationsIn"
                class="text-xs text-neutral-800 px-2.5 py-1 outline-none border panel-border rounded-md bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @change="emit('updateSettings', { openNotificationsIn: ($event.target as HTMLSelectElement).value as OpenNotificationsIn })"
              >
                <option value="built-in">
                  {{ t('settings.behavior.openInBuiltIn') }}
                </option>
                <option value="system">
                  {{ t('settings.behavior.openInSystem') }}
                </option>
              </select>
            </div>

            <div class="pt-1 flex gap-4 items-center justify-between">
              <div>
                <div class="text-xs font-medium">
                  {{ t('language.label') }}
                </div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">
                  {{ t('language.description') }}
                </div>
              </div>
              <select
                :aria-label="t('language.label')"
                :value="settings.language"
                class="text-xs text-neutral-800 px-2.5 py-1 outline-none border panel-border rounded-md bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @change="emit('updateSettings', { language: ($event.target as HTMLSelectElement).value as AppLanguage })"
              >
                <option
                  v-for="lang in APP_LANGUAGE_OPTIONS"
                  :key="lang"
                  :value="lang"
                >
                  {{ t(`language.${lang}`) }}
                </option>
              </select>
            </div>

            <div class="pt-1 flex gap-4 items-center justify-between">
              <div class="text-xs font-medium">
                {{ t('settings.behavior.themeTitle') }}
              </div>
              <select
                :aria-label="t('settings.behavior.themeAria')"
                :value="settings.theme"
                class="text-xs text-neutral-800 px-2.5 py-1 outline-none border panel-border rounded-md bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @change="emit('updateSettings', { theme: ($event.target as HTMLSelectElement).value as ThemeMode })"
              >
                <option value="system">
                  {{ t('settings.behavior.themeSystem') }}
                </option>
                <option value="light">
                  {{ t('settings.behavior.themeLight') }}
                </option>
                <option value="dark">
                  {{ t('settings.behavior.themeDark') }}
                </option>
              </select>
            </div>
          </section>

          <section class="p-4 border panel-border rounded-lg space-y-3">
            <div class="flex gap-2 items-center justify-between">
              <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                {{ t('settings.defaultApp.title') }}
              </h3>
              <span
                role="status"
                aria-live="polite"
                class="text-[11px] font-medium px-2 py-0.5 rounded-full"
                :class="defaultAppBadge.className"
              >
                {{ defaultAppBadge.label }}
              </span>
            </div>

            <p class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              {{ t('settings.defaultApp.description') }}
            </p>

            <div class="pt-1 flex gap-4 items-center justify-between">
              <div>
                <div class="text-xs font-medium">
                  {{ t('settings.defaultApp.fallbackBrowserTitle') }}
                </div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">
                  {{ t('settings.defaultApp.fallbackBrowserDesc') }}
                </div>
              </div>
              <select
                :aria-label="t('settings.defaultApp.fallbackBrowserTitle')"
                :value="selectedFallbackBrowser"
                :disabled="fallbackBrowserOptions.length === 0"
                class="text-xs text-neutral-800 px-2.5 py-1 outline-none border panel-border rounded-md bg-white max-w-52 dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @change="emit('updateSettings', { fallbackBrowser: ($event.target as HTMLSelectElement).value || null })"
              >
                <option v-if="fallbackBrowserOptions.length === 0" value="">
                  {{ t('settings.defaultApp.noBrowsersDetected') }}
                </option>
                <option
                  v-for="browser in fallbackBrowserOptions"
                  :key="browser.id"
                  :value="browser.id"
                >
                  {{ browser.name }}
                </option>
              </select>
            </div>

            <p
              v-if="defaultAppState?.error"
              role="alert"
              class="text-[11px] text-red-600 m-0 dark:text-red-400"
            >
              {{ defaultAppState.error }}
            </p>
            <p
              v-else-if="defaultAppState?.message"
              role="status"
              aria-live="polite"
              class="text-[11px] text-sky-700 m-0 dark:text-sky-400"
            >
              {{ defaultAppState.message }}
            </p>

            <div class="flex flex-wrap gap-2 items-center">
              <button
                type="button"
                class="text-xs text-white font-medium px-3 py-1.25 border-0 rounded-md bg-neutral-900 inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 disabled:opacity-40 hover:opacity-90 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                :disabled="!canClickRegisterDefaultApp"
                @click="emit('registerDefaultGithubApp')"
              >
                <span class="i-lucide-globe text-xs" aria-hidden="true" />
                <span>{{ t('settings.defaultApp.registerButton') }}</span>
              </button>

              <button
                v-if="defaultAppState?.isDefaultForHttp"
                type="button"
                class="text-xs text-neutral-700 font-medium px-2.5 py-1.25 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
                :disabled="defaultAppBusy"
                @click="emit('restoreFallbackBrowser')"
              >
                <span class="i-lucide-rotate-ccw text-xs" aria-hidden="true" />
                <span>{{ t('settings.defaultApp.restoreButton', { browser: fallbackBrowserLabel }) }}</span>
              </button>

              <button
                type="button"
                class="text-xs text-neutral-700 font-medium px-2.5 py-1.25 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
                :disabled="defaultAppBusy"
                @click="emit('refreshDefaultApp')"
              >
                <span class="i-lucide-refresh-cw text-xs" aria-hidden="true" />
                <span>{{ t('settings.defaultApp.recheck') }}</span>
              </button>
            </div>

            <p class="text-[11px] text-neutral-600 m-0 dark:text-neutral-400">
              {{ t('settings.defaultApp.deepLinkPrefix') }}<code>antfu-inbox://open?url=…</code>{{ t('settings.defaultApp.deepLinkSuffix') }}
            </p>
          </section>
        </div>

        <div v-else-if="activeSection === 'userscript'" class="space-y-3">
          <section class="p-4 border panel-border rounded-lg space-y-3">
            <div class="flex gap-3 items-start justify-between">
              <div class="min-w-0">
                <div class="flex flex-wrap gap-2 items-center">
                  <h3 class="text-xs font-semibold m-0">
                    {{ t('settings.extensions.title') }}
                  </h3>
                  <span
                    class="text-[11px] font-medium px-2 py-0.5 rounded-full"
                    :class="extensionBadge.className"
                  >
                    {{ extensionBadge.label }}
                  </span>
                </div>
                <p class="text-[11px] text-neutral-600 mb-0 mt-1 dark:text-neutral-400">
                  {{ t('settings.extensions.descriptionPrefix') }}
                  <button
                    type="button"
                    class="text-[11px] text-sky-700 font-medium p-0 border-0 rounded bg-transparent inline-flex gap-0.5 cursor-pointer items-center dark:text-sky-400 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
                    @click="emit('openExternal', REFINED_GITHUB_EXTENSION_REPO_URL)"
                  >
                    <span>refined-github/refined-github</span>
                    <span class="i-lucide-external-link text-[10px]" aria-hidden="true" />
                  </button>
                  {{ t('settings.extensions.descriptionSuffix') }}
                </p>
              </div>
              <input
                type="checkbox"
                :aria-label="t('settings.extensions.enableAria')"
                class="mt-0.5 shrink-0"
                :checked="settings.refinedGitHubExtension"
                @change="emit('updateSettings', { refinedGitHubExtension: ($event.target as HTMLInputElement).checked })"
              >
            </div>

            <p
              v-if="refinedGithubExtensionState.status === 'error' && refinedGithubExtensionState.error"
              role="alert"
              class="text-[11px] text-red-600 m-0 dark:text-red-400"
            >
              {{ refinedGithubExtensionState.error }}
            </p>

            <div v-if="settings.refinedGitHubExtension" class="flex flex-wrap gap-2 items-center">
              <button
                v-if="refinedGithubExtensionState.status === 'installed' && refinedGithubExtensionState.hasOptionsPage !== false"
                type="button"
                class="text-xs text-neutral-700 font-medium px-2.5 py-1.25 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
                @click="emit('openRefinedGithubOptions')"
              >
                <span class="i-lucide-sliders-horizontal text-xs" aria-hidden="true" />
                <span>{{ t('settings.extensions.options') }}</span>
              </button>
              <button
                type="button"
                class="text-xs text-neutral-700 font-medium px-2.5 py-1.25 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
                :disabled="refinedGithubExtensionState.status === 'installing'"
                @click="emit('reinstallRefinedGithubExtension')"
              >
                <span
                  class="i-lucide-refresh-cw text-xs"
                  :class="refinedGithubExtensionState.status === 'installing' ? 'animate-spin' : ''"
                  aria-hidden="true"
                />
                <span>{{ refinedGithubExtensionState.status === 'error' ? t('settings.extensions.retryInstall') : t('settings.extensions.reinstallOrUpdate') }}</span>
              </button>
            </div>
          </section>

          <div class="pt-1 flex gap-3 items-start justify-between">
            <p class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              {{ t('settings.extensions.userscriptIntroPrefix') }}
              <button
                type="button"
                class="text-xs text-sky-700 font-medium p-0 border-0 rounded bg-transparent inline-flex gap-0.5 cursor-pointer items-center dark:text-sky-400 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @click="emit('openExternal', REFINED_GITHUB_USERSCRIPT_REPO_URL)"
              >
                <span>antfu/refined-github-userscript</span>
                <span class="i-lucide-external-link text-[11px]" aria-hidden="true" />
              </button>{{ t('settings.extensions.userscriptIntroSuffix') }}
            </p>
            <div class="flex shrink-0 gap-1.5 items-center">
              <button
                type="button"
                class="text-[11px] text-neutral-700 px-2 py-0.75 border panel-border rounded bg-white cursor-pointer dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 disabled:opacity-40 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70"
                :disabled="allUserscriptFeaturesEnabled"
                @click="toggleAllUserscriptFeatures(true)"
              >
                {{ t('settings.extensions.enableAll') }}
              </button>
              <button
                type="button"
                class="text-[11px] text-neutral-700 px-2 py-0.75 border panel-border rounded bg-white cursor-pointer dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 disabled:opacity-40 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70"
                :disabled="!anyUserscriptFeatureEnabled"
                @click="toggleAllUserscriptFeatures(false)"
              >
                {{ t('settings.extensions.disableAll') }}
              </button>
            </div>
          </div>

          <div
            v-for="feature in REFINED_GITHUB_USERSCRIPT_FEATURES"
            :key="feature.id"
            class="p-3.5 border panel-border rounded-lg"
          >
            <label class="flex gap-4 cursor-pointer items-start justify-between">
              <div class="min-w-0">
                <div class="flex flex-wrap gap-2 items-center">
                  <span class="text-xs font-medium">{{ t(`settings.extensions.features.${feature.key}.name`) }}</span>
                  <span class="text-[10.5px] text-neutral-600 px-1.5 py-0.25 rounded bg-neutral-100 dark:text-neutral-300 dark:bg-neutral-800">
                    {{ t(`settings.extensions.features.${feature.key}.appliesTo`) }}
                  </span>
                </div>
                <div class="text-[11px] text-neutral-600 mt-0.5 dark:text-neutral-400">
                  {{ t(`settings.extensions.features.${feature.key}.description`) }}
                </div>
              </div>
              <input
                type="checkbox"
                class="mt-0.5 shrink-0"
                :checked="settings.refinedGitHubUserscript[feature.key]"
                @change="updateUserscriptSetting(feature.key, ($event.target as HTMLInputElement).checked)"
              >
            </label>

            <div
              v-if="feature.options.length > 0"
              class="mt-3 pt-2.5 border-t panel-border space-y-2.5"
              :class="settings.refinedGitHubUserscript[feature.key] ? '' : 'opacity-50'"
            >
              <label
                v-for="option in feature.options"
                :key="option.key"
                class="pl-2 flex gap-4 items-center justify-between"
                :class="settings.refinedGitHubUserscript[feature.key] ? 'cursor-pointer' : 'cursor-not-allowed'"
              >
                <div class="min-w-0">
                  <div class="text-[11.5px] font-medium">
                    {{ t(`settings.extensions.optionsMap.${option.key}.label`) }}
                  </div>
                  <div class="text-[11px] text-neutral-600 dark:text-neutral-400">
                    {{ t(`settings.extensions.optionsMap.${option.key}.description`) }}
                  </div>
                </div>
                <input
                  type="checkbox"
                  class="shrink-0"
                  :disabled="!settings.refinedGitHubUserscript[feature.key]"
                  :checked="settings.refinedGitHubUserscript[option.key]"
                  @change="updateUserscriptSetting(option.key, ($event.target as HTMLInputElement).checked)"
                >
              </label>
            </div>
          </div>
        </div>

        <div v-else-if="activeSection === 'presets'" class="space-y-4">
          <div class="px-3 py-2 border panel-border rounded-lg bg-neutral-50/80 flex gap-2 items-center dark:bg-neutral-950">
            <span class="i-lucide-pin text-xs text-amber-600 shrink-0 dark:text-amber-400" aria-hidden="true" />
            <span class="text-xs text-neutral-600 dark:text-neutral-400">
              {{ t('settings.presets.pinnedNotice') }}
            </span>
          </div>

          <section class="space-y-1.5">
            <div class="px-1 flex gap-1.5 items-center">
              <span class="i-lucide-git-pull-request text-xs text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
              <h3 class="text-[11px] text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                {{ t('settings.presets.groupIssuesPrs') }}
              </h3>
            </div>

            <div class="border panel-border rounded-xl bg-white overflow-hidden divide-neutral-200/80 divide-y dark:bg-neutral-900 dark:divide-neutral-700/60">
              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-closed-or-merged" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    {{ t('settings.presets.closedOrMergedTitle') }}
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    {{ t('settings.presets.closedOrMergedDesc') }}
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-closed-or-merged"
                  :model-value="settings.presets.closedOrMerged"
                  :aria-label="t('settings.presets.closedOrMergedTitle')"
                  @update:model-value="updatePreset('closedOrMerged', $event)"
                />
              </div>

              <div class="px-4 py-3">
                <div class="flex gap-4 items-center justify-between">
                  <label for="preset-dependency-bots" class="flex-1 min-w-0 cursor-pointer">
                    <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                      {{ t('settings.presets.dependencyBotsTitle') }}
                    </div>
                    <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                      {{ t('settings.presets.dependencyBotsDesc') }}
                    </div>
                  </label>
                  <ToggleSwitch
                    id="preset-dependency-bots"
                    :model-value="settings.presets.dependencyBots"
                    :aria-label="t('settings.presets.dependencyBotsTitle')"
                    @update:model-value="updatePreset('dependencyBots', $event)"
                  />
                </div>

                <div
                  v-if="settings.presets.dependencyBots"
                  class="mt-2.5 p-2.5 border panel-border rounded-lg bg-neutral-50/80 dark:bg-neutral-950"
                >
                  <div class="mb-1.5 flex gap-2 items-center justify-between">
                    <label
                      for="preset-bot-logins"
                      class="text-[11px] text-neutral-500 font-medium dark:text-neutral-400"
                    >
                      {{ t('settings.presets.matchedBotLogins') }}
                    </label>
                    <span
                      v-if="botLoginsSaved && !botLoginsDirty"
                      role="status"
                      aria-live="polite"
                      class="text-[11px] text-emerald-700 font-medium inline-flex gap-1 items-center dark:text-emerald-400"
                    >
                      <span class="i-lucide-check text-xs" aria-hidden="true" />
                      <span>{{ t('settings.presets.saved') }}</span>
                    </span>
                  </div>
                  <div class="flex gap-2 items-center">
                    <input
                      id="preset-bot-logins"
                      v-model="botLoginsDraft"
                      type="text"
                      :placeholder="t('settings.presets.botLoginsPlaceholder')"
                      class="text-[11.5px] text-neutral-800 px-2.5 py-1.25 outline-none border panel-border rounded-md bg-white flex-1 min-w-0 transition-colors dark:text-neutral-200 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-900 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
                      @blur="saveBotLogins"
                      @keydown.enter="saveBotLogins"
                    >
                    <button
                      type="button"
                      class="text-[11px] font-medium px-2.5 py-1.25 border rounded-md shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
                      :class="botLoginsDirty
                        ? 'border-transparent bg-neutral-900 text-white cursor-pointer hover:opacity-90 dark:bg-neutral-100 dark:text-neutral-900'
                        : 'panel-border bg-white text-neutral-500 cursor-default dark:bg-neutral-900 dark:text-neutral-400'"
                      :disabled="!botLoginsDirty"
                      @click="saveBotLogins"
                    >
                      {{ t('settings.presets.save') }}
                    </button>
                  </div>
                </div>
              </div>

              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-pr-commit-pushed" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    {{ t('settings.presets.silentPrCommitsTitle') }}
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    {{ t('settings.presets.silentPrCommitsDesc') }}
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-pr-commit-pushed"
                  :model-value="settings.presets.prCommitPushed"
                  :aria-label="t('settings.presets.silentPrCommitsTitle')"
                  @update:model-value="updatePreset('prCommitPushed', $event)"
                />
              </div>
            </div>
          </section>

          <section class="space-y-1.5">
            <div class="px-1 flex gap-1.5 items-center">
              <span class="i-lucide-workflow text-xs text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
              <h3 class="text-[11px] text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                {{ t('settings.presets.groupCi') }}
              </h3>
            </div>

            <div class="border panel-border rounded-xl bg-white overflow-hidden divide-neutral-200/80 divide-y dark:bg-neutral-900 dark:divide-neutral-700/60">
              <div>
                <div class="px-4 py-3 flex gap-4 items-center justify-between">
                  <label for="preset-ci-activity" class="flex-1 min-w-0 cursor-pointer">
                    <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                      {{ t('settings.presets.allCiTitle') }}
                    </div>
                    <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                      {{ t('settings.presets.allCiDesc') }}
                    </div>
                  </label>
                  <ToggleSwitch
                    id="preset-ci-activity"
                    :model-value="settings.presets.ciActivity"
                    :aria-label="t('settings.presets.allCiTitle')"
                    @update:model-value="updatePreset('ciActivity', $event)"
                  />
                </div>

                <div
                  class="px-4 pb-3 pt-2 border-t border-neutral-200/60 bg-neutral-50/55 transition-opacity duration-150 dark:border-neutral-700/60 dark:bg-neutral-950/60"
                  :class="settings.presets.ciActivity ? 'opacity-55' : 'opacity-100'"
                >
                  <div class="mb-2 pl-3 flex gap-2 items-center justify-between">
                    <span class="text-[10.5px] text-neutral-500 tracking-wide font-medium uppercase dark:text-neutral-400">
                      {{ t('settings.presets.fineGrainedCi') }}
                    </span>
                    <span
                      v-if="settings.presets.ciActivity"
                      class="text-[10.5px] text-neutral-500 font-medium px-1.75 py-0.25 border panel-border rounded-full bg-white dark:text-neutral-400 dark:bg-neutral-900"
                    >
                      {{ t('settings.presets.coveredByAllCi') }}
                    </span>
                  </div>

                  <div class="pl-3 border-neutral-200 border-l-2 divide-neutral-200/60 divide-y dark:border-neutral-700/80 dark:divide-neutral-700/60">
                    <div class="pb-2.5 flex gap-4 items-center justify-between">
                      <label for="preset-cancelled-ci" class="flex-1 min-w-0 cursor-pointer">
                        <div class="text-xs text-neutral-800 font-medium dark:text-neutral-200">
                          {{ t('settings.presets.cancelledRunsTitle') }}
                        </div>
                        <div class="text-[11px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                          {{ t('settings.presets.cancelledRunsDesc') }}
                        </div>
                      </label>
                      <ToggleSwitch
                        id="preset-cancelled-ci"
                        :model-value="settings.presets.cancelledCi"
                        :aria-label="t('settings.presets.cancelledRunsTitle')"
                        @update:model-value="updatePreset('cancelledCi', $event)"
                      />
                    </div>

                    <div class="pt-2.5 flex gap-4 items-center justify-between">
                      <label for="preset-outdated-ci" class="flex-1 min-w-0 cursor-pointer">
                        <div class="text-xs text-neutral-800 font-medium dark:text-neutral-200">
                          {{ t('settings.presets.outdatedRunsTitle') }}
                        </div>
                        <div class="text-[11px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                          {{ t('settings.presets.outdatedRunsDesc') }}
                        </div>
                      </label>
                      <ToggleSwitch
                        id="preset-outdated-ci"
                        :model-value="settings.presets.outdatedCi"
                        :aria-label="t('settings.presets.outdatedRunsTitle')"
                        @update:model-value="updatePreset('outdatedCi', $event)"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-stale-approvals" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    {{ t('settings.presets.deploymentApprovalsTitle') }}
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    {{ t('settings.presets.deploymentApprovalsDesc') }}
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-stale-approvals"
                  :model-value="settings.presets.staleOrResolvedApprovals"
                  :aria-label="t('settings.presets.deploymentApprovalsTitle')"
                  @update:model-value="updatePreset('staleOrResolvedApprovals', $event)"
                />
              </div>
            </div>
          </section>

          <section class="space-y-1.5">
            <div class="px-1 flex gap-1.5 items-center">
              <span class="i-lucide-clock text-xs text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
              <h3 class="text-[11px] text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                {{ t('settings.presets.groupStaleReleases') }}
              </h3>
            </div>

            <div class="border panel-border rounded-xl bg-white overflow-hidden divide-neutral-200/80 divide-y dark:bg-neutral-900 dark:divide-neutral-700/60">
              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-stale-review-ci" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    {{ t('settings.presets.staleReviewCiTitle') }}
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    {{ t('settings.presets.staleReviewCiDesc') }}
                  </div>
                </label>
                <div class="flex shrink-0 gap-3 items-center">
                  <div
                    class="flex gap-1.5 transition-opacity items-center"
                    :class="settings.presets.staleReviewOrCi ? 'opacity-100' : 'opacity-45'"
                  >
                    <input
                      type="number"
                      min="1"
                      max="90"
                      :aria-label="t('settings.presets.staleThresholdAria')"
                      :disabled="!settings.presets.staleReviewOrCi"
                      :value="settings.presets.staleDays"
                      class="text-xs text-neutral-800 px-1.5 py-1 text-center outline-none border panel-border rounded-md bg-white w-13 tabular-nums dark:text-neutral-200 focus:border-sky-500 dark:bg-neutral-950 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-sky-500/70"
                      @change="updatePreset('staleDays', Math.max(1, Math.min(90, Number(($event.target as HTMLInputElement).value) || 2)))"
                    >
                    <span class="text-[11.5px] text-neutral-500 dark:text-neutral-400">
                      {{ settings.presets.staleDays === 1 ? t('settings.presets.dayOne') : t('settings.presets.dayOther') }}
                    </span>
                  </div>
                  <ToggleSwitch
                    id="preset-stale-review-ci"
                    :model-value="settings.presets.staleReviewOrCi"
                    :aria-label="t('settings.presets.staleReviewCiTitle')"
                    @update:model-value="updatePreset('staleReviewOrCi', $event)"
                  />
                </div>
              </div>

              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-older-releases" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    {{ t('settings.presets.olderReleasesTitle') }}
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    {{ t('settings.presets.olderReleasesDesc') }}
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-older-releases"
                  :model-value="settings.presets.olderReleases"
                  :aria-label="t('settings.presets.olderReleasesTitle')"
                  @update:model-value="updatePreset('olderReleases', $event)"
                />
              </div>
            </div>
          </section>
        </div>

        <div v-else class="space-y-4">
          <div class="p-4 border panel-border rounded-lg">
            <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 mb-3 uppercase dark:text-neutral-400">
              {{ t('settings.custom.title') }}
            </h3>
            <div class="gap-2.5 grid grid-cols-2">
              <input
                v-model="newRule.name"
                type="text"
                :aria-label="t('settings.custom.nameAria')"
                :placeholder="t('settings.custom.namePlaceholder')"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white col-span-2 dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <input
                v-model="newRule.repoPattern"
                type="text"
                :aria-label="t('settings.custom.repoAria')"
                :placeholder="t('settings.custom.repoPlaceholder')"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <input
                v-model="newRule.titleRegex"
                type="text"
                :aria-label="t('settings.custom.titleRegexAria')"
                :placeholder="t('settings.custom.titleRegexPlaceholder')"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <select
                v-model="newRule.reason"
                :aria-label="t('settings.custom.reasonAria')"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="">
                  {{ t('settings.custom.anyReason') }}
                </option>
                <option v-for="r in reasonOptions" :key="r" :value="r">
                  {{ getReasonLabel(r, locale) }}
                </option>
              </select>
              <select
                v-model="newRule.state"
                :aria-label="t('settings.custom.stateAria')"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="">
                  {{ t('settings.custom.anyState') }}
                </option>
                <option v-for="s in stateOptions" :key="s" :value="s">
                  {{ getStateOptionLabel(s) }}
                </option>
              </select>
              <input
                v-model="newRule.authorPattern"
                type="text"
                :aria-label="t('settings.custom.authorAria')"
                :placeholder="t('settings.custom.authorPlaceholder')"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <input
                v-model="newRule.olderThanDays"
                type="number"
                min="1"
                :aria-label="t('settings.custom.olderThanAria')"
                :placeholder="t('settings.custom.olderThanPlaceholder')"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <select
                v-model="newRule.readState"
                :aria-label="t('settings.custom.readStateAria')"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="any">
                  {{ t('settings.custom.readStateAny') }}
                </option>
                <option value="unread">
                  {{ t('settings.custom.readStateUnread') }}
                </option>
                <option value="read">
                  {{ t('settings.custom.readStateRead') }}
                </option>
              </select>
              <select
                v-model="newRule.action"
                :aria-label="t('settings.custom.actionAria')"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="markDone">
                  {{ t('settings.custom.actionMarkDone') }}
                </option>
                <option value="markRead">
                  {{ t('settings.custom.actionMarkRead') }}
                </option>
                <option value="unsubscribe">
                  {{ t('settings.custom.actionUnsubscribe') }}
                </option>
              </select>
            </div>

            <div class="mt-3 flex items-center justify-between">
              <label class="text-xs text-neutral-600 flex gap-1.5 cursor-pointer items-center dark:text-neutral-300">
                <input v-model="newRule.botOnly" type="checkbox">
                <span>{{ t('settings.custom.botOnly') }}</span>
              </label>

              <button
                type="button"
                class="text-xs text-white font-medium px-3 py-1.5 border-0 rounded-md bg-neutral-900 cursor-pointer dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 disabled:opacity-40 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                :disabled="!newRule.name.trim()"
                @click="addCustomRule"
              >
                {{ t('settings.custom.addRule') }}
              </button>
            </div>
          </div>

          <div
            v-if="customRules.length === 0"
            class="text-xs text-neutral-500 py-8 text-center border panel-border rounded-lg border-dashed dark:text-neutral-400"
          >
            {{ t('settings.custom.empty') }}
          </div>

          <div
            v-for="rule in customRules"
            :key="rule.id"
            class="px-3.5 py-2.5 border panel-border rounded-lg flex gap-3 items-center justify-between"
          >
            <label class="flex flex-1 gap-2.5 min-w-0 cursor-pointer items-center">
              <input
                type="checkbox"
                :checked="rule.enabled"
                @change="toggleCustomRule(rule.id)"
              >
              <div class="min-w-0">
                <div class="text-xs font-medium truncate">{{ rule.name }}</div>
                <div class="text-[11px] text-neutral-600 truncate dark:text-neutral-400">
                  {{ formatRuleSummary(rule) }} → <strong>{{ formatRuleActionLabel(rule.action, locale) }}</strong>
                </div>
              </div>
            </label>
            <button
              type="button"
              class="icon-btn hover:text-red-600! dark:hover:text-red-400!"
              :title="t('settings.custom.deleteRule')"
              :aria-label="t('settings.custom.deleteRuleAria', { name: rule.name })"
              @click="deleteCustomRule(rule.id)"
            >
              <span class="i-lucide-trash-2 text-xs" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
