import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  Tag,
  Search,
  RefreshCw,
  Network,
  List,
  Zap,
  Edit2,
  Clipboard,
} from 'lucide-react'
import PageHeader from './PageHeader'
import Modal from './Modal'
import { API } from '../constants/api'
import { apiGet, apiPost, messageOf } from '../utils/apiClient'
import { DeviceInfo } from '../types/device'
import './TagBrowserView.css'

interface TagNode {
  name: string
  path: string
  data_type: string
  value: unknown
  isFolder: boolean
  isUdt?: boolean
  hasChildren?: boolean
  childCount?: number
}

interface SimulatedTagsResponse {
  simulationEngineAvailable: boolean
  simulatedTags: { path: string }[]
}

interface LiveValuesResponse {
  values: Record<string, unknown>
}

interface WriteTagResponse {
  success: boolean
  message?: string
}

interface SimulateTagResponse {
  success: boolean
  message?: string
}

interface Toast {
  id: number
  message: string
  isError: boolean
}

interface WriteModalState {
  tagPath: string
  dataType: string
  currentValue: unknown
}

const PAGE_SIZE = 200


function tagIcon(dataType: string): string {
  const dt = (dataType || '').toUpperCase()
  if (dt === 'BOOL' || dt === 'BOOLEAN') return '🔘'
  if (dt === 'INT' || dt === 'DINT' || dt === 'SINT' || dt === 'LINT') return '🔢'
  if (dt === 'REAL' || dt === 'LREAL' || dt === 'FLOAT') return '📊'
  if (dt === 'STRING') return '📝'
  return '📦'
}

function formatValue(value: unknown, dataType: string): string {
  // No node holds a whole array's value (elements are the nodes), so a row typed TYPE[n] has nothing to show.
  if ((dataType || '').endsWith(']')) return '—'
  if (value === null || value === undefined || value === '') return '—'
  const dt = (dataType || '').toUpperCase()
  if (dt === 'BOOL' || dt === 'BOOLEAN') {
    const v = String(value).toLowerCase()
    return v === 'true' || v === '1' ? 'TRUE' : 'FALSE'
  }
  if (dt === 'REAL' || dt === 'LREAL' || dt === 'FLOAT') {
    const n = parseFloat(String(value))
    return isNaN(n) ? String(value) : n.toFixed(2)
  }
  const s = String(value)
  if (s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1)
  return s
}

function valueClass(value: unknown, dataType: string): string {
  const dt = (dataType || '').toUpperCase()
  if (dt === 'BOOL' || dt === 'BOOLEAN') {
    const v = String(value).toLowerCase()
    return v === 'true' || v === '1' ? 'tbv-value-true' : 'tbv-value-false'
  }
  const n = Number(value)
  if (!isNaN(n) && value !== null && value !== '') return 'tbv-value-number'
  if (typeof value === 'string') return 'tbv-value-string'
  return ''
}

