import { useState, useEffect, useCallback, useRef } from 'react'
import {
  Zap, HardDrive, RefreshCw, Play, Square,
  AlertCircle, ChevronDown, ChevronRight
} from 'lucide-react'
import PageHeader from './PageHeader'
import { API } from '../constants/api'
import { apiGet, apiPost, messageOf } from '../utils/apiClient'
import { DeviceInfo } from '../types/device'
import { getStatusColor } from '../utils/statusColor'
import './SimulationView.css'

interface SimulatedTag {
  path: string
  pattern: string
}

interface DeviceSimState {
  simulationEngineAvailable: boolean
  simulatedTags: SimulatedTag[]
  count: number
}

function SimulationView() {
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  const [selectedDevice, setSelectedDevice] = useState<string | null>(null)
  const [simState, setSimState] = useState<DeviceSimState | null>(null)
  const [loading, setLoading] = useState(true)
  const [simLoading, setSimLoading] = useState(false)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [simError, setSimError] = useState<string | null>(null)
  const [expandedDevice, setExpandedDevice] = useState<string | null>(null)
  const timerRef = useRef<number | null>(null)

  const fetchDevices = useCallback(async () => {
    try {
      const data = await apiGet<{ devices: DeviceInfo[] }>(API.DEVICES)
      setDevices(data.devices || [])
      setError(null)
    } catch (err) {
      setError(`Could not load the device list. ${messageOf(err, '')}`)
    } finally {
      setLoading(false)
    }
  }, [])

  const fetchSimState = useCallback(async (deviceName: string) => {
    setSimLoading(true)
    setSimError(null)
    try {
      const data = await apiGet<DeviceSimState>(API.DEVICE_TAGS_SIMULATED(deviceName))
      setSimState({
        simulationEngineAvailable: data.simulationEngineAvailable || false,
        simulatedTags: data.simulatedTags || [],
        count: data.count || 0,
      })
    } catch (err) {
      setSimState(null)
      setSimError(`Could not read the simulation state of ${deviceName}. ${messageOf(err, '')}`)
    } finally {
      setSimLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchDevices()
    timerRef.current = window.setInterval(fetchDevices, 15000)
    return () => {
      if (timerRef.current !== null) clearInterval(timerRef.current)
    }
  }, [fetchDevices])

  useEffect(() => {
    if (selectedDevice) {
      fetchSimState(selectedDevice)
    } else {
      setSimState(null)
    }
  }, [selectedDevice, fetchSimState])

  const handleEnableAll = useCallback(async (deviceName: string) => {
    setActionLoading('enableAll')
    setActionError(null)
    try {
      const data = await apiPost<{ success: boolean }>(API.DEVICE_SIMULATION_ALL(deviceName), { enabled: true })
      if (data.success) {
        await fetchSimState(deviceName)
      }
    } catch (err) {
      setActionError(messageOf(err, 'Enable all: the change did not go through. Try again.'))
    } finally {
      setActionLoading(null)
    }
  }, [fetchSimState])

  const handleDisableAll = useCallback(async (deviceName: string) => {
    setActionLoading('disableAll')
    setActionError(null)
    try {
      const data = await apiPost<{ success: boolean }>(API.DEVICE_SIMULATION_ALL(deviceName), { enabled: false })
      if (data.success) {
        await fetchSimState(deviceName)
      }
    } catch (err) {
      setActionError(messageOf(err, 'Disable all: the change did not go through. Try again.'))
    } finally {
      setActionLoading(null)
    }
  }, [fetchSimState])

  const handleToggleTag = useCallback(async (deviceName: string, tagPath: string) => {
    setActionLoading(tagPath)
    setActionError(null)
    try {
      const data = await apiPost<{ success: boolean }>(API.DEVICE_TAG_SIMULATE(deviceName), { tagPath })
      if (data.success) {
        await fetchSimState(deviceName)
      }
    } catch (err) {
      setActionError(messageOf(err, 'Tag toggle: the change did not go through. Try again.'))
    } finally {
      setActionLoading(null)
    }
  }, [fetchSimState])

  const handleScopeAction = useCallback(async (deviceName: string, scope: string, enabled: boolean) => {
    setActionLoading(`scope-${scope}-${enabled}`)
    setActionError(null)
    try {
      const data = await apiPost<{ success: boolean }>(API.DEVICE_SIMULATION_SCOPE(deviceName), { scope, enabled })
      if (data.success) {
        await fetchSimState(deviceName)
      }
    } catch (err) {
      setActionError(messageOf(err, 'Scope action: the change did not go through. Try again.'))
    } finally {
      setActionLoading(null)
    }
  }, [fetchSimState])

  const simulatingDevices = devices.filter(d => d.simulating)

  if (loading) {
    return (
      <div className="simulation-view">
        <div className="sim-loading">Loading devices...</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="simulation-view">
        <div className="sim-error">
          <AlertCircle size={16} />
          <span>{error}</span>
          <button className="sim-retry-btn" onClick={fetchDevices}>Retry</button>
        </div>
      </div>
    )
  }

  return (
    <div className="simulation-view">

      {/* Header — floating gradient card */}
      <PageHeader icon={Zap} title="Simulation Control" subtitle="Manage tag simulation across devices">
        <button className="sim-refresh-btn" onClick={fetchDevices} title="Refresh devices">
          <RefreshCw size={14} />
        </button>
      </PageHeader>

      <div className="view-body">
      {/* Stat cards */}
      <div className="sim-stat-grid">
        <div className="sim-stat-card">
          <div className="sim-stat-card-icon"><HardDrive size={18} /></div>
          <div className="sim-stat-card-label">Total Devices</div>
          <div className="sim-stat-card-value">{devices.length}</div>
        </div>
        <div className="sim-stat-card">
          <div className="sim-stat-card-icon"><Zap size={18} /></div>
          <div className="sim-stat-card-label">Simulation Active</div>
          <div className="sim-stat-card-value">{simulatingDevices.length}</div>
        </div>
      </div>

      {/* Device list */}
      <div className="sim-device-list">
        {devices.length === 0 ? (
          <div className="sim-empty">
            <HardDrive size={32} />
            <p>No devices configured</p>
            <p className="sim-empty-detail">Create one under Connections &rarr; Devices &rarr; Connections &rarr; Create Device Connection &rarr; Logix PLC Emulator</p>
          </div>
        ) : (
          devices.map(device => {
            const isSelected = selectedDevice === device.name
            const isExpanded = expandedDevice === device.name

            return (
              <div key={device.name} className={`sim-device-card ${isSelected ? 'selected' : ''}`}>
                <div
                  className="sim-device-header"
                  onClick={() => {
                    if (isSelected) {
                      setSelectedDevice(null)
                      setExpandedDevice(null)
                    } else {
                      setSelectedDevice(device.name)
                      setExpandedDevice(device.name)
                    }
                  }}
                >
                  <div className="sim-device-info">
                    <span className="sim-device-expand">
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </span>
                    <span className="sim-status-dot" style={{ background: getStatusColor(device.status) }} />
                    <span className="sim-device-name">{device.name}</span>
                    <span className="sim-device-status">{device.status}</span>
                  </div>
                  <div className="sim-device-badges">
                    {device.simulating && (
                      <span className="sim-badge sim-badge-active">
                        <Zap size={10} /> SIM
                      </span>
                    )}
                    {!device.enabled && (
                      <span className="sim-badge sim-badge-disabled">DISABLED</span>
                    )}
                  </div>
                </div>

                {isExpanded && isSelected && (
                  <div className="sim-device-body">
                    {simLoading ? (
                      <div className="sim-device-loading">Loading simulation state...</div>
                    ) : simError ? (
                      <div className="sim-device-notice" role="alert">
                        <AlertCircle size={14} />
                        <span>{simError}</span>
                      </div>
                    ) : !device.simulationEnabled ? (
                      <div className="sim-device-notice">
                        <AlertCircle size={14} />
                        <span>Simulation is switched off for this device. Open Connections &rarr; Devices &rarr; Connections, edit {device.name}, tick Enable Simulation under Simulation Settings and save.</span>
                      </div>
                    ) : !simState?.simulationEngineAvailable ? (
                      <div className="sim-device-notice">
                        <AlertCircle size={14} />
                        <span>The simulation engine for {device.name} is not running because the device is {device.enabled ? `in state "${device.status}"` : 'disabled'}. {device.enabled ? 'Fix the status shown above (upload a valid file if it says Error or Waiting), then Refresh.' : 'Enable the device on the Connections \u2192 Devices \u2192 Connections page.'}</span>
                      </div>
                    ) : (
                      <>
                        {actionError && (
                          <div className="sim-device-notice" role="alert">
                            <AlertCircle size={14} />
                            <span>{actionError}</span>
                          </div>
                        )}
                        <div className="sim-controls">
                          <div className="sim-controls-label">
                            <Zap size={14} />
                            <span>{simState.count} tag{simState.count !== 1 ? 's' : ''} simulating</span>
                          </div>
                          <div className="sim-controls-actions">
                            <button
                              className="sim-ctrl-btn sim-ctrl-enable"
                              onClick={() => handleEnableAll(device.name)}
                              disabled={actionLoading !== null}
                            >
                              <Play size={12} />
                              Enable All
                            </button>
                            <button
                              className="sim-ctrl-btn sim-ctrl-disable"
                              onClick={() => handleDisableAll(device.name)}
                              disabled={actionLoading !== null}
                            >
                              <Square size={12} />
                              Disable All
                            </button>
                          </div>
                        </div>

                        <div className="sim-scope-controls">
                          <span className="sim-scope-label">By scope:</span>
                          <div className="sim-scope-btns">
                            <button
                              className="sim-scope-btn"
                              onClick={() => handleScopeAction(device.name, 'Controller:Global', true)}
                              disabled={actionLoading !== null}
                            >
                              <Play size={10} /> Start Global
                            </button>
                            <button
                              className="sim-scope-btn"
                              onClick={() => handleScopeAction(device.name, 'Programs', true)}
                              disabled={actionLoading !== null}
                            >
                              <Play size={10} /> Start Programs
                            </button>
                            <button
                              className="sim-scope-btn sim-scope-stop"
                              onClick={() => handleScopeAction(device.name, 'Controller:Global', false)}
                              disabled={actionLoading !== null}
                            >
                              <Square size={10} /> Stop Global
                            </button>
                            <button
                              className="sim-scope-btn sim-scope-stop"
                              onClick={() => handleScopeAction(device.name, 'Programs', false)}
                              disabled={actionLoading !== null}
                            >
                              <Square size={10} /> Stop Programs
                            </button>
                          </div>
                        </div>

                        {simState.simulatedTags.length > 0 && (
                          <div className="sim-tag-list">
                            <div className="sim-tag-list-header">
                              <span>Simulated Tags ({simState.simulatedTags.length})</span>
                            </div>
                            <div className="sim-tag-list-body">
                              {simState.simulatedTags.map(tag => (
                                <div key={tag.path} className="sim-tag-item">
                                  <span className="sim-tag-path" title={tag.path}>
                                    {tag.path.split('/').pop() || tag.path}
                                  </span>
                                  <span className="sim-tag-pattern">{tag.pattern || 'default'}</span>
                                  <button
                                    className="sim-tag-stop-btn"
                                    onClick={() => handleToggleTag(device.name, tag.path)}
                                    disabled={actionLoading === tag.path}
                                    title="Stop simulation for this tag"
                                  >
                                    <Square size={10} />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {simState.simulatedTags.length === 0 && (
                          <div className="sim-no-tags">
                            No tags are currently being simulated. Use the controls above or the Tag Browser to enable simulation on individual tags.
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
      </div>
    </div>
  )
}

export default SimulationView
