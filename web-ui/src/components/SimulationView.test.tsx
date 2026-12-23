import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import SimulationView from './SimulationView'
import { mockGateway, defaultRoutes, callsTo, headersOf, jsonResponse } from '../test/gatewayMock'

/** Issue #12: simulation on in config, but the program file failed to parse, so nothing simulates. */
const brokenDevice = {
  name: 'Broken_PLC',
  status: "Error: Rockwell L5K parser failed to parse file 'Broken_PLC.L5K'. Check gateway logs for details.",
  enabled: true,
  fileName: '',
  parserType: 'Rockwell L5K (Allen-Bradley)',
  simulationEnabled: true,
  simulating: false,
}

describe('SimulationView', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the empty message when no devices are configured', async () => {
    mockGateway({ ...defaultRoutes(), '/devices': { success: true, devices: [], count: 0 } })
    render(<SimulationView />)

    expect(await screen.findByText('No devices configured')).toBeInTheDocument()
  })

  it('does not count a device whose file failed to parse in Simulation Active (#12)', async () => {
    const routes = defaultRoutes()
    const list = routes['/devices'] as { devices: unknown[] }
    mockGateway({ ...routes, '/devices': { ...list, devices: [...list.devices, brokenDevice], count: 3 } })
    render(<SimulationView />)

    await screen.findByText('Broken_PLC')
    const value = screen.getByText('Simulation Active').nextElementSibling?.textContent
    expect(value).toBe('1')
  })

  it('shows the load error when /devices answers 500', async () => {
    mockGateway({ ...defaultRoutes(), '/devices': () => jsonResponse({ success: false }, 500) })
    render(<SimulationView />)

    expect(await screen.findByText(/Could not load the device list\. The gateway answered HTTP 500/)).toBeInTheDocument()
  })

  it('lists simulated tags for a device and Enable All POSTs {enabled: true}', async () => {
    const fetchMock = mockGateway({
      ...defaultRoutes(),
      '/device/Line1_PLC/simulation/all': { success: true, enabled: true, simulatedTagCount: 120, skippedReadOnly: 0 },
    })
    render(<SimulationView />)
    expect(screen.getByText('Loading devices...')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: /^Simulation Control/ })).toBeInTheDocument()

    fireEvent.click(await screen.findByText('Line1_PLC'))
    expect(await screen.findByText('1 tag simulating')).toBeInTheDocument()
    expect(screen.getByText('Tank_Level')).toBeInTheDocument()
    expect(screen.getByText('SINE')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Enable All/ }))
    await waitFor(() => expect(callsTo(fetchMock, '/simulation/all')).toHaveLength(1))
    const [[, init]] = callsTo(fetchMock, '/simulation/all')
    expect(init?.method).toBe('POST')
    expect(headersOf(init)['X-Requested-With']).toBe('XMLHttpRequest')
    expect(JSON.parse(String(init?.body))).toEqual({ enabled: true })
  })

  it('explains that simulation is off for a device without it enabled', async () => {
    mockGateway(defaultRoutes())
    render(<SimulationView />)

    fireEvent.click(await screen.findByText('Packaging_PLC'))
    expect(
      await screen.findByText(/Simulation is switched off for this device\. Open Connections/)
    ).toBeInTheDocument()
  })
})
