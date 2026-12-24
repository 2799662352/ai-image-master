// src/renderer/src/features/tab-manager/TabManager.ts
/**
 * 标签页管理器
 * 处理标签页切换、URL hash 路由和页面生命周期
 */

export interface PageModule {
  onActivate?: () => void
  onDeactivate?: () => void
  loadPanel?: () => void
  [key: string]: any
}

export interface TabManagerConfig {
  defaultTab?: string
  validTabs?: string[]
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void
}

export type TabChangeCallback = (tabName: string, previousTab: string) => void

export class TabManager {
  private currentTab: string
  private pages: Record<string, PageModule> = {}
  private validTabs: string[]
  private config: TabManagerConfig
  private tabChangeCallbacks: TabChangeCallback[] = []

  // v4.3.9 修复快速点击闪屏:
  // - switchGeneration:每次 switchTab 自增,RAF 回调里比对,丢弃 stale 闭包
  // - pendingRafIds:取消正在排队的 RAF,避免回调与新目标错乱
  // - reentrancyGuard:防止 onTabChange → useTabStore.subscribe → switchTab 反向同步形成回环
  private switchGeneration = 0
  private pendingRaf1: number | null = null
  private pendingRaf2: number | null = null
  private reentrancyGuard = false

  private readonly DEFAULT_VALID_TABS = [
    'generate',
    'batch',
    // 'compare' 已被 'audio'(音频生成,seed-audio-1.0)替换;ComparePage 代码暂留未注册
    'audio',
    'history',
    'videoWorkbench',
    'hy3d',
    'understand',
    'director',
    // 'storyboardSplit'(分镜切图)导航按钮已恢复,挨着 smartErase
    'storyboardSplit',
    'smartErase',
    'agentWorkspace',
    'marketplace',
    'portraitLibrary'
  ]

  constructor(config: TabManagerConfig = {}) {
    this.config = config
    this.currentTab = config.defaultTab || 'generate'
    this.validTabs = config.validTabs || this.DEFAULT_VALID_TABS
  }

  /**
   * 取消上一次 switchTab 排队中的 RAF,防止 stale 回调跑到新目标之后
   */
  private cancelPendingTransition(): void {
    if (this.pendingRaf1 !== null) {
      cancelAnimationFrame(this.pendingRaf1)
      this.pendingRaf1 = null
    }
    if (this.pendingRaf2 !== null) {
      cancelAnimationFrame(this.pendingRaf2)
      this.pendingRaf2 = null
    }
  }

  /**
   * 设置页面模块引用
   */
  setPages(pages: Record<string, PageModule>): void {
    this.pages = pages
  }

  /**
   * 初始化 hash 路由
   */
  initHashRouter(): void {
    // 监听 hash 变化
    window.addEventListener('hashchange', () => this.handleHashChange())

    // 处理初始 hash
    this.handleHashChange()
  }

  /**
   * 处理 URL hash 变化
   */
  private handleHashChange(): void {
    const hash = window.location.hash.slice(1) // 移除 # 号

    if (hash && this.validTabs.includes(hash)) {
      // 切换到指定的标签，但不更新 URL（避免循环）
      this.switchTab(hash, false)
    } else if (!hash) {
      // 如果没有 hash，默认显示第一个标签
      this.switchTab(this.config.defaultTab || 'generate', false)
    }
  }

