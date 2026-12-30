// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import MarketplacePage from '../MarketplacePage'

const skill = (name: string) => ({ name, version: '1.0.0', description: name, size: 10 })
const plugin = (name: string) => ({ ...skill(name), skills: 1, commands: 0 })

afterEach(() => {
  cleanup()
  delete (window as { electronAPI?: unknown }).electronAPI
})

describe('MarketplacePage 3D category', () => {
  it('lists both the 3D plugins and the 3D skills', async () => {
    ;(window as { electronAPI?: unknown }).electronAPI = {
      marketplace: {
        fetchCatalog: async () => ({ ok: true, catalog: { skills: [skill('blender-skills'), skill('sd2-pe')] } }),
        listInstalled: async () => ({ ok: true, installed: [] }),
      },
      pluginMarketplace: {
        fetchCatalog: async () => ({
          ok: true,
          catalog: { plugins: [plugin('catimation-3d'), plugin('catimation-video')] },
        }),
        listInstalled: async () => ({ ok: true, installed: [] }),
      },
    }

    render(<MarketplacePage />)
    fireEvent.click(await screen.findByRole('button', { name: /3D/ }))

    expect(await screen.findByRole('heading', { name: 'catimation-3d' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'blender-skills' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'catimation-video' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'sd2-pe' })).toBeNull()
  })
})
