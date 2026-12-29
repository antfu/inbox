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
})