  /**
   * 切换标签页
   *
   * v4.3.9 修复:用户快速连续点击不同 tab 时,旧实现里 onTabChange 回调在两层 RAF
   * 后才触发,闭包里 newTab 是 stale 的;再加上 ServiceBridge 双向同步
   * (tabManager.onTabChange ↔ useTabStore.subscribe),stale 回调会把 useTabStore
   * 反推回旧 tab,导致 ~16ms 的旧页面内容闪现。
   *
   * 修复策略:
   *  1. onTabChange 回调改为同步触发(与 updateTabUI 原子),让 React mount/unmount
   *     的可见性切换跟 panel.hidden 切换在同一帧完成,既消除闪屏也消除空帧。
   *  2. 仅保留 deactivatePage/activatePage 在 RAF 里(它们可能跑重活)。
   *  3. 用 generation counter + cancelAnimationFrame 取消上一轮排队中的 RAF,
   *     避免 stale 闭包跑过头。
   *  4. reentrancyGuard 兜底:任何 onTabChange 回调里如果有人又调 switchTab,
   *     直接吞掉,杜绝反向同步循环。
   */
  switchTab(tabName: string, updateUrl = true): void {
    // 验证标签名
    if (!this.validTabs.includes(tabName)) {
      console.warn(`无效的标签名: ${tabName}`)
      return
    }

    // 检查目标面板是否存在
    const targetPanel = document.getElementById(`${tabName}Panel`)
    if (!targetPanel) {
      console.warn(`面板 ${tabName}Panel 不存在，无法切换`)
      this.config.showToast?.(`功能 ${tabName} 暂不可用`, 'error')
      return
    }

    // 重入保护:onTabChange 回调里如果反向调回 switchTab,直接吞掉,
    // 让最外层的那次 switchTab 决定最终状态,而不是在回调里再 fork 一次。
    if (this.reentrancyGuard) {
      return
    }

    // 保存之前的标签名
    const previousTab = this.currentTab

    // 如果切换到相同的标签，不执行任何操作
    if (previousTab === tabName) {
      return
    }

    // 取消上一次 switchTab 还在排队的 RAF(它们的闭包已经 stale)
    this.cancelPendingTransition()

    // 1. 立即更新 UI(用户感知响应)
    this.updateTabUI(tabName)

    // 更新当前标签
    this.currentTab = tabName

    // 更新 URL hash(仅当需要时)
    if (updateUrl) {
      window.history.pushState(null, '', `#${tabName}`)
    }

    // 2. 同步触发 onTabChange 回调
    //    React 的 mount/unmount 走这条路,必须跟 updateTabUI 在同一帧完成,
    //    否则 panel.hidden 已经切了但 react-root.display 还没切,会出现
    //    空白闪屏或旧内容闪现。
    this.reentrancyGuard = true
    try {
      this.tabChangeCallbacks.forEach(callback => {
        try {
          callback(tabName, previousTab)
        } catch (error) {
          console.error('Tab change callback error:', error)
        }
      })
    } finally {
      this.reentrancyGuard = false
    }

    // 3. 仅 deactivatePage / activatePage 走 RAF,这俩可能跑重活(数据加载等)
    const generation = ++this.switchGeneration
    this.pendingRaf1 = requestAnimationFrame(() => {
      this.pendingRaf1 = null
      // stale guard:用户在这一帧之前又点了别的 tab,放弃本次执行
      if (generation !== this.switchGeneration) return

      this.deactivatePage(previousTab)

      this.pendingRaf2 = requestAnimationFrame(() => {
        this.pendingRaf2 = null
        if (generation !== this.switchGeneration) return

        this.activatePage(tabName)
      })
    })
  }

