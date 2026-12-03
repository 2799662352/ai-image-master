import { describe, expect, it, vi } from 'vitest'

import { buildMacAppMenuTemplate, installMacApplicationMenu } from '../macAppMenu'

describe('buildMacAppMenuTemplate', () => {
  const template = buildMacAppMenuTemplate()
  const topLevelRoles = template.map((item) => item.role)

  it('puts the system app menu first (macOS shows it as the app-name menu)', () => {
    expect(topLevelRoles[0]).toBe('appMenu')
  })

  it('contains the Edit menu, which is what registers ⌘C / ⌘V / ⌘X / ⌘A / ⌘Z', () => {
    expect(topLevelRoles).toContain('editMenu')
  })

  it('contains the Window menu (⌘M minimise, ⌘W close)', () => {
    expect(topLevelRoles).toContain('windowMenu')
  })

  it('offers full screen through the standard role', () => {
    const view = template.find((item) => item.label === '视图')
    expect(view).toBeDefined()
    const submenu = view?.submenu as Array<{ role?: string }>
    expect(submenu.map((item) => item.role)).toEqual(['togglefullscreen'])
  })

  it('never registers reload / devtools accelerators that keyboardShortcuts.ts already handles', () => {
    const serialised = JSON.stringify(template)
    expect(topLevelRoles).not.toContain('viewMenu')
    for (const role of ['reload', 'forceReload', 'toggleDevTools']) {
      expect(serialised).not.toContain(`"${role}"`)
    }
  })

  it('is plain data: JSON round-trips without losing anything', () => {
    expect(JSON.parse(JSON.stringify(template))).toEqual(template)
  })
})

describe('installMacApplicationMenu', () => {
  it('builds the template into a menu and installs exactly that menu', () => {
    const built = { id: 'built-menu' }
    const buildFromTemplate = vi.fn(() => built)
    const setApplicationMenu = vi.fn()

    installMacApplicationMenu({
      buildFromTemplate,
      setApplicationMenu,
    } as never)

    expect(buildFromTemplate).toHaveBeenCalledTimes(1)
    expect(buildFromTemplate).toHaveBeenCalledWith(buildMacAppMenuTemplate())
    expect(setApplicationMenu).toHaveBeenCalledTimes(1)
    expect(setApplicationMenu).toHaveBeenCalledWith(built)
  })

  it('never installs a null (empty) menu', () => {
    const setApplicationMenu = vi.fn()
    installMacApplicationMenu({
      buildFromTemplate: () => ({}),
      setApplicationMenu,
    } as never)
    expect(setApplicationMenu).not.toHaveBeenCalledWith(null)
  })
})