function TagBrowserView() {
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  const [selectedDevice, setSelectedDevice] = useState<string>('')
  const [loadingDevices, setLoadingDevices] = useState(false)

  const [rootTags, setRootTags] = useState<TagNode[]>([])
  const [flatTags, setFlatTags] = useState<TagNode[]>([])
  const [flatOffset, setFlatOffset] = useState(0)
  const [flatHasMore, setFlatHasMore] = useState(false)
  const [loadingFlat, setLoadingFlat] = useState(false)

  const [viewMode, setViewMode] = useState<'tree' | 'flat'>('tree')
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const [liveEnabled, setLiveEnabled] = useState(false)
  const [simulatedPaths, setSimulatedPaths] = useState<Set<string>>(new Set())
  const [simCount, setSimCount] = useState(0)

  const [totalTags, setTotalTags] = useState(0)
  const [folderCount, setFolderCount] = useState(0)
  const [udtCount, setUdtCount] = useState(0)

  const [writeModal, setWriteModal] = useState<WriteModalState | null>(null)
  const [writeValue, setWriteValue] = useState('')
  const [writing, setWriting] = useState(false)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [toasts, setToasts] = useState<Toast[]>([])

  // Refs for mutable tree data (avoids stale closure issues with Sets/Maps)
  const loadedChildrenRef = useRef<Record<string, TagNode[]>>({})
  const expandedPathsRef = useRef<Set<string>>(new Set())
  const childrenOffsetRef = useRef<Record<string, number>>({})
  const childrenTotalRef = useRef<Record<string, number>>({})
  const liveValuesRef = useRef<Record<string, string>>({})
  const [renderKey, setRenderKey] = useState(0)
  const forceRerender = useCallback(() => setRenderKey((k) => k + 1), [])

  const liveIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const flatScrollRef = useRef<HTMLDivElement>(null)
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toastCounterRef = useRef(0)
  const toastTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([])

  // ── Toast timeout cleanup on unmount ──────────────────────────────────────

  useEffect(() => {
    return () => {
      toastTimeoutsRef.current.forEach(clearTimeout)
    }
  }, [])

  // ── Toasts ───────────────────────────────────────────────────────────────

  const addToast = useCallback((message: string, isError = false) => {
    const toastId = ++toastCounterRef.current
    setToasts((prev) => [...prev, { id: toastId, message, isError }])
    const id = setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toastId))
      toastTimeoutsRef.current = toastTimeoutsRef.current.filter((t) => t !== id)
    }, isError ? 10000 : 2500) // an error has to stay long enough to read and act on
    toastTimeoutsRef.current.push(id)
  }, [])

  // ── Current values ────────────────────────────────────────────────────────
  // The tag routes return the values the file was exported with; the live route returns what the
  // OPC UA server holds now. Rows always show the latter once it has been fetched.

  // `rerender` is off for the 1 s live poll, which writes the cells directly instead of re-rendering every row.
  const fetchLiveOnce = useCallback(async (device: string, { quiet = true, rerender = true } = {}) => {
    if (!device) return
    try {
      const data = await apiGet<LiveValuesResponse>(API.DEVICE_TAGS_LIVE(device))
      const values = data.values || {}
      const updated: Record<string, string> = {}
      for (const [path, val] of Object.entries(values)) {
        updated[path] = String(val ?? '')
      }
      liveValuesRef.current = { ...liveValuesRef.current, ...updated }
      // Update DOM directly for live cells to avoid full re-render
      for (const [path, val] of Object.entries(updated)) {
        const el = document.querySelector<HTMLElement>(`[data-live-path="${CSS.escape(path)}"]`)
        if (el) el.textContent = formatValue(val, el.dataset.liveType || '')
      }
      if (rerender) forceRerender()
    } catch (err) {
      if (!quiet) addToast(`Could not read the current values. ${messageOf(err, '')}`, true)
    }
  }, [forceRerender, addToast])

  // ── Load devices ─────────────────────────────────────────────────────────

  useEffect(() => {
    setLoadingDevices(true)
    apiGet<{ devices: DeviceInfo[] }>(API.DEVICES)
      .then((data) => setDevices(data.devices || []))
      .catch((err) => {
        setDevices([])
        setLoadError(`Could not load the device list. ${messageOf(err, '')}`)
      })
      .finally(() => setLoadingDevices(false))
  }, [])

  // ── Search debounce ───────────────────────────────────────────────────────

  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
    searchDebounceRef.current = setTimeout(() => {
      setDebouncedSearch(searchQuery)
    }, 300)
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
    }
  }, [searchQuery])

  // ── When search changes: switch view mode ─────────────────────────────────

  useEffect(() => {
    if (debouncedSearch.trim()) {
      setViewMode('flat')
    }
  }, [debouncedSearch])

  // ── Load root tags ────────────────────────────────────────────────────────

  const loadRootTags = useCallback(async (device: string) => {
    if (!device) return
    setLoading(true)
    setLoadError(null)
    try {
      const url = `${API.DEVICE_TAGS(device)}?limit=${PAGE_SIZE}&depth=1`
      const data = await apiGet<{ tags: TagNode[]; total?: number; folders?: number; udt_instances?: number }>(url)
      setRootTags(data.tags || [])
      setTotalTags(data.total ?? (data.tags || []).length)
      setFolderCount(data.folders ?? (data.tags || []).filter((t) => t.isFolder).length)
      setUdtCount(data.udt_instances ?? (data.tags || []).filter((t) => t.isUdt).length)
      // Reset tree state
      loadedChildrenRef.current = {}
      expandedPathsRef.current = new Set()
      childrenOffsetRef.current = {}
      childrenTotalRef.current = {}
      forceRerender()
    } catch (err) {
      setRootTags([])
      setLoadError(`Could not load the tags of ${device}. ${messageOf(err, '')}`)
    } finally {
      setLoading(false)
    }
  }, [forceRerender])

  // ── Load flat tags ────────────────────────────────────────────────────────

  const loadFlatTags = useCallback(async (device: string, offset = 0, search = '') => {
    if (!device) return
    if (offset === 0) {
      setFlatTags([])
      setFlatOffset(0)
      setFlatHasMore(false)
    }
    setLoadingFlat(true)
    try {
      let url = `${API.DEVICE_TAGS(device)}?flat=true&offset=${offset}&limit=${PAGE_SIZE}`
      if (search.trim()) url += `&search=${encodeURIComponent(search.trim())}`
      const data = await apiGet<{ tags: TagNode[]; total?: number }>(url)
      const newTags = data.tags || []
      if (offset === 0) {
        setFlatTags(newTags)
      } else {
        setFlatTags((prev) => [...prev, ...newTags])
      }
      const total = data.total ?? 0
      const nextOffset = offset + newTags.length
      setFlatOffset(nextOffset)
      setFlatHasMore(nextOffset < total)
    } catch (err) {
      if (offset === 0) setFlatTags([])
      setLoadError(`Could not load the tags of ${device}. ${messageOf(err, '')}`)
    } finally {
      setLoadingFlat(false)
    }
  }, [])

  // ── Load simulated tags ───────────────────────────────────────────────────

  const loadSimulatedTags = useCallback(async (device: string) => {
    if (!device) return
    try {
      const data = await apiGet<SimulatedTagsResponse>(API.DEVICE_TAGS_SIMULATED(device))
      const paths = new Set((data.simulatedTags || []).map((t) => t.path))
      setSimulatedPaths(paths)
      setSimCount(paths.size)
    } catch {
      setSimulatedPaths(new Set())
      setSimCount(0)
    }
  }, [])

  // ── When device changes ───────────────────────────────────────────────────

  useEffect(() => {
    liveValuesRef.current = {}
    if (liveIntervalRef.current) {
      clearInterval(liveIntervalRef.current)
      liveIntervalRef.current = null
    }
    if (!selectedDevice) {
      setRootTags([])
      setFlatTags([])
      setSimulatedPaths(new Set())
      setSimCount(0)
      setTotalTags(0)
      setFolderCount(0)
      setUdtCount(0)
      return
    }
    loadRootTags(selectedDevice)
    loadFlatTags(selectedDevice, 0, '')
    loadSimulatedTags(selectedDevice)
    fetchLiveOnce(selectedDevice)
  }, [selectedDevice, loadRootTags, loadFlatTags, loadSimulatedTags, fetchLiveOnce])

  // ── Live updates ──────────────────────────────────────────────────────────

  useEffect(() => {
    if (liveIntervalRef.current) {
      clearInterval(liveIntervalRef.current)
      liveIntervalRef.current = null
    }
    if (!liveEnabled || !selectedDevice) return

    fetchLiveOnce(selectedDevice)
    liveIntervalRef.current = setInterval(() => fetchLiveOnce(selectedDevice, { rerender: false }), 1000)
    return () => {
      if (liveIntervalRef.current) clearInterval(liveIntervalRef.current)
    }
  }, [liveEnabled, selectedDevice, fetchLiveOnce])

  // ── When debouncedSearch or viewMode changes in flat mode ─────────────────

  useEffect(() => {
    if (viewMode === 'flat' && selectedDevice) {
      loadFlatTags(selectedDevice, 0, debouncedSearch)
    }
  }, [debouncedSearch, viewMode, selectedDevice, loadFlatTags])

  // ── Flat scroll infinite load ─────────────────────────────────────────────

  const handleFlatScroll = useCallback(() => {
    const el = flatScrollRef.current
    if (!el || loadingFlat || !flatHasMore) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 100) {
      loadFlatTags(selectedDevice, flatOffset, debouncedSearch)
    }
  }, [flatHasMore, loadingFlat, flatOffset, selectedDevice, debouncedSearch, loadFlatTags])

  // ── Refresh ───────────────────────────────────────────────────────────────

  const handleRefresh = async () => {
    if (!selectedDevice) return
    setRefreshing(true)
    await Promise.all([
      loadRootTags(selectedDevice),
      loadFlatTags(selectedDevice, 0, debouncedSearch),
      loadSimulatedTags(selectedDevice),
      fetchLiveOnce(selectedDevice, { quiet: false }),
    ])
    setRefreshing(false)
  }

  // ── Tree: toggle expand ───────────────────────────────────────────────────

  const toggleExpand = useCallback(async (node: TagNode) => {
    const path = node.path
    if (expandedPathsRef.current.has(path)) {
      expandedPathsRef.current.delete(path)
      forceRerender()
      return
    }
    expandedPathsRef.current.add(path)
    // If children not yet loaded, load them
    if (!loadedChildrenRef.current[path]) {
      try {
        const url = `${API.DEVICE_TAGS_CHILDREN(selectedDevice)}?path=${encodeURIComponent(path)}&offset=0&limit=${PAGE_SIZE}`
        const data = await apiGet<{ tags: TagNode[]; total?: number }>(url)
        loadedChildrenRef.current[path] = data.tags || []
        childrenOffsetRef.current[path] = (data.tags || []).length
        childrenTotalRef.current[path] = data.total ?? (data.tags || []).length
      } catch (err) {
        loadedChildrenRef.current[path] = []
        childrenOffsetRef.current[path] = 0
        childrenTotalRef.current[path] = 0
        addToast(`Could not open ${node.name}. ${messageOf(err, '')}`, true)
      }
    }
    forceRerender()
  }, [selectedDevice, forceRerender, addToast])

  const loadMoreChildren = useCallback(async (parentPath: string) => {
    const offset = childrenOffsetRef.current[parentPath] ?? 0
    try {
      const url = `${API.DEVICE_TAGS_CHILDREN(selectedDevice)}?path=${encodeURIComponent(parentPath)}&offset=${offset}&limit=${PAGE_SIZE}`
      const data = await apiGet<{ tags: TagNode[]; total?: number }>(url)
      const newItems = data.tags || []
      loadedChildrenRef.current[parentPath] = [
        ...(loadedChildrenRef.current[parentPath] || []),
        ...newItems,
      ]
      childrenOffsetRef.current[parentPath] = offset + newItems.length
      childrenTotalRef.current[parentPath] = data.total ?? (childrenOffsetRef.current[parentPath])
    } catch (err) {
      addToast(`Could not load more tags. ${messageOf(err, '')}`, true)
    }
    forceRerender()
  }, [selectedDevice, forceRerender, addToast])

  // ── Simulate toggle ───────────────────────────────────────────────────────

  const handleSimToggle = useCallback(async (tagPath: string) => {
    const wasSimulated = simulatedPaths.has(tagPath)
    try {
      await apiPost<SimulateTagResponse>(API.DEVICE_TAG_SIMULATE(selectedDevice), { tagPath })
      await loadSimulatedTags(selectedDevice)
      addToast(wasSimulated ? 'Simulation stopped' : 'Simulation started')
    } catch (err: unknown) {
      addToast(`Simulation was not changed. ${messageOf(err, 'Try again.')}`, true)
    }
  }, [selectedDevice, simulatedPaths, loadSimulatedTags, addToast])

  // ── Write tag ─────────────────────────────────────────────────────────────

  const openWriteModal = useCallback((tag: TagNode) => {
    setWriteError(null)
    setWriteModal({ tagPath: tag.path, dataType: tag.data_type, currentValue: tag.value })
    const cur = formatValue(tag.value, tag.data_type)
    setWriteValue(cur === '—' ? '' : cur)
  }, [])

  const handleWrite = async () => {
    if (!writeModal || !selectedDevice) return
    setWriting(true)
    setWriteError(null)
    try {
      await apiPost<WriteTagResponse>(API.DEVICE_TAG_WRITE(selectedDevice), {
        tagPath: writeModal.tagPath,
        value: writeValue,
        dataType: writeModal.dataType,
      })
      addToast('Tag written successfully')
      setWriteModal(null)
      await fetchLiveOnce(selectedDevice)
      // Values come from the live read above; reloading the tree here would collapse everything the person had opened
    } catch (err: unknown) {
      setWriteError(`The value was not written. ${messageOf(err, 'Try again.')}`)
    } finally {
      setWriting(false)
    }
  }

  const copyPath = useCallback((path: string) => {
    // navigator.clipboard only exists on https or localhost; a gateway on plain http needs the older route.
    const fallback = () => {
      const ta = document.createElement('textarea')
      ta.value = path
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      if (ok) addToast('Path copied')
      else addToast(`Could not copy: the browser blocked clipboard access. The path is ${path}`, true)
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(path).then(() => addToast('Path copied')).catch(fallback)
    } else {
      fallback()
    }
  }, [addToast])

  // ── Render helpers ────────────────────────────────────────────────────────

  function renderTagRow(tag: TagNode, depth: number) {
    const isSim = simulatedPaths.has(tag.path)
    const liveVal = liveValuesRef.current[tag.path]
    const displayVal = liveVal !== undefined ? liveVal : formatValue(tag.value, tag.data_type)
    const valClass = valueClass(liveVal !== undefined ? liveVal : tag.value, tag.data_type)

    return (
      <div
        key={tag.path}
        className="tbv-row"
        style={{ paddingLeft: depth * 24 + 12 }}
      >
        <div className="tbv-name">
          <span className="tbv-icon">{tagIcon(tag.data_type)}</span>
          <span className="tbv-name-text" title={tag.path}>{tag.name}</span>
          {isSim && <span className="tbv-sim-badge">SIM</span>}
        </div>
        <div className="tbv-type">{tag.data_type || '—'}</div>
        <div className={`tbv-value ${valClass}`} data-live-path={tag.path} data-live-type={tag.data_type}>
          {displayVal}
        </div>
        <div className="tbv-actions">
          <button
            className={`tbv-btn ${isSim ? 'tbv-btn-sim-active' : 'tbv-btn-sim'}`}
            title={isSim ? 'Stop simulation' : 'Simulate tag'}
            onClick={() => handleSimToggle(tag.path)}
          >
            <Zap size={11} />
          </button>
          <button
            className="tbv-btn tbv-btn-write"
            title="Write value"
            onClick={() => openWriteModal(tag)}
          >
            <Edit2 size={11} />
          </button>
          <button
            className="tbv-btn tbv-btn-icon"
            title="Copy path"
            onClick={() => copyPath(tag.path)}
          >
            <Clipboard size={11} />
          </button>
        </div>
      </div>
    )
  }

  function renderFolderRow(tag: TagNode, depth: number) {
    const isExpanded = expandedPathsRef.current.has(tag.path)
    const children = loadedChildrenRef.current[tag.path] || []
    const loadedCount = children.length
    const totalCount = childrenTotalRef.current[tag.path] ?? tag.childCount ?? 0
    const hasMore = loadedCount < totalCount

    return (
      <React.Fragment key={tag.path}>
        <div
          className="tbv-row tbv-folder"
          style={{ paddingLeft: depth * 24 + 12 }}
          onClick={() => toggleExpand(tag)}
        >
          <div className="tbv-name">
            <span className={`tbv-expand${isExpanded ? ' expanded' : ''}`}>▶</span>
            <span className="tbv-icon">{tag.isUdt ? '🗂️' : '📁'}</span>
            <span className="tbv-name-text" title={tag.path}>{tag.name}</span>
            {tag.childCount !== undefined && (
              <span className="tbv-child-count">({tag.childCount})</span>
            )}
          </div>
          <div className="tbv-type">{tag.data_type || 'FOLDER'}</div>
          <div className="tbv-value" />
          <div className="tbv-actions" />
        </div>
        {isExpanded && (
          <>
            {children.map((child) => renderNode(child, depth + 1))}
            {hasMore && (
              <div
                className="tbv-load-more"
                style={{ paddingLeft: (depth + 1) * 24 + 12 }}
                onClick={(e) => { e.stopPropagation(); loadMoreChildren(tag.path) }}
              >
                Load more ({loadedCount} / {totalCount})…
              </div>
            )}
          </>
        )}
      </React.Fragment>
    )
  }

  function renderNode(tag: TagNode, depth: number): React.ReactNode {
    if (tag.isFolder || tag.hasChildren) {
      return renderFolderRow(tag, depth)
    }
    return renderTagRow(tag, depth)
  }

  // ── Stats computation ─────────────────────────────────────────────────────

  const currentTags = viewMode === 'flat' ? flatTags : rootTags

  return (
    <div className="tbv-view">
      {/* Header */}
      <PageHeader icon={Tag} title="Tag Browser" subtitle={`Explore and interact with device tags${simCount > 0 ? ` \u00b7 ${simCount} simulating` : ''}`}>
        <button className="tbv-refresh-btn" onClick={handleRefresh} disabled={refreshing || loading} title="Refresh">
          <RefreshCw size={16} className={refreshing || loading ? 'spinning' : ''} />
        </button>
      </PageHeader>

      {/* Toolbar card */}
      <div className="tbv-card" style={{ marginBottom: 12 }}>
        <div className="tbv-toolbar">
          {/* Device selector */}
          <div className="tbv-toolbar-group">
            <select
              className="tbv-select"
              aria-label="Device"
              value={selectedDevice}
              onChange={(e) => setSelectedDevice(e.target.value)}
              disabled={loadingDevices}
            >
              <option value="">{loadingDevices ? 'Loading…' : '— select device —'}</option>
              {devices.map((d) => (
                <option key={d.name} value={d.name}>{d.name}</option>
              ))}
            </select>
          </div>

          <div className="tbv-divider" />

          {/* Search */}
          <div className="tbv-toolbar-group" style={{ position: 'relative' }}>
            <span className="tbv-search-icon">
              <Search size={13} />
            </span>
            <input
              className="tbv-search"
              type="text"
              aria-label="Search tags"
              placeholder="Search tags…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="tbv-divider" />

          {/* View toggle */}
          <div className="tbv-toolbar-group">
            <div className="tbv-view-toggle">
              <button
                className={viewMode === 'tree' ? 'active' : ''}
                onClick={() => setViewMode('tree')}
                title="Tree view"
              >
                <Network size={13} />
                Tree
              </button>
              <button
                className={viewMode === 'flat' ? 'active' : ''}
                onClick={() => setViewMode('flat')}
                title="Flat view"
              >
                <List size={13} />
                Flat
              </button>
            </div>
          </div>

          <div className="tbv-divider" />

          {/* Live toggle */}
          <div className="tbv-live-toggle">
            <span className="tbv-live-label">Live</span>
            <button
              className={`tbv-toggle${liveEnabled ? ' active' : ''}`}
              onClick={() => setLiveEnabled((v) => !v)}
              disabled={!selectedDevice}
              title={liveEnabled ? 'Disable live updates' : 'Enable live updates'}
            />
            {liveEnabled && (
              <span className="tbv-live-indicator">
                <span className="tbv-live-dot" />
                LIVE
              </span>
            )}
          </div>
        </div>

        {/* Stats bar */}
        {selectedDevice && !loading && (
          <div className="tbv-stats">
            <span>
              <span className="tbv-stat-label">Tags: </span>
              {totalTags}
            </span>
            <span>
              <span className="tbv-stat-label">Folders: </span>
              {folderCount}
            </span>
            <span>
              <span className="tbv-stat-label">UDT Instances: </span>
              {udtCount}
            </span>
          </div>
        )}
      </div>

      {/* Tag tree/flat card */}
      <div className="tbv-tree-card">
        {/* Column headers */}
        <div className="tbv-tree-header">
          <div className="tbv-th-name">Name</div>
          <div className="tbv-th-type">Type</div>
          <div className="tbv-th-value">Value</div>
          <div className="tbv-th-actions">Actions</div>
        </div>

        {/* Body */}
        {loadError && selectedDevice && !loading ? (
          <div className="tbv-empty" role="alert">
            <div className="tbv-empty-icon">⚠️</div>
            <div>{loadError}</div>
            <div className="tbv-empty-sub">Press Refresh to try again.</div>
          </div>
        ) : !selectedDevice ? (
          <div className="tbv-empty">
            <div className="tbv-empty-icon">📡</div>
            <div>Select a device to browse tags</div>
            <div className="tbv-empty-sub">Choose a device from the dropdown above</div>
          </div>
        ) : loading ? (
          <div className="tbv-loading">
            <div className="tbv-spinner" />
            Loading tags…
          </div>
        ) : viewMode === 'tree' ? (
          <div className="tbv-tree-body" key={renderKey}>
            {rootTags.length === 0 ? (
              <div className="tbv-empty">
                <div className="tbv-empty-icon">🗂️</div>
                <div>No tags found</div>
                <div className="tbv-empty-sub">Upload an L5K file to populate tags</div>
              </div>
            ) : (
              rootTags.map((tag) => renderNode(tag, 0))
            )}
          </div>
        ) : (
          <div
            className="tbv-tree-body"
            ref={flatScrollRef}
            onScroll={handleFlatScroll}
          >
            {currentTags.length === 0 && !loadingFlat ? (
              <div className="tbv-empty">
                <div className="tbv-empty-icon">🔍</div>
                <div>{debouncedSearch ? 'No tags match your search' : 'No tags found'}</div>
                <div className="tbv-empty-sub">{debouncedSearch ? 'Try a different search term' : 'Upload an L5K file to populate tags'}</div>
              </div>
            ) : (
              <>
                {currentTags.map((tag) =>
                  tag.isFolder || tag.hasChildren
                    ? (
                      <div key={tag.path} className="tbv-row" style={{ paddingLeft: 12 }}>
                        <div className="tbv-name">
                          <span className="tbv-icon">{tag.isUdt ? '🗂️' : '📁'}</span>
                          <span className="tbv-name-text" title={tag.path}>{tag.path}</span>
                        </div>
                        <div className="tbv-type">{tag.data_type || 'FOLDER'}</div>
                        <div className="tbv-value" />
                        <div className="tbv-actions" />
                      </div>
                    )
                    : renderTagRow(tag, 0)
                )}
                {loadingFlat && (
                  <div className="tbv-loading" style={{ padding: '12px 0' }}>
                    <div className="tbv-spinner tbv-spinner-sm" />
                    Loading…
                  </div>
                )}
                {flatHasMore && !loadingFlat && (
                  <div
                    className="tbv-load-more"
                    onClick={() => loadFlatTags(selectedDevice, flatOffset, debouncedSearch)}
                    style={{ textAlign: 'center', padding: '10px' }}
                  >
                    Load more…
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Write modal -- shared a11y primitive: role=dialog, focus trap, Escape (2.1.1, 4.1.2) */}
      <Modal
        isOpen={!!writeModal}
        onClose={() => { if (!writing) setWriteModal(null) }}
        closeOnBackdrop={!writing}
        title="Write Tag Value"
        backdropClassName="tbv-modal-overlay"
        className="tbv-write-dialog"
        showCloseButton={false}
        footer={
          <div className="tbv-write-actions">
            <button
              className="tbv-btn-cancel"
              onClick={() => setWriteModal(null)}
              disabled={writing}
            >
              Cancel
            </button>
            <button
              className="tbv-btn-write"
              onClick={handleWrite}
              disabled={writing}
            >
              {writing ? 'Writing…' : 'Write'}
            </button>
          </div>
        }
      >
        {writeModal && (
          <>
            <div className="tbv-tag-info">
              <span>Path</span>
              <span>{writeModal.tagPath}</span>
              <span>Type</span>
              <span>{writeModal.dataType}</span>
              <span>Current</span>
              <span>{formatValue(writeModal.currentValue, writeModal.dataType)}</span>
            </div>
            <label className="tbv-write-label" htmlFor="tbv-write-value">New Value</label>
            <input
              id="tbv-write-value"
              className="tbv-write-input"
              type="text"
              value={writeValue}
              onChange={(e) => setWriteValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !writing && handleWrite()}
              autoFocus
            />
            {writeError && <div className="tbv-write-error" role="alert">{writeError}</div>}
          </>
        )}
      </Modal>

      {/* Toasts */}
      <div className="tbv-toasts">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`tbv-toast${t.isError ? ' tbv-toast-error' : ''}`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </div>
  )
}

export default TagBrowserView
