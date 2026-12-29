import type { NotificationItem } from '../../shared/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, shallowRef } from 'vue'
import { createKeyboardHandler } from './useKeyboard'

function makeItem(id: string): NotificationItem {
  return {
    id,
    repoOwner: 'antfu',
    repoName: 'inbox',
    repoFullName: 'antfu/inbox',
    title: `Notification ${id}`,
    reason: 'mention',
    unread: true,
    subjectKind: 'pull_request',
    subjectNumber: Number(id),
    subjectUrl: `https://github.com/antfu/inbox/pull/${id}`,
    updatedAt: '2026-12-29T00:00:00.000Z',
    pinned: false,
  }
}

function makeKeyEvent(overrides: Partial<Parameters<ReturnType<typeof createKeyboardHandler>>[0]> & { key: string }) {
  let defaultPrevented = overrides.defaultPrevented ?? false
  return {
    key: overrides.key,
    code: overrides.code ?? '',
    altKey: overrides.altKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    target: overrides.target ?? null,
    get defaultPrevented() {
      return defaultPrevented
    },
    preventDefault: vi.fn(() => {
      defaultPrevented = true
    }),
  }
}

class FakeHTMLElement extends EventTarget {
  tagName: string
  isContentEditable = false
  constructor(tagName: string) {
    super()
    this.tagName = tagName
  }

