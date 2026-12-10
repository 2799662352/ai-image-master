import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Nb3WorkflowBar } from '../Nb3WorkflowBar'

afterEach(() => cleanup())

describe('Nb3WorkflowBar', () => {
  it('renders all 6 Google official workflow modes and switches on click', () => {
    const onSelectMode = vi.fn()
    const onThinkingLevelChange = vi.fn()

    render(
      <Nb3WorkflowBar
        activeMode="standard"
        onSelectMode={onSelectMode}
        onThinkingLevelChange={onThinkingLevelChange}
      />,
    )

    expect(screen.getByTestId('nb3-wf-standard').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('nb3-wf-transparent').getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('nb3-wf-upscale')).toBeTruthy()
    expect(screen.getByTestId('nb3-wf-multi_layer')).toBeTruthy()
    expect(screen.getByTestId('nb3-wf-svg_layering')).toBeTruthy()
    expect(screen.getByTestId('nb3-wf-mask')).toBeTruthy()

    fireEvent.click(screen.getByTestId('nb3-wf-svg_layering'))
    expect(onSelectMode).toHaveBeenCalledWith('svg_layering')
  })

  it('switches official thinking levels and offers prompt starter for multi-layer / SVG / mask', () => {
    const onThinkingLevelChange = vi.fn()
    const onApplyPromptStarter = vi.fn()

    render(
      <Nb3WorkflowBar
        activeMode="multi_layer"
        onSelectMode={vi.fn()}
        thinkingLevel="medium"
        onThinkingLevelChange={onThinkingLevelChange}
        onApplyPromptStarter={onApplyPromptStarter}
        hints={[{ level: 'warning', text: '测试警告提示' }]}
      />,
    )

    // multi_layer 推荐深度（high）思考
    expect(screen.getByTestId('nb3-thinking-high').textContent).toContain('★')
    fireEvent.click(screen.getByTestId('nb3-thinking-high'))
    expect(onThinkingLevelChange).toHaveBeenCalledWith('high')

    // 一键填入官方分层提示词骨架
    fireEvent.click(screen.getByTestId('nb3-apply-starter'))
    expect(onApplyPromptStarter).toHaveBeenCalledTimes(1)
    expect(onApplyPromptStarter.mock.calls[0][0]).toMatch(/4 个独立清晰图层/)

    // 渲染实时警告提示
    expect(screen.getByText('测试警告提示')).toBeTruthy()
  })
})
