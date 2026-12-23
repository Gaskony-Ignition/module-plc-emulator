import { describe, it, expect, vi, afterEach } from 'vitest'
import { apiGet, apiPost } from './apiClient'
import { mockGateway, callsTo, headersOf, jsonResponse, devicesPayload } from '../test/gatewayMock'

describe('apiClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('apiPost sends JSON with the X-Requested-With header the gateway CSRF check requires', async () => {
    const fetchMock = mockGateway({
      '/device/Line1_PLC/simulation/all': { success: true, enabled: true, simulatedTagCount: 120, skippedReadOnly: 0 },
    })
    const data = await apiPost('/data/logixemulator/device/Line1_PLC/simulation/all', { enabled: true })

    expect(data).toMatchObject({ success: true, simulatedTagCount: 120 })
    const [[, init]] = callsTo(fetchMock, '/simulation/all')
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('same-origin')
    expect(headersOf(init)).toEqual({ 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' })
    expect(JSON.parse(String(init?.body))).toEqual({ enabled: true })
  })

  it('apiGet returns the parsed body and rejects on HTTP errors', async () => {
    mockGateway({
      '/devices': devicesPayload,
      '/system/stats': () => jsonResponse({ success: false, error: 'Rate limit exceeded' }, 429),
    })
    await expect(apiGet('/data/logixemulator/devices')).resolves.toEqual(devicesPayload)
    await expect(apiGet('/data/logixemulator/system/stats')).rejects.toThrow('Rate limit exceeded')
  })

  it('keeps the gateway\'s own error text and says what to do for 401, 403 and unexplained failures', async () => {
    mockGateway({
      '/a': () => jsonResponse({ success: false, error: 'Simulation is disabled for this device.' }, 409),
      '/b': () => jsonResponse({ error: 'Forbidden — the Administrator role is required' }, 403),
      '/c': () => jsonResponse({}, 401),
      '/d': () => jsonResponse({}, 500),
    })
    await expect(apiGet('/data/logixemulator/a')).rejects.toThrow('Simulation is disabled for this device.')
    await expect(apiGet('/data/logixemulator/b')).rejects.toThrow(/Administrator role is required.*Sign in as a gateway Administrator/)
    await expect(apiGet('/data/logixemulator/c')).rejects.toThrow(/Log in to the Gateway again/)
    await expect(apiGet('/data/logixemulator/d')).rejects.toThrow(/HTTP 500 without saying why.*Diagnostics > Logs/)
  })

  it('says the gateway could not be reached when the request itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(apiGet('/data/logixemulator/devices')).rejects.toThrow(/Could not reach the gateway/)
  })

  it('on 429 shows the gateway\'s sentence, or Retry-After as minutes when it gave none', async () => {
    mockGateway({
      '/a': () => jsonResponse({ error: 'Rate limit exceeded: the user limit of 600 requests an hour for this kind of call was reached. Try again in 90 seconds.' }, 429),
      '/b': () => new Response('{}', { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '130' } }),
    })
    await expect(apiGet('/data/logixemulator/a')).rejects.toThrow(/Try again in 90 seconds/)
    await expect(apiGet('/data/logixemulator/b')).rejects.toThrow(/Try again in 3 minute\(s\)/)
  })
})
