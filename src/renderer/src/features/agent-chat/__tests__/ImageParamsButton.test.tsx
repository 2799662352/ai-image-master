import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImageParamsButton } from '../ImageParamsButton'
import { CodexImageParamsSection } from '../ImageParamFields'
import {
  IMAGE_PARAM_PREFS_STORAGE_KEY,
  applyImageParamDefaults,
  useImageParamPrefsStore,
} from '../imageParamPrefs'
import { useAgentChatStore } from '../store'

const QWEN = 'qwen-image-3.5'

function setDefaults(values: Record<string, unknown>): void {
  localStorage.setItem(IMAGE_PARAM_PREFS_STORAGE_KEY, JSON.stringify(values))
  useImageParamPrefsStore.getState().reload()
}

const apply = (over: Partial<Parameters<typeof applyImageParamDefaults>[0]> = {}) =>
  applyImageParamDefaults({
    model: QWEN,
    modelParams: undefined,
    referenceCount: 1,
    transparentBackground: false,
    ...over,
  })

beforeEach(() => {
  localStorage.clear()
  useImageParamPrefsStore.getState().reload()
  useAgentChatStore.setState({ selectedImageChannel: QWEN })
})

afterEach(cleanup)

describe('applyImageParamDefaults', () => {
  it('fills in the user defaults and lets the agent override them', () => {
    setDefaults({ prompt_extend_mode: 'direct', enable_thinking: false })
    expect(apply()).toEqual({ prompt_extend_mode: 'direct', enable_thinking: false })
    expect(apply({ modelParams: { enable_thinking: true } })).toEqual({
      prompt_extend_mode: 'direct',
      enable_thinking: true,
    })
  })

  it('skips consistent_edit without references or with a transparent background', () => {
    setDefaults({ consistent_edit: true })
    expect(apply()).toEqual({ consistent_edit: true })
    expect(apply({ referenceCount: 0 })).toBeUndefined()
    expect(apply({ transparentBackground: true })).toBeUndefined()
    // agent 自己传的不动,照常交给 ApiService 校验。
    expect(apply({ referenceCount: 0, modelParams: { consistent_edit: true } })).toEqual({ consistent_edit: true })
  })

  it('leaves other channels alone', () => {
    setDefaults({ enable_thinking: false })
    expect(apply({ model: 'wan2.7-image-pro' })).toBeUndefined()
  })

  it('drops invalid, unknown and default values read from storage', () => {
    setDefaults({ prompt_extend_mode: 'nope', enable_thinking: true, other: 1, consistent_edit: true })
    expect(useImageParamPrefsStore.getState().values).toEqual({ consistent_edit: true })
  })
})

describe('ImageParamsButton', () => {
  it('keeps saved prefs after switching away from 千问 3.5 and back', () => {
    render(<ImageParamsButton />)
    fireEvent.click(screen.getByRole('button', { name: '出图参数' }))
    fireEvent.change(screen.getByTestId('model-param-enable_thinking'), { target: { value: 'false' } })

    act(() => useAgentChatStore.setState({ selectedImageChannel: 'wan2.7-image-pro' }))
    expect(screen.queryByRole('button', { name: /出图参数/ })).toBeNull()
    expect(localStorage.getItem(IMAGE_PARAM_PREFS_STORAGE_KEY)).toBe('{"enable_thinking":false}')

    useImageParamPrefsStore.setState({ values: {} })
    useImageParamPrefsStore.getState().reload()
    act(() => useAgentChatStore.setState({ selectedImageChannel: QWEN }))
    expect(useImageParamPrefsStore.getState().values).toEqual({ enable_thinking: false })
    expect(screen.getByRole('button', { name: '出图参数（已设置 1 项）' })).toBeTruthy()
  })

  it('keeps saved prefs when switching conversations', () => {
    render(<ImageParamsButton />)
    fireEvent.click(screen.getByRole('button', { name: '出图参数' }))
    fireEvent.change(screen.getByTestId('model-param-prompt_extend_mode'), { target: { value: 'direct' } })

    act(() => useAgentChatStore.setState({ threadId: 'thread-other', messages: [] }))
    expect(useImageParamPrefsStore.getState().values).toEqual({ prompt_extend_mode: 'direct' })
    expect(localStorage.getItem(IMAGE_PARAM_PREFS_STORAGE_KEY)).toBe('{"prompt_extend_mode":"direct"}')
    expect(screen.getByRole('button', { name: '出图参数（已设置 1 项）' })).toBeTruthy()
  })

  it('only shows for 千问 Image 3.5', () => {
    useAgentChatStore.setState({ selectedImageChannel: 'wan2.7-image-pro' })
    render(<ImageParamsButton />)
    expect(screen.queryByRole('button', { name: '出图参数' })).toBeNull()

    act(() => useAgentChatStore.setState({ selectedImageChannel: QWEN }))
    expect(screen.getByRole('button', { name: '出图参数' })).toBeTruthy()
  })

  it('opens outside the composer, saves what the user picks and resets', () => {
    const { container } = render(<ImageParamsButton />)
    fireEvent.click(screen.getByRole('button', { name: '出图参数' }))

    const dialog = screen.getByRole('dialog', { name: '出图参数' })
    expect(container.contains(dialog)).toBe(false)
    expect(screen.getByRole('combobox', { name: '连续编辑' })).toBeTruthy()

    fireEvent.change(screen.getByTestId('model-param-enable_thinking'), { target: { value: 'false' } })
    expect(useImageParamPrefsStore.getState().values).toEqual({ enable_thinking: false })
    expect(localStorage.getItem(IMAGE_PARAM_PREFS_STORAGE_KEY)).toBe('{"enable_thinking":false}')

    fireEvent.mouseDown(dialog)
    expect(screen.queryByRole('dialog')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '恢复默认' }))
    expect(useImageParamPrefsStore.getState().values).toEqual({})

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lets Codex settings turn on 连续编辑 and keeps that preference', () => {
    render(<CodexImageParamsSection />)
    fireEvent.change(screen.getByTestId('codex-settings-param-consistent_edit'), { target: { value: 'true' } })
    expect(useImageParamPrefsStore.getState().values).toEqual({ consistent_edit: true })
    expect(localStorage.getItem(IMAGE_PARAM_PREFS_STORAGE_KEY)).toBe('{"consistent_edit":true}')
  })
})
