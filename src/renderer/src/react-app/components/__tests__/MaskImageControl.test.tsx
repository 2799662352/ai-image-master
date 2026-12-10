import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MaskImageControl } from '../MaskImageControl'

afterEach(() => {
  cleanup()
})

describe('MaskImageControl', () => {
  it('does not render for models outside MASK_INPAINT_MODELS', () => {
    const { container } = render(
      <MaskImageControl modelKey="gemini-nano-banana-2.1" maskImage={null} onChange={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders for gemini-nano-banana-3 and disables paint button until a reference image exists', () => {
    render(
      <MaskImageControl modelKey="gemini-nano-banana-3" maskImage={null} onChange={vi.fn()} />,
    )
    expect(screen.getByTestId('mask-image-control')).toBeTruthy()
    expect((screen.getByTestId('mask-paint-open') as HTMLButtonElement).disabled).toBe(true)
  })

  it('opens the paint modal when a base reference image is provided', () => {
    render(
      <MaskImageControl
        modelKey="gemini-nano-banana-3"
        baseImageUrl="data:image/png;base64,BASE"
        maskImage={null}
        onChange={vi.fn()}
      />,
    )
    const btn = screen.getByTestId('mask-paint-open') as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    expect(screen.getByTestId('mask-paint-modal')).toBeTruthy()
  })

  it('rejects non-PNG uploads via onError and clears an attached mask', () => {
    const onChange = vi.fn()
    const onError = vi.fn()
    render(
      <MaskImageControl
        modelKey="gemini-nano-banana-3"
        baseImageUrl="data:image/png;base64,BASE"
        maskImage="data:image/png;base64,EXISTING"
        onChange={onChange}
        onError={onError}
      />,
    )

    const input = screen.getByTestId('mask-upload-input') as HTMLInputElement
    const jpg = new File(['bad'], 'mask.jpg', { type: 'image/jpeg' })
    fireEvent.change(input, { target: { files: [jpg] } })
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/PNG/))

    fireEvent.click(screen.getByTestId('mask-image-clear'))
    expect(onChange).toHaveBeenCalledWith(null)
  })
})