  /**
   * 更新标签 UI
   */
  private updateTabUI(tabName: string): void {
    // 清除顶层标签与辅助功能下拉项的激活态
    document.querySelectorAll('.tab-btn[data-tab], .aux-menu-item[data-tab]').forEach(btn => {
      const element = btn as HTMLElement
      element.classList.remove('active')
      if (element.dataset.tab === tabName) {
        element.classList.add('active')
      }
    })

    // 若目标页签收拢在「辅助功能」下拉菜单内，同步点亮触发按钮并显示当前子功能名
    const auxTrigger = document.querySelector<HTMLElement>('[data-aux-trigger="true"]')
    if (auxTrigger) {
      const activeAuxItem = document.querySelector<HTMLElement>(`.aux-menu-item[data-tab="${tabName}"]`)
      const labelEl = auxTrigger.querySelector<HTMLElement>('[data-aux-label="true"]')
      const mobileLabelEl = auxTrigger.querySelector<HTMLElement>('[data-aux-mobile-label="true"]')
      const iconEl = auxTrigger.querySelector<HTMLElement>('[data-aux-icon="true"]')

      if (activeAuxItem) {
        auxTrigger.classList.add('active')
        const shortLabel = activeAuxItem.dataset.auxShort || activeAuxItem.textContent?.trim() || '辅助功能'
        const iconClass = activeAuxItem.dataset.auxIconClass || 'fas fa-th-large'
        if (labelEl) labelEl.textContent = shortLabel
        if (mobileLabelEl) mobileLabelEl.textContent = shortLabel
        if (iconEl) iconEl.className = `${iconClass} text-sm`
      } else {
        auxTrigger.classList.remove('active')
        if (labelEl) labelEl.textContent = '辅助功能'
        if (mobileLabelEl) mobileLabelEl.textContent = '辅助'
        if (iconEl) iconEl.className = 'fas fa-th-large text-sm'
      }
    }

    // 切换任何标签时自动收起辅助功能下拉菜单
    this.closeAuxDropdown()

    // 隐藏所有面板
    document.querySelectorAll('.tab-panel').forEach(panel => {
      panel.classList.add('hidden')
    })

    // 显示目标面板
    const targetPanel = document.getElementById(`${tabName}Panel`)
    if (targetPanel) {
      targetPanel.classList.remove('hidden')
    }
  }

  private closeAuxDropdown(): void {
    const dropdown = document.getElementById('auxToolsDropdown')
    const trigger = document.querySelector<HTMLElement>('[data-aux-trigger="true"]')
    if (dropdown) dropdown.classList.add('hidden')
    if (trigger) {
      trigger.setAttribute('aria-expanded', 'false')
      trigger.classList.remove('is-open')
    }
  }

  private positionAuxDropdown(): void {
    const dropdown = document.getElementById('auxToolsDropdown')
    const trigger = document.querySelector<HTMLElement>('[data-aux-trigger="true"]')
    const strip = trigger?.closest<HTMLElement>('.tab-strip')
    if (!dropdown || !trigger || !strip) return

    const stripRect = strip.getBoundingClientRect()
    const triggerRect = trigger.getBoundingClientRect()
    const menuWidth = dropdown.offsetWidth || 260
    const rawLeft = triggerRect.left - stripRect.left
    const maxLeft = Math.max(0, stripRect.width - menuWidth)
    const clampedLeft = Math.min(Math.max(0, rawLeft), maxLeft)
    dropdown.style.left = `${Math.round(clampedLeft)}px`
  }

  /**
   * 失活页面
   */
  private deactivatePage(tabName: string): void {
    const page = this.pages[tabName]
    if (page && typeof page.onDeactivate === 'function') {
      console.log(`🔄 失活页面: ${tabName}`)
      try {
        page.onDeactivate()
      } catch (error) {
        console.error(`页面 ${tabName} 失活失败:`, error)
      }
    }
  }

  /**
   * 激活页面
   */
  private static readonly REACT_MANAGED_TABS = new Set(['agentWorkspace', 'director', 'videoWorkbench', 'hy3d'])

  private activatePage(tabName: string): void {
    const page = this.pages[tabName]
    if (page && typeof page.onActivate === 'function') {
      console.log(`🔄 激活页面: ${tabName}`)
      try {
        page.onActivate()
      } catch (error) {
        console.error(`页面 ${tabName} 激活失败:`, error)
      }
    } else if (!TabManager.REACT_MANAGED_TABS.has(tabName)) {
      console.warn(`⚠️ 页面 ${tabName} 未找到或未完全初始化`)
    }
  }

  /**
   * 获取当前标签名
   */
  getCurrentTab(): string {
    return this.currentTab
  }

  /**
   * 检查是否是当前标签
   */
  isCurrentTab(tabName: string): boolean {
    return this.currentTab === tabName
  }

  /**
   * 获取有效标签列表
   */
  getValidTabs(): string[] {
    return [...this.validTabs]
  }

