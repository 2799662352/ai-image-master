import { afterEach, describe, expect, it } from 'vitest'
import { createTabManager, type TabManager } from '../TabManager'

function mountAuxDom(): void {
  document.body.innerHTML = `
    <div class="tab-strip">
      <div class="tab-strip-scroller">
        <button class="tab-btn active" data-tab="generate">图片编辑</button>
        <button class="tab-btn" data-tab="videoWorkbench">生成视频</button>
        <button id="auxToolsTabBtn" class="tab-btn tab-btn--aux" data-aux-trigger="true" aria-expanded="false">
          <i class="fas fa-th-large text-sm" data-aux-icon="true"></i>
          <span data-aux-label="true">辅助功能</span>
          <span data-aux-mobile-label="true">辅助</span>
        </button>
      </div>
      <div id="auxToolsDropdown" class="aux-tools-dropdown hidden">
        <button class="aux-menu-item" data-tab="director" data-aux-short="导演模式" data-aux-icon-class="fas fa-film">导演模式</button>
        <button class="aux-menu-item" data-tab="understand" data-aux-short="图像理解" data-aux-icon-class="fas fa-eye">图像理解</button>
        <button class="aux-menu-item" data-tab="storyboardSplit" data-aux-short="分镜切图" data-aux-icon-class="fas fa-th">分镜切图</button>
        <button class="aux-menu-item" data-tab="smartErase" data-aux-short="去字幕·高清" data-aux-icon-class="fas fa-eraser">智能去字幕 / 高清</button>
      </div>
    </div>
    <div id="generatePanel" class="tab-panel"></div>
    <div id="videoWorkbenchPanel" class="tab-panel hidden"></div>
    <div id="directorPanel" class="tab-panel hidden"></div>
    <div id="understandPanel" class="tab-panel hidden"></div>
    <div id="storyboardSplitPanel" class="tab-panel hidden"></div>
    <div id="smartErasePanel" class="tab-panel hidden"></div>
  `
}

describe('TabManager auxiliary tools dropdown', () => {
  let tm: TabManager | null = null

  afterEach(() => {
    tm?.destroy()
    tm = null
    document.body.innerHTML = ''
  })

  it('opens dropdown, switches to each folded auxiliary tab, updates trigger label/icon, and resets on primary tab', () => {
    mountAuxDom()
    tm = createTabManager({ defaultTab: 'generate' })
    tm.bindTabButtons()

    const trigger = document.getElementById('auxToolsTabBtn')!
    const dropdown = document.getElementById('auxToolsDropdown')!
    const label = trigger.querySelector('[data-aux-label="true"]')!
    const icon = trigger.querySelector('[data-aux-icon="true"]')!

    // Click trigger opens dropdown
    trigger.click()
    expect(dropdown.classList.contains('hidden')).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Click "智能去字幕 / 高清" inside dropdown
    const eraseBtn = dropdown.querySelector<HTMLElement>('[data-tab="smartErase"]')!
    eraseBtn.click()

    expect(tm.getCurrentTab()).toBe('smartErase')
    expect(document.getElementById('smartErasePanel')!.classList.contains('hidden')).toBe(false)
    expect(document.getElementById('generatePanel')!.classList.contains('hidden')).toBe(true)
    expect(trigger.classList.contains('active')).toBe(true)
    expect(label.textContent).toBe('去字幕·高清')
    expect(icon.className).toContain('fa-eraser')
    expect(eraseBtn.classList.contains('active')).toBe(true)
    expect(dropdown.classList.contains('hidden')).toBe(true)

    // Programmatic switch to another aux tab updates trigger label & icon
    tm.switchTab('director', false)
    expect(label.textContent).toBe('导演模式')
    expect(icon.className).toContain('fa-film')
    expect(trigger.classList.contains('active')).toBe(true)

    // Switch back to primary tab restores "辅助功能" default state
    document.querySelector<HTMLElement>('.tab-btn[data-tab="videoWorkbench"]')!.click()
    expect(tm.getCurrentTab()).toBe('videoWorkbench')
    expect(trigger.classList.contains('active')).toBe(false)
    expect(label.textContent).toBe('辅助功能')
    expect(icon.className).toContain('fa-th-large')
  })

  it('closes dropdown on Escape and outside click', () => {
    mountAuxDom()
    tm = createTabManager({ defaultTab: 'generate' })
    tm.bindTabButtons()

    const trigger = document.getElementById('auxToolsTabBtn')!
    const dropdown = document.getElementById('auxToolsDropdown')!

    trigger.click()
    expect(dropdown.classList.contains('hidden')).toBe(false)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(dropdown.classList.contains('hidden')).toBe(true)

    trigger.click()
    expect(dropdown.classList.contains('hidden')).toBe(false)

    document.body.click()
    expect(dropdown.classList.contains('hidden')).toBe(true)
  })
})