  closest(selector: string): this | null {
    return this.tagName === 'BUTTON' && selector.includes('button')
      ? this
      : null
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createKeyboardHandler', () => {
  it('separates j/k selection movement from Enter activation', () => {
    const first = makeItem('1')
    const second = makeItem('2')
    const selectedId = shallowRef<string | null>(null)
    const onSelect = vi.fn((item: NotificationItem) => {
      selectedId.value = item.id
    })
    const onOpen = vi.fn()

    const handleKeyDown = createKeyboardHandler({
      items: computed(() => [first, second]),
      selectedId,
      canMarkDoneChord: computed(() => true),
      isModalOpen: shallowRef(false),
      isRepoListView: computed(() => false),
      canGoBackToRepos: computed(() => false),
      repoGroups: computed(() => []),
      highlightedRepo: computed(() => null),
      onSelect,
      onOpen,
      onFocusRepo: vi.fn(),
      onOpenRepo: vi.fn(),
      onBackToRepos: vi.fn(),
      onMarkDone: vi.fn(),
      onUnsubscribe: vi.fn(),
      onTogglePin: vi.fn(),
      onRefresh: vi.fn(),
      onFocusSearch: vi.fn(),
      onCloseModal: vi.fn(),
    })

    handleKeyDown(makeKeyEvent({ key: 'j' }))
    expect(onSelect).toHaveBeenCalledWith(first)
    expect(onOpen).not.toHaveBeenCalled()

    handleKeyDown(makeKeyEvent({ key: 'ArrowDown' }))
    expect(onSelect).toHaveBeenCalledWith(second)
    expect(onOpen).not.toHaveBeenCalled()

    handleKeyDown(makeKeyEvent({ key: 'Enter' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith(second)
  })

  it('skips Enter when already defaultPrevented or targeting an interactive element', () => {
    const first = makeItem('1')
    const onOpen = vi.fn()

    vi.stubGlobal('HTMLElement', FakeHTMLElement)

    const handleKeyDown = createKeyboardHandler({
      items: computed(() => [first]),
      selectedId: shallowRef<string | null>(first.id),
      canMarkDoneChord: computed(() => true),
      isModalOpen: shallowRef(false),
      isRepoListView: computed(() => false),
      canGoBackToRepos: computed(() => false),
      repoGroups: computed(() => []),
      highlightedRepo: computed(() => null),
      onSelect: vi.fn(),
      onOpen,
      onFocusRepo: vi.fn(),
      onOpenRepo: vi.fn(),
      onBackToRepos: vi.fn(),
      onMarkDone: vi.fn(),
      onUnsubscribe: vi.fn(),
      onTogglePin: vi.fn(),
      onRefresh: vi.fn(),
      onFocusSearch: vi.fn(),
      onCloseModal: vi.fn(),
    })

    handleKeyDown(makeKeyEvent({ key: 'Enter', defaultPrevented: true }))
    expect(onOpen).not.toHaveBeenCalled()

    const button = new FakeHTMLElement('BUTTON')
    handleKeyDown(makeKeyEvent({ key: 'Enter', target: button }))
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('respects canMarkDoneChord for Alt+X', () => {
    const first = makeItem('1')
    const canMarkDoneChord = shallowRef(false)
    const onMarkDone = vi.fn()

    const handleKeyDown = createKeyboardHandler({
      items: computed(() => [first]),
      selectedId: shallowRef<string | null>(first.id),
      canMarkDoneChord,
      isModalOpen: shallowRef(false),
      isRepoListView: computed(() => false),
      canGoBackToRepos: computed(() => false),
      repoGroups: computed(() => []),
      highlightedRepo: computed(() => null),
      onSelect: vi.fn(),
      onOpen: vi.fn(),
      onFocusRepo: vi.fn(),
      onOpenRepo: vi.fn(),
      onBackToRepos: vi.fn(),
      onMarkDone,
      onUnsubscribe: vi.fn(),
      onTogglePin: vi.fn(),
      onRefresh: vi.fn(),
      onFocusSearch: vi.fn(),
      onCloseModal: vi.fn(),
    })

    handleKeyDown(makeKeyEvent({ key: 'x', code: 'KeyX', altKey: true }))
    expect(onMarkDone).not.toHaveBeenCalled()

    canMarkDoneChord.value = true
    handleKeyDown(makeKeyEvent({ key: 'x', code: 'KeyX', altKey: true }))
    expect(onMarkDone).toHaveBeenCalledWith(first.id)
  })

  it('skips repo-list Enter when targeting an interactive element while preserving ArrowRight and un-targeted Enter', () => {
    const onOpenRepo = vi.fn()

    vi.stubGlobal('HTMLElement', FakeHTMLElement)

    const handleKeyDown = createKeyboardHandler({
      items: computed(() => []),
      selectedId: shallowRef<string | null>(null),
      canMarkDoneChord: computed(() => true),
      isModalOpen: shallowRef(false),
      isRepoListView: computed(() => true),
      canGoBackToRepos: computed(() => false),
      repoGroups: computed(() => [
        {
          repoFullName: 'antfu/inbox',
          repoOwner: 'antfu',
          repoName: 'inbox',
          items: [
            makeItem('1'),
          ],
          unreadCount: 1,
          categoryCounts: {
            prs: 1,
            issues: 0,
            security: 0,
            others: 0,
          },
        },
      ]),
      highlightedRepo: computed(() => 'antfu/inbox'),
      onSelect: vi.fn(),
      onOpen: vi.fn(),
      onFocusRepo: vi.fn(),
      onOpenRepo,
      onBackToRepos: vi.fn(),
      onMarkDone: vi.fn(),
      onUnsubscribe: vi.fn(),
      onTogglePin: vi.fn(),
      onRefresh: vi.fn(),
      onFocusSearch: vi.fn(),
      onCloseModal: vi.fn(),
    })

    const button = new FakeHTMLElement('BUTTON')
    handleKeyDown(makeKeyEvent({ key: 'Enter', target: button }))
    expect(onOpenRepo).not.toHaveBeenCalled()

    handleKeyDown(makeKeyEvent({ key: 'Enter', defaultPrevented: true }))
    expect(onOpenRepo).not.toHaveBeenCalled()

    handleKeyDown(makeKeyEvent({ key: 'Enter' }))
    expect(onOpenRepo).toHaveBeenCalledTimes(1)
    expect(onOpenRepo).toHaveBeenCalledWith('antfu/inbox')

    handleKeyDown(makeKeyEvent({ key: 'ArrowRight', target: button }))
    expect(onOpenRepo).toHaveBeenCalledTimes(2)
    expect(onOpenRepo).toHaveBeenLastCalledWith('antfu/inbox')
  })

  it('clears multi-selection on Escape before going back to repos and bulk-marks done on x/e', () => {
    const first = makeItem('1')
    const hasMultiSelection = shallowRef(true)
    const isModalOpen = shallowRef(false)
    const onClearMultiSelect = vi.fn(() => {
      hasMultiSelection.value = false
    })
    const onMarkMultiSelectedDone = vi.fn()
    const onMarkDone = vi.fn()
    const onBackToRepos = vi.fn()
    const onCloseModal = vi.fn()

    const handleKeyDown = createKeyboardHandler({
      items: computed(() => [first]),
      selectedId: shallowRef<string | null>(null),
      hasMultiSelection,
      canMarkDoneChord: computed(() => true),
      isModalOpen,
      isRepoListView: computed(() => false),
      canGoBackToRepos: computed(() => true),
      repoGroups: computed(() => []),
      highlightedRepo: computed(() => null),
      onSelect: vi.fn(),
      onOpen: vi.fn(),
      onFocusRepo: vi.fn(),
      onOpenRepo: vi.fn(),
      onBackToRepos,
      onClearMultiSelect,
      onMarkMultiSelectedDone,
      onMarkDone,
      onUnsubscribe: vi.fn(),
      onTogglePin: vi.fn(),
      onRefresh: vi.fn(),
      onFocusSearch: vi.fn(),
      onCloseModal,
    })

    // x and e trigger bulk mark-done even when selectedId is null
    handleKeyDown(makeKeyEvent({ key: 'x' }))
    handleKeyDown(makeKeyEvent({ key: 'e' }))
    expect(onMarkMultiSelectedDone).toHaveBeenCalledTimes(2)
    expect(onMarkDone).not.toHaveBeenCalled()

    // Modal Escape still takes precedence over multi-select
    isModalOpen.value = true
    handleKeyDown(makeKeyEvent({ key: 'Escape' }))
    expect(onCloseModal).toHaveBeenCalledTimes(1)
    expect(onClearMultiSelect).not.toHaveBeenCalled()
    isModalOpen.value = false

    // First Escape clears multi-selection without closing the opened repo
    handleKeyDown(makeKeyEvent({ key: 'Escape' }))
    expect(onClearMultiSelect).toHaveBeenCalledTimes(1)
    expect(onBackToRepos).not.toHaveBeenCalled()

    // Second Escape (now multi-selection is empty) goes back to repos
    handleKeyDown(makeKeyEvent({ key: 'Escape' }))
    expect(onBackToRepos).toHaveBeenCalledTimes(1)
  })
})