  /**
   * 添加标签切换回调
   */
  onTabChange(callback: TabChangeCallback): () => void {
    this.tabChangeCallbacks.push(callback)

    // 返回取消订阅函数
    return () => {
      const index = this.tabChangeCallbacks.indexOf(callback)
      if (index > -1) {
        this.tabChangeCallbacks.splice(index, 1)
      }
    }
  }

  private auxOutsideClickHandler: ((e: MouseEvent) => void) | null = null
  private auxKeydownHandler: ((e: KeyboardEvent) => void) | null = null
  private auxResizeHandler: (() => void) | null = null

  /**
   * 绑定标签按钮点击事件（含「辅助功能」下拉菜单）
   */
  bindTabButtons(): void {
    document.querySelectorAll('.tab-btn[data-tab]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const target = e.currentTarget as HTMLElement
        const tabName = target.dataset.tab

        if (tabName) {
          this.switchTab(tabName, true)
        } else {
          console.warn('按钮缺少 data-tab 属性:', target)
        }
      })
    })

    const auxTrigger = document.querySelector<HTMLElement>('[data-aux-trigger="true"]')
    const auxDropdown = document.getElementById('auxToolsDropdown')
    if (auxTrigger && auxDropdown) {
      auxTrigger.addEventListener('click', (e) => {
        e.stopPropagation()
        const willOpen = auxDropdown.classList.contains('hidden')
        if (willOpen) {
          auxDropdown.classList.remove('hidden')
          auxTrigger.setAttribute('aria-expanded', 'true')
          auxTrigger.classList.add('is-open')
          this.positionAuxDropdown()
        } else {
          this.closeAuxDropdown()
        }
      })

      auxDropdown.querySelectorAll<HTMLElement>('.aux-menu-item[data-tab]').forEach(item => {
        item.addEventListener('click', (e) => {
          e.stopPropagation()
          const tabName = (e.currentTarget as HTMLElement).dataset.tab
          if (tabName) {
            this.switchTab(tabName, true)
          }
          this.closeAuxDropdown()
        })
      })

      this.auxOutsideClickHandler = (e: MouseEvent) => {
        const target = e.target as Node | null
        if (!target) return
        if (!auxTrigger.contains(target) && !auxDropdown.contains(target)) {
          this.closeAuxDropdown()
        }
      }
      this.auxKeydownHandler = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          this.closeAuxDropdown()
        }
      }
      this.auxResizeHandler = () => {
        if (!auxDropdown.classList.contains('hidden')) {
          this.positionAuxDropdown()
        }
      }

      document.addEventListener('click', this.auxOutsideClickHandler)
      document.addEventListener('keydown', this.auxKeydownHandler)
      window.addEventListener('resize', this.auxResizeHandler)
      const scroller = auxTrigger.closest('.tab-strip-scroller')
      scroller?.addEventListener('scroll', this.auxResizeHandler, { passive: true })
    }
  }

  /**
   * 销毁实例
   */
  destroy(): void {
    this.cancelPendingTransition()
    if (this.auxOutsideClickHandler) {
      document.removeEventListener('click', this.auxOutsideClickHandler)
      this.auxOutsideClickHandler = null
    }
    if (this.auxKeydownHandler) {
      document.removeEventListener('keydown', this.auxKeydownHandler)
      this.auxKeydownHandler = null
    }
    if (this.auxResizeHandler) {
      window.removeEventListener('resize', this.auxResizeHandler)
      this.auxResizeHandler = null
    }
    this.tabChangeCallbacks = []
    this.pages = {}
  }
}

// 单例实例
let tabManagerInstance: TabManager | null = null

/**
 * 获取 TabManager 单例
 */
export function getTabManager(config?: TabManagerConfig): TabManager {
  if (!tabManagerInstance) {
    tabManagerInstance = new TabManager(config)
  }
  return tabManagerInstance
}

/**
 * 创建新的 TabManager 实例
 */
export function createTabManager(config?: TabManagerConfig): TabManager {
  return new TabManager(config)
}
