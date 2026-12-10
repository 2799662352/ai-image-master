// apihk 的 2.5(dreamina-seedance-2-5)在卡片上的样片 / 成片 / 输出封装入口。
//
// 与火山 2.5 的差别(都由能力表驱动,界面不写死模型名):
//   - 样片开关两个钱包都能用;
//   - 样片成功后的成片按钮同样是「1080P / 4K」,没有 720P(上游对 720p 成片报错);
//   - 输出封装(mp4 / mov)只有这一行有。

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetWorkbenchStoreForTest,
  useVideoWorkbenchStore,
} from '../../../features/video-workbench/store'
import { resetWorkbenchDbForTest } from '../../../features/video-workbench/WorkbenchDb'
import { useQuotaStore } from '../../../stores/useQuotaStore'
import { useToastStore } from '../../../stores/useToastStore'
import { WorkbenchCard } from '../WorkbenchCard'

const S = () => useVideoWorkbenchStore.getState()

function mockApi() {
  const submit = vi.fn(async () => ({ success: true, taskId: 'task_final' }))
  ;(window as any).electronAPI = {
    videoWorkbench: { submit, reconcile: vi.fn(async () => []), repersist: vi.fn() },
  }
  return { submit }
}

function addCard(patch: Record<string, unknown>): string {
  const [id] = S().addCards([{ prompt: '一只橘猫', ...patch } as never])
  return id
}

function makeSucceededDraft(id: string, billing: 'platform' | 'own-key'): void {
  useVideoWorkbenchStore.setState((s) => ({
    cards: s.cards.map((c) =>
      c.id === id
        ? { ...c, draft: true, draftRun: true, status: 'succeeded' as const, taskId: 'task_draft', billing, startedAt: Date.now() - 1000 }
        : c,
    ),
  }))
}

function renderCard(id: string) {
  const card = S().cards.find((c) => c.id === id)!
  return render(<WorkbenchCard card={card} index={0} onDragStateChange={() => {}} />)
}

beforeEach(() => {
  resetWorkbenchStoreForTest()
  resetWorkbenchDbForTest()
  delete (window as any).electronAPI
  useQuotaStore.setState({ billingSource: 'platform' })
  useToastStore.getState().clearAll()
})

afterEach(() => {
  cleanup()
})

describe('样片出成片的按钮', () => {
  // 🧬 变异点:把 apihk 2.5 的成片档位改回含 720p 或去掉 4k,这条必红。
  it('apihk 2.5:有 1080P / 4K,没有 720P(与火山 2.5 一致)', () => {
    mockApi()
    const id = addCard({ model: 'dreamina-seedance-2-5' })
    makeSucceededDraft(id, 'platform')
    renderCard(id)
    expect(screen.queryByTestId('vw-draft-finalize-720')).toBeNull()
    expect(screen.getByTestId('vw-draft-finalize')).toBeTruthy()
    expect(screen.getByTestId('vw-draft-finalize-4k')).toBeTruthy()
  })

  it('火山 2.5:有 1080P / 4K,没有 720P(与以前完全一样)', () => {
    mockApi()
    const id = addCard({ model: '2.5' })
    makeSucceededDraft(id, 'platform')
    renderCard(id)
    expect(screen.queryByTestId('vw-draft-finalize-720')).toBeNull()
    expect(screen.getByTestId('vw-draft-finalize')).toBeTruthy()
    expect(screen.getByTestId('vw-draft-finalize-4k')).toBeTruthy()
  })

  it('点「生成 1080P 成片」:提交 1080p 的成片,用的是出样片的那个钱包(自填 Key)', async () => {
    const { submit } = mockApi()
    useQuotaStore.setState({ billingSource: 'own-key' })
    const id = addCard({ model: 'dreamina-seedance-2-5' })
    makeSucceededDraft(id, 'own-key')
    renderCard(id)
    await act(async () => {
      fireEvent.click(screen.getByTestId('vw-draft-finalize'))
    })
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    expect((submit.mock.calls[0] as any[])[0]).toMatchObject({
      model: 'dreamina-seedance-2-5',
      fromDraftTaskId: 'task_draft',
      resolution: '1080p',
      finalResolution: '1080p',
      billing: 'own-key',
    })
  })

  it('点「生成 1080P 成片」:平台余额下缺省 1080p', async () => {
    const { submit } = mockApi()
    const id = addCard({ model: 'dreamina-seedance-2-5' })
    makeSucceededDraft(id, 'platform')
    renderCard(id)
    await act(async () => {
      fireEvent.click(screen.getByTestId('vw-draft-finalize'))
    })
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    expect((submit.mock.calls[0] as any[])[0]).toMatchObject({ resolution: '1080p', billing: 'platform' })
  })

  it('点「生成 4K 成片」:弹出二次确认,未确认前不提交', async () => {
    const { submit } = mockApi()
    useQuotaStore.setState({ billingSource: 'own-key' })
    const id = addCard({ model: 'dreamina-seedance-2-5' })
    makeSucceededDraft(id, 'own-key')
    renderCard(id)
    await act(async () => {
      fireEvent.click(screen.getByTestId('vw-draft-finalize-4k'))
    })
    expect(submit).not.toHaveBeenCalled()
  })

  it('样片是自填 Key 出的、现在切到平台余额:1080P / 4K 两个成片按钮都置灰,提示同一个计费池', () => {
    mockApi()
    useQuotaStore.setState({ billingSource: 'platform' })
    const id = addCard({ model: 'dreamina-seedance-2-5' })
    makeSucceededDraft(id, 'own-key')
    renderCard(id)
    for (const testId of ['vw-draft-finalize', 'vw-draft-finalize-4k']) {
      const btn = screen.getByTestId(testId) as HTMLButtonElement
      expect(btn.disabled, testId).toBe(true)
      expect(btn.title, testId).toContain('同一个计费池')
    }
  })
})

