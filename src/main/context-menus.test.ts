import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  createItemContextMenuTemplate,
  createRepoContextMenuTemplate,
  resolveRepoWebUrl,
} from './context-menus'

function triggerClick(item: MenuItemConstructorOptions | undefined): void {
  item?.click?.(undefined as never, undefined, undefined as never)
}

describe('resolveRepoWebUrl', () => {
  it('resolves valid owner/repo strings to GitHub repository URLs and rejects malformed values', () => {
    expect(resolveRepoWebUrl('antfu/unocss')).toBe('https://github.com/antfu/unocss')
    expect(resolveRepoWebUrl('  vitejs/vite.js  ')).toBe('https://github.com/vitejs/vite.js')
    expect(resolveRepoWebUrl('invalid')).toBeNull()
    expect(resolveRepoWebUrl('a/b/c')).toBeNull()
    expect(resolveRepoWebUrl('/repo')).toBeNull()
    expect(resolveRepoWebUrl('owner/')).toBeNull()
  })
})

describe('createItemContextMenuTemplate', () => {
  it('builds the notification menu with Pin label and dispatches every action', () => {
    const actions = {
      markDone: vi.fn(),
      togglePin: vi.fn(),
      unsubscribe: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
      inspectElement: vi.fn(),
    }

    const template = createItemContextMenuTemplate({
      id: 'notif-42',
      url: 'https://github.com/antfu/unocss/pull/42',
      pinned: false,
      x: 120,
      y: 260,
    }, actions)

    expect(template.map(item => item.label ?? item.type)).toEqual([
      'Mark as Done',
      'Pin',
      'Unsubscribe & Mute Thread…',
      'separator',
      'Open in Default Browser',
      'Copy URL',
      'separator',
      'Inspect Element',
    ])

    triggerClick(template.find(i => i.label === 'Mark as Done'))
    triggerClick(template.find(i => i.label === 'Pin'))
    triggerClick(template.find(i => i.label === 'Unsubscribe & Mute Thread…'))
    triggerClick(template.find(i => i.label === 'Open in Default Browser'))
    triggerClick(template.find(i => i.label === 'Copy URL'))
    triggerClick(template.find(i => i.label === 'Inspect Element'))

    expect(actions.markDone).toHaveBeenCalledWith('notif-42')
    expect(actions.togglePin).toHaveBeenCalledWith('notif-42')
    expect(actions.unsubscribe).toHaveBeenCalledWith('notif-42')
    expect(actions.openExternal).toHaveBeenCalledWith('https://github.com/antfu/unocss/pull/42')
    expect(actions.copyUrl).toHaveBeenCalledWith('https://github.com/antfu/unocss/pull/42')
    expect(actions.inspectElement).toHaveBeenCalledWith(120, 260)
  })

  it('shows Unpin when item is pinned and omits Inspect Element when not provided', () => {
    const template = createItemContextMenuTemplate({
      id: 'notif-7',
      url: 'https://github.com/antfu/inbox/issues/7',
      pinned: true,
      x: 10,
      y: 20,
    }, {
      markDone: vi.fn(),
      togglePin: vi.fn(),
      unsubscribe: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
    })

    expect(template.map(item => item.label ?? item.type)).toEqual([
      'Mark as Done',
      'Unpin',
      'Unsubscribe & Mute Thread…',
      'separator',
      'Open in Default Browser',
      'Copy URL',
    ])
  })

  it('disables URL actions when URL is non-http(s)', () => {
    const openExternal = vi.fn()
    const copyUrl = vi.fn()
    const template = createItemContextMenuTemplate({
      id: 'notif-js',
      url: 'javascript:alert(1)',
      pinned: false,
      x: 0,
      y: 0,
    }, {
      markDone: vi.fn(),
      togglePin: vi.fn(),
      unsubscribe: vi.fn(),
      openExternal,
      copyUrl,
    })

    const openItem = template.find(i => i.label === 'Open in Default Browser')
    const copyItem = template.find(i => i.label === 'Copy URL')
    expect(openItem?.enabled).toBe(false)
    expect(copyItem?.enabled).toBe(false)

    triggerClick(openItem)
    triggerClick(copyItem)
    expect(openExternal).not.toHaveBeenCalled()
    expect(copyUrl).not.toHaveBeenCalled()
  })

  it('includes Set Priority radio submenu and Edit/Add Note action for pinned items', () => {
    const setPinPriority = vi.fn()
    const editPinNote = vi.fn()
    const template = createItemContextMenuTemplate({
      id: 'notif-pin',
      url: 'https://github.com/antfu/inbox/pull/15',
      pinned: true,
      pinPriority: 'medium',
      pinNote: 'Check compatibility',
      x: 10,
      y: 20,
    }, {
      markDone: vi.fn(),
      togglePin: vi.fn(),
      setPinPriority,
      editPinNote,
      unsubscribe: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
    })

    const priorityMenu = template.find(item => item.label === 'Set Priority')
    expect(priorityMenu).toBeDefined()
    const submenu = priorityMenu!.submenu as MenuItemConstructorOptions[]
    expect(submenu.map(item => ({ label: item.label, checked: item.checked }))).toEqual([
      { label: 'High', checked: false },
      { label: 'Medium', checked: true },
      { label: 'Low', checked: false },
      { label: 'None', checked: false },
    ])

    triggerClick(submenu.find(item => item.label === 'High'))
    expect(setPinPriority).toHaveBeenCalledWith('notif-pin', 'high')

    const editNoteItem = template.find(item => item.label === 'Edit Note…')
    expect(editNoteItem).toBeDefined()
    triggerClick(editNoteItem)
    expect(editPinNote).toHaveBeenCalledWith('notif-pin')

    const noNoteTemplate = createItemContextMenuTemplate({
      id: 'notif-pin-2',
      url: 'https://github.com/antfu/inbox/pull/16',
      pinned: true,
      x: 0,
      y: 0,
    }, {
      markDone: vi.fn(),
      togglePin: vi.fn(),
      setPinPriority,
      editPinNote,
      unsubscribe: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
    })
    expect(noNoteTemplate.some(item => item.label === 'Add Note…')).toBe(true)

    const unpinnedTemplate = createItemContextMenuTemplate({
      id: 'notif-unpinned',
      url: 'https://github.com/antfu/inbox/pull/17',
      pinned: false,
      x: 0,
      y: 0,
    }, {
      markDone: vi.fn(),
      togglePin: vi.fn(),
      setPinPriority,
      editPinNote,
      unsubscribe: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
    })
    expect(unpinnedTemplate.some(item => item.label === 'Set Priority')).toBe(false)
    expect(unpinnedTemplate.some(item => item.label === 'Add Note…')).toBe(false)
  })
})

