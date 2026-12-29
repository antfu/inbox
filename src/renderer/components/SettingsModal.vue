<script setup lang="ts">
import type {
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
import { REFINED_GITHUB_EXTENSION_REPO_URL } from '../../shared/constants'
import {
  areAllUserscriptFeaturesEnabled,
  isAnyUserscriptFeatureEnabled,
  REFINED_GITHUB_USERSCRIPT_FEATURES,
  REFINED_GITHUB_USERSCRIPT_REPO_URL,
  setAllUserscriptFeatures,
} from '../../shared/refined-github-userscript'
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
          ? `Installed v${state.version}`
          : 'Installed',
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      }
    case 'installing':
      return {
        label: 'Installing…',
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      }
    case 'error':
      return {
        label: 'Install failed',
        className: 'bg-red-500/15 text-red-700 dark:text-red-300',
      }
    default:
      return {
        label: 'Disabled',
        className: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
      }
  }
})

const updateBadge = computed<{ label: string, className: string } | null>(() => {
  switch (props.updateState.status) {
    case 'checking':
      return {
        label: 'Checking…',
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      }
    case 'available':
      return {
        label: props.updateState.latestVersion
          ? `v${props.updateState.latestVersion} available`
          : 'Update available',
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      }
    case 'downloading':
      return {
        label: `Downloading ${props.updateState.progress?.percent ?? 0}%`,
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 tabular-nums',
      }
    case 'downloaded':
      return {
        label: 'Ready to install',
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      }
    case 'up-to-date':
      return {
        label: 'Up to date',
        className: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
      }
    case 'error':
      return {
        label: 'Check failed',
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
      label: 'Checking…',
      className: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
    }
  }
  if (state.isDefaultForHttp) {
    return {
      label: 'Registered',
      className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    }
  }
  if (!state.isPackaged && state.platform !== 'win32') {
    return {
      label: 'Packaged build only',
      className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    }
  }
  return {
    label: 'Not registered',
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
    return 'default browser'
  const match = fallbackBrowserOptions.value.find(browser => browser.id === selected)
  return match?.name ?? selected
})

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

const stateOptions: EnrichedState[] = ['open', 'closed', 'merged', 'draft']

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

function formatRuleSummary(rule: CustomRule): string {
  const parts: string[] = []
  if (rule.repoPattern)
    parts.push(`repo:${rule.repoPattern}`)
  if (rule.reasons?.length)
    parts.push(`reason:${rule.reasons.join('|')}`)
  if (rule.states?.length)
    parts.push(`state:${rule.states.join('|')}`)
  if (rule.isBotAuthor)
    parts.push('bot')
  if (rule.authorPattern)
    parts.push(`author:${rule.authorPattern}`)
  if (rule.titleRegex)
    parts.push(`/${rule.titleRegex}/`)
  if (rule.olderThanDays)
    parts.push(`>${rule.olderThanDays}d`)
  if (rule.readState && rule.readState !== 'any')
    parts.push(rule.readState)
  return parts.join(' · ') || 'no conditions'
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
            Settings & Auto-Dismiss Rules
          </h2>
        </div>
        <button
          type="button"
          class="icon-btn"
          title="Close (Esc)"
          aria-label="Close settings"
          @click="emit('close')"
        >
          <span class="i-lucide-x text-sm" aria-hidden="true" />
        </button>
      </div>

      <div
        role="tablist"
        aria-label="Settings sections"
        class="px-5 py-2 border-b panel-border bg-neutral-50/70 flex shrink-0 gap-1 dark:bg-neutral-950"
      >
        <button
          v-for="tab in [
            { id: 'general', label: 'General & Auth' },
            { id: 'userscript', label: 'Extensions & Userscript' },
            { id: 'presets', label: 'Default Rules' },
            { id: 'custom', label: `Custom Rules (${customRules.length})` },
          ] as const"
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
                GitHub Authentication
              </h3>
              <span
                class="text-[11px] font-medium px-2 py-0.5 rounded-full"
                :class="authStatus.configured
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'"
              >
                {{ authStatus.configured ? `Connected (${authStatus.source})` : 'Not connected' }}
              </span>
            </div>

            <p class="text-xs text-neutral-600 mt-2 dark:text-neutral-400">
              GitHub's Notifications API requires a <strong>classic token</strong> (<code>gho_</code> from <code>gh auth login</code> or <code>ghp_</code> PAT with <code>notifications</code> / <code>repo</code> scope).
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
                  Remove manual token
                </button>
                <button
                  type="button"
                  class="text-[11px] text-neutral-700 px-2 py-0.75 border panel-border rounded bg-white cursor-pointer dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                  @click="emit('refreshAuth')"
                >
                  Re-check
                </button>
              </div>
            </div>

            <div class="mt-3 flex gap-2">
              <input
                v-model="tokenInput"
                type="password"
                aria-label="Optional manual classic token"
                placeholder="Optional manual classic token (ghp_…)"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded-md bg-white flex-1 dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
                @keydown.enter="saveToken"
              >
              <button
                type="button"
                class="text-xs text-white font-medium px-3 py-1.5 border-0 rounded-md bg-neutral-900 cursor-pointer dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 disabled:opacity-40 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                :disabled="!tokenInput.trim()"
                @click="saveToken"
              >
                Save Token
              </button>
            </div>
          </section>

          <section class="p-4 border panel-border rounded-lg space-y-3">
            <div class="flex gap-2 items-center justify-between">
              <div class="flex gap-2 items-center">
                <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                  Updates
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
                <span>Downloading v{{ updateState.latestVersion }}…</span>
                <span>{{ downloadProgressLabel || `${updateState.progress?.percent ?? 0}%` }}</span>
              </div>
            </div>

            <p v-else-if="updateState.status === 'downloaded'" class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              Version <strong class="font-mono">v{{ updateState.latestVersion }}</strong> has been downloaded and is ready to install.
            </p>

            <div v-else-if="updateState.status === 'available'" class="space-y-1">
              <p class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
                Version <strong class="font-mono">v{{ updateState.latestVersion }}</strong> is available on GitHub Releases.
              </p>
              <p v-if="updateState.error" class="text-[11px] text-amber-700 m-0 dark:text-amber-300">
                {{ updateState.error }}
              </p>
            </div>

            <p v-else-if="updateState.status === 'up-to-date'" class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              You are running the latest version.
            </p>

            <p v-else-if="updateState.status === 'checking'" class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              Checking GitHub Releases for updates…
            </p>

            <p v-else-if="updateState.status === 'error'" role="alert" class="text-xs text-red-600 m-0 dark:text-red-400">
              {{ updateState.error || 'Could not check for updates.' }}
            </p>

            <p v-else class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              Automatically checks GitHub Releases for new versions.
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
                <span>Check for updates</span>
              </button>

              <button
                v-if="updateState.status === 'downloaded'"
                type="button"
                class="text-xs text-white font-medium px-3 py-1.25 border-0 rounded-md bg-emerald-700 inline-flex gap-1.5 cursor-pointer items-center focus-visible:outline-none dark:bg-emerald-600 hover:bg-emerald-600 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:hover:bg-emerald-500 dark:focus-visible:ring-offset-neutral-900"
                @click="emit('installUpdate')"
              >
                <span class="i-lucide-rotate-ccw text-xs" aria-hidden="true" />
                <span>Restart to update</span>
              </button>

              <template v-else-if="updateState.status === 'available'">
                <button
                  v-if="updateState.canAutoInstall"
                  type="button"
                  class="text-xs text-white font-medium px-3 py-1.25 border-0 rounded-md bg-neutral-900 inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                  @click="emit('downloadUpdate')"
                >
                  <span class="i-lucide-download text-xs" aria-hidden="true" />
                  <span>Download &amp; Install</span>
                </button>

                <button
                  v-else-if="updateState.downloadUrl"
                  type="button"
                  class="text-xs text-white font-medium px-3 py-1.25 border-0 rounded-md bg-neutral-900 inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                  @click="emit('openExternal', updateState.downloadUrl)"
                >
                  <span class="i-lucide-download text-xs" aria-hidden="true" />
                  <span>Download installer</span>
                </button>

                <button
                  v-if="updateState.releaseUrl"
                  type="button"
                  class="text-xs text-sky-700 font-medium px-2 py-1.25 border-0 rounded bg-transparent inline-flex gap-1 cursor-pointer items-center dark:text-sky-400 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
                  @click="emit('openExternal', updateState.releaseUrl)"
                >
                  <span>View release</span>
                  <span class="i-lucide-external-link text-[11px]" aria-hidden="true" />
                </button>
              </template>
            </div>
          </section>

          <section class="p-4 border panel-border rounded-lg space-y-3">
            <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
              Behavior & Display
            </h3>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">Auto-dismiss matching noise on sync</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">Automatically run default & custom rules via GitHub API</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.autoDismissEnabled"
                @change="emit('updateSettings', { autoDismissEnabled: ($event.target as HTMLInputElement).checked })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">Dry-Run mode</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">Tag matching noise items with a badge instead of calling markDone on GitHub</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.dryRun"
                @change="emit('updateSettings', { dryRun: ($event.target as HTMLInputElement).checked })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">Hide issue / PR numbers</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">Cleaner titles like Refined GitHub Notifications</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.hideIssueNumber"
                @change="emit('updateSettings', { hideIssueNumber: ($event.target as HTMLInputElement).checked })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">Show notable reactions (≥3)</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">Display emoji reaction badges from GraphQL enrichment (synced with the sidebar Row Display menu)</div>
              </div>
              <input
                type="checkbox"
                :checked="settings.rowDisplay.reactions"
                @change="emit('updateSettings', { rowDisplay: { ...settings.rowDisplay, reactions: ($event.target as HTMLInputElement).checked } })"
              >
            </label>

            <label class="flex gap-4 cursor-pointer items-center justify-between">
              <div>
                <div class="text-xs font-medium">Inject minimal CSS into GitHub pane</div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">Hide GitHub's redundant notification shelf and header unread blue dot</div>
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
                  Open notifications in
                </div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">
                  Where a notification opens when selected
                </div>
              </div>
              <select
                aria-label="Open notifications in"
                :value="settings.openNotificationsIn"
                class="text-xs text-neutral-800 px-2.5 py-1 outline-none border panel-border rounded-md bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @change="emit('updateSettings', { openNotificationsIn: ($event.target as HTMLSelectElement).value as OpenNotificationsIn })"
              >
                <option value="built-in">
                  Built-in browser
                </option>
                <option value="system">
                  System default browser
                </option>
              </select>
            </div>

            <div class="pt-1 flex gap-4 items-center justify-between">
              <div class="text-xs font-medium">
                Theme (synced with GitHub pane)
              </div>
              <select
                aria-label="Theme"
                :value="settings.theme"
                class="text-xs text-neutral-800 px-2.5 py-1 outline-none border panel-border rounded-md bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @change="emit('updateSettings', { theme: ($event.target as HTMLSelectElement).value as ThemeMode })"
              >
                <option value="system">
                  System
                </option>
                <option value="light">
                  Light
                </option>
                <option value="dark">
                  Dark
                </option>
              </select>
            </div>
          </section>

          <section class="p-4 border panel-border rounded-lg space-y-3">
            <div class="flex gap-2 items-center justify-between">
              <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                Default App for GitHub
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
              Sets Inbox as your system default browser; GitHub links open in Inbox and all other links forward to your fallback browser.
            </p>

            <div class="pt-1 flex gap-4 items-center justify-between">
              <div>
                <div class="text-xs font-medium">
                  Fallback browser
                </div>
                <div class="text-[11px] text-neutral-600 dark:text-neutral-400">
                  Opens non-GitHub links and OAuth sign-in flows
                </div>
              </div>
              <select
                aria-label="Fallback browser"
                :value="selectedFallbackBrowser"
                :disabled="fallbackBrowserOptions.length === 0"
                class="text-xs text-neutral-800 px-2.5 py-1 outline-none border panel-border rounded-md bg-white max-w-52 dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @change="emit('updateSettings', { fallbackBrowser: ($event.target as HTMLSelectElement).value || null })"
              >
                <option v-if="fallbackBrowserOptions.length === 0" value="">
                  No browsers detected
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
                <span>Register as default app for GitHub</span>
              </button>

              <button
                v-if="defaultAppState?.isDefaultForHttp"
                type="button"
                class="text-xs text-neutral-700 font-medium px-2.5 py-1.25 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
                :disabled="defaultAppBusy"
                @click="emit('restoreFallbackBrowser')"
              >
                <span class="i-lucide-rotate-ccw text-xs" aria-hidden="true" />
                <span>Restore {{ fallbackBrowserLabel }}</span>
              </button>

              <button
                type="button"
                class="text-xs text-neutral-700 font-medium px-2.5 py-1.25 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
                :disabled="defaultAppBusy"
                @click="emit('refreshDefaultApp')"
              >
                <span class="i-lucide-refresh-cw text-xs" aria-hidden="true" />
                <span>Re-check</span>
              </button>
            </div>

            <p class="text-[11px] text-neutral-600 m-0 dark:text-neutral-400">
              Deep links via <code>antfu-inbox://open?url=…</code> also work directly with URL routers like Velja, Finicky, and OpenIn.
            </p>
          </section>
        </div>

        <div v-else-if="activeSection === 'userscript'" class="space-y-3">
          <section class="p-4 border panel-border rounded-lg space-y-3">
            <div class="flex gap-3 items-start justify-between">
              <div class="min-w-0">
                <div class="flex flex-wrap gap-2 items-center">
                  <h3 class="text-xs font-semibold m-0">
                    Refined GitHub Extension
                  </h3>
                  <span
                    class="text-[11px] font-medium px-2 py-0.5 rounded-full"
                    :class="extensionBadge.className"
                  >
                    {{ extensionBadge.label }}
                  </span>
                </div>
                <p class="text-[11px] text-neutral-600 mb-0 mt-1 dark:text-neutral-400">
                  Installs the official
                  <button
                    type="button"
                    class="text-[11px] text-sky-700 font-medium p-0 border-0 rounded bg-transparent inline-flex gap-0.5 cursor-pointer items-center dark:text-sky-400 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
                    @click="emit('openExternal', REFINED_GITHUB_EXTENSION_REPO_URL)"
                  >
                    <span>refined-github/refined-github</span>
                    <span class="i-lucide-external-link text-[10px]" aria-hidden="true" />
                  </button>
                  Chrome extension into the embedded GitHub pane. Reload the pane after toggling to apply changes to the current page.
                </p>
              </div>
              <input
                type="checkbox"
                aria-label="Enable Refined GitHub extension"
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
                <span>Options…</span>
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
                <span>{{ refinedGithubExtensionState.status === 'error' ? 'Retry install' : 'Reinstall / Update' }}</span>
              </button>
            </div>
          </section>

          <div class="pt-1 flex gap-3 items-start justify-between">
            <p class="text-xs text-neutral-600 m-0 dark:text-neutral-400">
              Built-in webview enhancements ported from
              <button
                type="button"
                class="text-xs text-sky-700 font-medium p-0 border-0 rounded bg-transparent inline-flex gap-0.5 cursor-pointer items-center dark:text-sky-400 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
                @click="emit('openExternal', REFINED_GITHUB_USERSCRIPT_REPO_URL)"
              >
                <span>antfu/refined-github-userscript</span>
                <span class="i-lucide-external-link text-[11px]" aria-hidden="true" />
              </button>.
              Toggles apply live to the GitHub pane.
            </p>
            <div class="flex shrink-0 gap-1.5 items-center">
              <button
                type="button"
                class="text-[11px] text-neutral-700 px-2 py-0.75 border panel-border rounded bg-white cursor-pointer dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 disabled:opacity-40 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70"
                :disabled="allUserscriptFeaturesEnabled"
                @click="toggleAllUserscriptFeatures(true)"
              >
                Enable all
              </button>
              <button
                type="button"
                class="text-[11px] text-neutral-700 px-2 py-0.75 border panel-border rounded bg-white cursor-pointer dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 disabled:opacity-40 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70"
                :disabled="!anyUserscriptFeatureEnabled"
                @click="toggleAllUserscriptFeatures(false)"
              >
                Disable all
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
                  <span class="text-xs font-medium">{{ feature.name }}</span>
                  <span class="text-[10.5px] text-neutral-600 px-1.5 py-0.25 rounded bg-neutral-100 dark:text-neutral-300 dark:bg-neutral-800">
                    {{ feature.appliesTo }}
                  </span>
                </div>
                <div class="text-[11px] text-neutral-600 mt-0.5 dark:text-neutral-400">
                  {{ feature.description }}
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
                    {{ option.label }}
                  </div>
                  <div class="text-[11px] text-neutral-600 dark:text-neutral-400">
                    {{ option.description }}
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
              Pinned notifications always bypass all rules.
            </span>
          </div>

          <section class="space-y-1.5">
            <div class="px-1 flex gap-1.5 items-center">
              <span class="i-lucide-git-pull-request text-xs text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
              <h3 class="text-[11px] text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                Issues & Pull Requests
              </h3>
            </div>

            <div class="border panel-border rounded-xl bg-white overflow-hidden divide-neutral-200/80 divide-y dark:bg-neutral-900 dark:divide-neutral-700/60">
              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-closed-or-merged" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    Closed or merged
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    Dismiss closed issues and merged or closed PRs (keeps unread direct @mentions).
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-closed-or-merged"
                  :model-value="settings.presets.closedOrMerged"
                  aria-label="Closed or merged"
                  @update:model-value="updatePreset('closedOrMerged', $event)"
                />
              </div>

              <div class="px-4 py-3">
                <div class="flex gap-4 items-center justify-between">
                  <label for="preset-dependency-bots" class="flex-1 min-w-0 cursor-pointer">
                    <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                      Dependency bot PRs
                    </div>
                    <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                      Dismiss automated dependency PRs you haven't participated in.
                    </div>
                  </label>
                  <ToggleSwitch
                    id="preset-dependency-bots"
                    :model-value="settings.presets.dependencyBots"
                    aria-label="Dependency bot PRs"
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
                      Matched bot logins
                    </label>
                    <span
                      v-if="botLoginsSaved && !botLoginsDirty"
                      role="status"
                      aria-live="polite"
                      class="text-[11px] text-emerald-700 font-medium inline-flex gap-1 items-center dark:text-emerald-400"
                    >
                      <span class="i-lucide-check text-xs" aria-hidden="true" />
                      <span>Saved</span>
                    </span>
                  </div>
                  <div class="flex gap-2 items-center">
                    <input
                      id="preset-bot-logins"
                      v-model="botLoginsDraft"
                      type="text"
                      placeholder="renovate, dependabot, …"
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
                      Save
                    </button>
                  </div>
                </div>
              </div>

              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-pr-commit-pushed" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    Silent PR commits
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    Dismiss notifications when new commits are pushed to a PR without a comment.
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-pr-commit-pushed"
                  :model-value="settings.presets.prCommitPushed"
                  aria-label="Silent PR commits"
                  @update:model-value="updatePreset('prCommitPushed', $event)"
                />
              </div>
            </div>
          </section>

          <section class="space-y-1.5">
            <div class="px-1 flex gap-1.5 items-center">
              <span class="i-lucide-workflow text-xs text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
              <h3 class="text-[11px] text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                CI & Deployments
              </h3>
            </div>

            <div class="border panel-border rounded-xl bg-white overflow-hidden divide-neutral-200/80 divide-y dark:bg-neutral-900 dark:divide-neutral-700/60">
              <div>
                <div class="px-4 py-3 flex gap-4 items-center justify-between">
                  <label for="preset-ci-activity" class="flex-1 min-w-0 cursor-pointer">
                    <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                      All CI workflow runs
                    </div>
                    <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                      Dismiss all GitHub Actions workflow run notifications immediately.
                    </div>
                  </label>
                  <ToggleSwitch
                    id="preset-ci-activity"
                    :model-value="settings.presets.ciActivity"
                    aria-label="All CI workflow runs"
                    @update:model-value="updatePreset('ciActivity', $event)"
                  />
                </div>

                <div
                  class="px-4 pb-3 pt-2 border-t border-neutral-200/60 bg-neutral-50/55 transition-opacity duration-150 dark:border-neutral-700/60 dark:bg-neutral-950/60"
                  :class="settings.presets.ciActivity ? 'opacity-55' : 'opacity-100'"
                >
                  <div class="mb-2 pl-3 flex gap-2 items-center justify-between">
                    <span class="text-[10.5px] text-neutral-500 tracking-wide font-medium uppercase dark:text-neutral-400">
                      Fine-grained CI filters
                    </span>
                    <span
                      v-if="settings.presets.ciActivity"
                      class="text-[10.5px] text-neutral-500 font-medium px-1.75 py-0.25 border panel-border rounded-full bg-white dark:text-neutral-400 dark:bg-neutral-900"
                    >
                      Covered by All CI
                    </span>
                  </div>

                  <div class="pl-3 border-neutral-200 border-l-2 divide-neutral-200/60 divide-y dark:border-neutral-700/80 dark:divide-neutral-700/60">
                    <div class="pb-2.5 flex gap-4 items-center justify-between">
                      <label for="preset-cancelled-ci" class="flex-1 min-w-0 cursor-pointer">
                        <div class="text-xs text-neutral-800 font-medium dark:text-neutral-200">
                          Cancelled runs
                        </div>
                        <div class="text-[11px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                          Dismiss workflow runs that were cancelled before completing.
                        </div>
                      </label>
                      <ToggleSwitch
                        id="preset-cancelled-ci"
                        :model-value="settings.presets.cancelledCi"
                        aria-label="Cancelled runs"
                        @update:model-value="updatePreset('cancelledCi', $event)"
                      />
                    </div>

                    <div class="pt-2.5 flex gap-4 items-center justify-between">
                      <label for="preset-outdated-ci" class="flex-1 min-w-0 cursor-pointer">
                        <div class="text-xs text-neutral-800 font-medium dark:text-neutral-200">
                          Outdated runs
                        </div>
                        <div class="text-[11px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                          Dismiss runs superseded by a newer run or commit on the same branch.
                        </div>
                      </label>
                      <ToggleSwitch
                        id="preset-outdated-ci"
                        :model-value="settings.presets.outdatedCi"
                        aria-label="Outdated runs"
                        @update:model-value="updatePreset('outdatedCi', $event)"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-stale-approvals" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    Deployment approval requests
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    Dismiss deployment approvals that are already approved or older than 24 hours.
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-stale-approvals"
                  :model-value="settings.presets.staleOrResolvedApprovals"
                  aria-label="Deployment approval requests"
                  @update:model-value="updatePreset('staleOrResolvedApprovals', $event)"
                />
              </div>
            </div>
          </section>

          <section class="space-y-1.5">
            <div class="px-1 flex gap-1.5 items-center">
              <span class="i-lucide-clock text-xs text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
              <h3 class="text-[11px] text-neutral-600 tracking-wide font-semibold m-0 uppercase dark:text-neutral-400">
                Stale & Releases
              </h3>
            </div>

            <div class="border panel-border rounded-xl bg-white overflow-hidden divide-neutral-200/80 divide-y dark:bg-neutral-900 dark:divide-neutral-700/60">
              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-stale-review-ci" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    Stale review & CI notifications
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    Dismiss review requests and CI alerts older than the set number of days.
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
                      aria-label="Stale threshold in days"
                      :disabled="!settings.presets.staleReviewOrCi"
                      :value="settings.presets.staleDays"
                      class="text-xs text-neutral-800 px-1.5 py-1 text-center outline-none border panel-border rounded-md bg-white w-13 tabular-nums dark:text-neutral-200 focus:border-sky-500 dark:bg-neutral-950 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-sky-500/70"
                      @change="updatePreset('staleDays', Math.max(1, Math.min(90, Number(($event.target as HTMLInputElement).value) || 2)))"
                    >
                    <span class="text-[11.5px] text-neutral-500 dark:text-neutral-400">
                      {{ settings.presets.staleDays === 1 ? 'day' : 'days' }}
                    </span>
                  </div>
                  <ToggleSwitch
                    id="preset-stale-review-ci"
                    :model-value="settings.presets.staleReviewOrCi"
                    aria-label="Stale review and CI notifications"
                    @update:model-value="updatePreset('staleReviewOrCi', $event)"
                  />
                </div>
              </div>

              <div class="px-4 py-3 flex gap-4 items-center justify-between">
                <label for="preset-older-releases" class="flex-1 min-w-0 cursor-pointer">
                  <div class="text-xs text-neutral-900 font-medium dark:text-neutral-100">
                    Older release tags
                  </div>
                  <div class="text-[11.5px] text-neutral-500 leading-snug mt-0.5 dark:text-neutral-400">
                    Keep only the latest release tag per repository or package and dismiss older tags.
                  </div>
                </label>
                <ToggleSwitch
                  id="preset-older-releases"
                  :model-value="settings.presets.olderReleases"
                  aria-label="Older release tags"
                  @update:model-value="updatePreset('olderReleases', $event)"
                />
              </div>
            </div>
          </section>
        </div>

        <div v-else class="space-y-4">
          <div class="p-4 border panel-border rounded-lg">
            <h3 class="text-xs text-neutral-600 tracking-wide font-semibold m-0 mb-3 uppercase dark:text-neutral-400">
              Add Custom Rule
            </h3>
            <div class="gap-2.5 grid grid-cols-2">
              <input
                v-model="newRule.name"
                type="text"
                aria-label="Rule name"
                placeholder="Rule name (required)"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white col-span-2 dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <input
                v-model="newRule.repoPattern"
                type="text"
                aria-label="Repository glob pattern"
                placeholder="Repo glob (e.g. antfu/* or owner/repo)"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <input
                v-model="newRule.titleRegex"
                type="text"
                aria-label="Title regular expression"
                placeholder="Title regex (e.g. ^chore\\(release\\))"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <select
                v-model="newRule.reason"
                aria-label="Notification reason"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="">
                  Any reason
                </option>
                <option v-for="r in reasonOptions" :key="r" :value="r">
                  {{ r }}
                </option>
              </select>
              <select
                v-model="newRule.state"
                aria-label="Subject state"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="">
                  Any state
                </option>
                <option v-for="s in stateOptions" :key="s" :value="s">
                  {{ s }}
                </option>
              </select>
              <input
                v-model="newRule.authorPattern"
                type="text"
                aria-label="Author pattern"
                placeholder="Author pattern (e.g. *bot*)"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <input
                v-model="newRule.olderThanDays"
                type="number"
                min="1"
                aria-label="Older than days"
                placeholder="Older than N days"
                class="text-xs text-neutral-800 px-2.5 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
              >
              <select
                v-model="newRule.readState"
                aria-label="Read state"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="any">
                  Read or unread
                </option>
                <option value="unread">
                  Unread only
                </option>
                <option value="read">
                  Already read only
                </option>
              </select>
              <select
                v-model="newRule.action"
                aria-label="Rule action"
                class="text-xs text-neutral-800 px-2 py-1.5 outline-none border panel-border rounded bg-white dark:text-neutral-100 focus:border-sky-500 dark:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-sky-500/70"
              >
                <option value="markDone">
                  Action: Mark Done
                </option>
                <option value="markRead">
                  Action: Mark Read
                </option>
                <option value="unsubscribe">
                  Action: Unsubscribe & Done
                </option>
              </select>
            </div>

            <div class="mt-3 flex items-center justify-between">
              <label class="text-xs text-neutral-600 flex gap-1.5 cursor-pointer items-center dark:text-neutral-300">
                <input v-model="newRule.botOnly" type="checkbox">
                <span>Bot authors only</span>
              </label>

              <button
                type="button"
                class="text-xs text-white font-medium px-3 py-1.5 border-0 rounded-md bg-neutral-900 cursor-pointer dark:text-neutral-900 focus-visible:outline-none dark:bg-neutral-100 disabled:opacity-40 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-neutral-900"
                :disabled="!newRule.name.trim()"
                @click="addCustomRule"
              >
                Add Rule
              </button>
            </div>
          </div>

          <div
            v-if="customRules.length === 0"
            class="text-xs text-neutral-500 py-8 text-center border panel-border rounded-lg border-dashed dark:text-neutral-400"
          >
            No custom rules yet.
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
                  {{ formatRuleSummary(rule) }} → <strong>{{ rule.action }}</strong>
                </div>
              </div>
            </label>
            <button
              type="button"
              class="icon-btn hover:text-red-600! dark:hover:text-red-400!"
              title="Delete rule"
              :aria-label="`Delete rule ${rule.name}`"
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