describe('样片开关', () => {
  it('apihk 2.5 在自填 Key 下可勾选;火山 2.5 在自填 Key 下置灰', () => {
    mockApi()
    useQuotaStore.setState({ billingSource: 'own-key' })
    const apihk = addCard({ model: 'dreamina-seedance-2-5' })
    const view = renderCard(apihk)
    expect((screen.getByTestId('vw-draft-toggle') as HTMLInputElement).disabled).toBe(false)
    view.unmount()

    const volcano = addCard({ model: '2.5' })
    renderCard(volcano)
    expect((screen.getByTestId('vw-draft-toggle') as HTMLInputElement).disabled).toBe(true)
  })

  it('2.0 系 / Flash 没有样片开关', () => {
    mockApi()
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-5-flash']) {
      const id = addCard({ model })
      const view = renderCard(id)
      expect(screen.queryByTestId('vw-draft-toggle'), model).toBeNull()
      view.unmount()
    }
  })
})

describe('输出封装(mp4 / mov)', () => {
  it('只有 apihk 的 2.5 有这个下拉;2.0 / Flash / 火山 2.5 都没有', () => {
    mockApi()
    const apihk = addCard({ model: 'dreamina-seedance-2-5' })
    const view = renderCard(apihk)
    const select = screen.getByTestId('vw-output-format') as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['mp4', 'mov'])
    expect(select.value).toBe('mp4')
    view.unmount()

    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-5-flash', '2.5', 'cn-seedance-2.5']) {
      const id = addCard({ model })
      const v = renderCard(id)
      expect(screen.queryByTestId('vw-output-format'), model).toBeNull()
      v.unmount()
    }
  })

  it('选 mov 写进卡片;选回 mp4 清掉(缺省就是 mp4)', () => {
    mockApi()
    const id = addCard({ model: 'dreamina-seedance-2-5' })
    renderCard(id)
    const select = screen.getByTestId('vw-output-format') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'mov' } })
    expect(S().cards.find((c) => c.id === id)!.outputFormat).toBe('mov')
    fireEvent.change(select, { target: { value: 'mp4' } })
    expect(S().cards.find((c) => c.id === id)!.outputFormat).toBeUndefined()
  })

  it('开着样片时置灰并显示 mp4(样片只是 480p 预览)', () => {
    mockApi()
    const id = addCard({ model: 'dreamina-seedance-2-5', draft: true, outputFormat: 'mov' })
    renderCard(id)
    const select = screen.getByTestId('vw-output-format') as HTMLSelectElement
    expect(select.disabled).toBe(true)
    expect(select.value).toBe('mp4')
  })
})