describe('createRepoContextMenuTemplate', () => {
  it('builds the repository menu with item count and dispatches every action', () => {
    const actions = {
      openRepository: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
      markAllDone: vi.fn(),
      unsubscribeRepo: vi.fn(),
      inspectElement: vi.fn(),
    }

    const template = createRepoContextMenuTemplate({
      repoFullName: 'antfu/unocss',
      itemCount: 5,
      x: 80,
      y: 140,
    }, actions)

    expect(template.map(item => item.label ?? item.type)).toEqual([
      'Open Repository',
      'Open on GitHub.com',
      'Copy Repository URL',
      'separator',
      'Mark All as Done (5)',
      'Unsubscribe from Repository…',
      'separator',
      'Inspect Element',
    ])

    triggerClick(template.find(i => i.label === 'Open Repository'))
    triggerClick(template.find(i => i.label === 'Open on GitHub.com'))
    triggerClick(template.find(i => i.label === 'Copy Repository URL'))
    triggerClick(template.find(i => i.label === 'Mark All as Done (5)'))
    triggerClick(template.find(i => i.label === 'Unsubscribe from Repository…'))
    triggerClick(template.find(i => i.label === 'Inspect Element'))

    expect(actions.openRepository).toHaveBeenCalledWith('antfu/unocss')
    expect(actions.openExternal).toHaveBeenCalledWith('https://github.com/antfu/unocss')
    expect(actions.copyUrl).toHaveBeenCalledWith('https://github.com/antfu/unocss')
    expect(actions.markAllDone).toHaveBeenCalledWith('antfu/unocss')
    expect(actions.unsubscribeRepo).toHaveBeenCalledWith('antfu/unocss')
    expect(actions.inspectElement).toHaveBeenCalledWith(80, 140)
  })

  it('disables Mark All as Done when itemCount is 0', () => {
    const markAllDone = vi.fn()
    const template = createRepoContextMenuTemplate({
      repoFullName: 'antfu/unocss',
      itemCount: 0,
      x: 0,
      y: 0,
    }, {
      openRepository: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
      markAllDone,
      unsubscribeRepo: vi.fn(),
    })

    const markAllItem = template.find(i => i.label === 'Mark All as Done (0)')
    expect(markAllItem?.enabled).toBe(false)
    triggerClick(markAllItem)
    expect(markAllDone).not.toHaveBeenCalled()
  })

  it('disables repo URL and unsubscribe actions for malformed repo names', () => {
    const actions = {
      openRepository: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
      markAllDone: vi.fn(),
      unsubscribeRepo: vi.fn(),
    }

    const template = createRepoContextMenuTemplate({
      repoFullName: 'not-a-valid-repo',
      itemCount: 2,
      x: 0,
      y: 0,
    }, actions)

    expect(template.find(i => i.label === 'Open Repository')?.enabled).toBe(false)
    expect(template.find(i => i.label === 'Open on GitHub.com')?.enabled).toBe(false)
    expect(template.find(i => i.label === 'Copy Repository URL')?.enabled).toBe(false)
    expect(template.find(i => i.label === 'Unsubscribe from Repository…')?.enabled).toBe(false)

    triggerClick(template.find(i => i.label === 'Open Repository'))
    triggerClick(template.find(i => i.label === 'Open on GitHub.com'))
    triggerClick(template.find(i => i.label === 'Copy Repository URL'))
    triggerClick(template.find(i => i.label === 'Unsubscribe from Repository…'))

    expect(actions.openRepository).not.toHaveBeenCalled()
    expect(actions.openExternal).not.toHaveBeenCalled()
    expect(actions.copyUrl).not.toHaveBeenCalled()
    expect(actions.unsubscribeRepo).not.toHaveBeenCalled()
  })

  it('localizes item and repository context menu labels for zh-CN and zh-TW', () => {
    const itemTemplate = createItemContextMenuTemplate({
      id: 'notif-1',
      url: 'https://github.com/antfu/inbox/pull/1',
      pinned: true,
      pinPriority: 'high',
      pinNote: 'note',
      x: 10,
      y: 20,
    }, {
      markDone: vi.fn(),
      togglePin: vi.fn(),
      setPinPriority: vi.fn(),
      editPinNote: vi.fn(),
      unsubscribe: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
    }, 'zh-CN')

    expect(itemTemplate.map(item => item.label ?? item.type)).toEqual([
      '标记为已完成',
      '取消置顶',
      '设置优先级',
      '编辑备注…',
      '取消订阅并静音此主题…',
      'separator',
      '在默认浏览器中打开',
      '拷贝链接',
    ])

    const repoTemplate = createRepoContextMenuTemplate({
      repoFullName: 'antfu/inbox',
      itemCount: 3,
      x: 0,
      y: 0,
    }, {
      openRepository: vi.fn(),
      openExternal: vi.fn(),
      copyUrl: vi.fn(),
      markAllDone: vi.fn(),
      unsubscribeRepo: vi.fn(),
    }, 'zh-TW')

    expect(repoTemplate.some(item => item.label === '全部標記為已完成 (3)')).toBe(true)
    expect(repoTemplate.some(item => item.label === '開啟儲存庫')).toBe(true)
  })
})
