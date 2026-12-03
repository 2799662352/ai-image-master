/**
 * macOS 应用菜单。
 *
 * `src/main/index.ts` 在 Windows / Linux 上用 `Menu.setApplicationMenu(null)`
 * 去掉默认菜单(性能优化)。macOS 不能这样做:系统级快捷键(⌘C / ⌘V / ⌘X /
 * ⌘A / ⌘Z / ⌘Q / ⌘H / ⌘M / ⌘W)在 Electron 里是靠菜单项的 `role` 注册的,
 * 菜单一置空,输入框里连复制粘贴都不工作,也退不出应用。
 *
 * 这里只用 `role` 菜单(标签由 Electron 按系统语言本地化),且**刻意不放**
 * viewMenu / reload / toggleDevTools:刷新、开发者工具、F11 已经由
 * `keyboardShortcuts.ts` 在 `before-input-event` 里接管,再注册同一组
 * accelerator 会让一次按键触发两次(v4.2.x 的强刷闪两次就是这个病)。
 *
 * 模块只依赖 electron 的类型,测试时不需要 Electron 运行时。
 */
import type { Menu, MenuItemConstructorOptions } from 'electron'

export function buildMacAppMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: '视图',
      submenu: [{ role: 'togglefullscreen' }],
    },
    { role: 'windowMenu' },
  ]
}

export function installMacApplicationMenu(
  menu: Pick<typeof Menu, 'buildFromTemplate' | 'setApplicationMenu'>,
): void {
  menu.setApplicationMenu(menu.buildFromTemplate(buildMacAppMenuTemplate()))
}
