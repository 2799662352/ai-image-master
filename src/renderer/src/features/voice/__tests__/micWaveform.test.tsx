import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MicWaveform } from '../MicWaveform'
import { micRms } from '../realtime/pcm'
import { DEFAULT_VOICE_SETTINGS, loadVoiceSettings, useVoiceStore } from '../voiceStore'

describe('mic level', () => {
  it('maps silence to 0 and a loud chunk toward 1', () => {
    expect(micRms(new Float32Array(16))).toBe(0)
    const loud = new Float32Array(16).fill(0.2)
    expect(micRms(loud)).toBe(1)
  })
})

describe('MicWaveform', () => {
  afterEach(() => {
    cleanup()
    useVoiceStore.setState({ inputLevels: [], listeningSince: null, commitPending: null })
  })

  it('right-aligns microphone levels and shows elapsed minutes and seconds', () => {
    useVoiceStore.setState({
      inputLevels: [0.2, 0.8],
      listeningSince: Date.now() - 61_200,
    })
    render(<MicWaveform />)
    const waveform = screen.getByTestId('mic-waveform')
    expect(waveform.querySelector('svg')?.getAttribute('preserveAspectRatio')).toBe('xMaxYMid slice')
    const heights = waveform.querySelector('path')!.getAttribute('d')!.split('M').slice(-2)
      .map((bar) => Number(bar.split('v')[1]))
    expect(heights[1]).toBeGreaterThan(heights[0])
    expect(screen.getByRole('timer').textContent).toBe('1:01')
  })

  it('shows a countdown next to the waveform before auto-send', () => {
    useVoiceStore.setState({ commitPending: { since: Date.now(), delayMs: 4_000 } })
    render(<MicWaveform />)
    expect(screen.getByTestId('mic-waveform').textContent).toContain('4秒后发送')
  })
})

describe('voice settings revision', () => {
  afterEach(() => {
    localStorage.removeItem('catimation.voice.settings.v1')
    localStorage.removeItem('catimation.voice.settings.revision')
  })

  it('raises a stored 2 second default to 1 minute once', () => {
    localStorage.setItem(
      'catimation.voice.settings.v1',
      JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, sendDelayMs: 2000 }),
    )
    localStorage.removeItem('catimation.voice.settings.revision')
    expect(loadVoiceSettings().sendDelayMs).toBe(60_000)
    localStorage.setItem(
      'catimation.voice.settings.v1',
      JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, sendDelayMs: 2000 }),
    )
    expect(loadVoiceSettings().sendDelayMs).toBe(2000)
  })

  it('keeps an explicit 4 second choice', () => {
    localStorage.setItem(
      'catimation.voice.settings.v1',
      JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, sendDelayMs: 4000 }),
    )
    localStorage.removeItem('catimation.voice.settings.revision')
    expect(loadVoiceSettings().sendDelayMs).toBe(4000)
  })
})
