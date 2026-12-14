/**
 * Host half of `dsh-port-lock`.
 *
 * One job: let a person pin the serial port (COM / tty) and the network
 * adapter this Session may use, and make that pin authoritative for the agent.
 *
 * Three surfaces:
 * 1. Enumeration — COM ports (friendly name + PnP instance id) and network
 *    adapters (name, description, IPv4, MAC), cached for a few seconds.
 * 2. A per-Session binding store under `$DSH_HOME/storages/port-lock/`, exposed
 *    to the Web Client through authenticated POST routes.
 * 3. Enforcement — a per-agent system-prompt section that states the pin, and a
 *    global `tools.guard()` that refuses command-shaped tool calls naming a
 *    different serial port (or scanning for ports) while a pin exists.
 *
 * The binding is plugin-owned configuration, not model history: it never
 * writes a Session event, and re-pinning is a plain store write.
 */
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir, networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'

export const name = 'dsh-port-lock'
export const inject = ['webServer']

const API_PREFIX = '/api/port-lock'
const STORE_VERSION = 1
const SNAPSHOT_TTL_MS = 5000
const PRESENCE_FRESH_MS = 120_000
const UNAVAILABLE_TTL_MS = 15_000
const BODY_LIMIT = 64 * 1024
const STORE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const STORE_MAX_SESSIONS = 400
/** Upper bound of serial ports one session may pin. */
const MAX_PORTS = 8
const PROMPT_SECTION = 'port-lock:session'

/**
 * Host-side copy in the two baseline languages. The Client reports its active
 * locale on every request; the command menu, command output, guard refusals and
 * the model-facing section all read from here.
 */
const TEXTS = {
  zh: {
    cmdDescription: '锁定/查看本会话使用的串口与网口（可锁定多个串口）',
    cmdHint: 'COM5 COM6 | add COM7 | rm COM6 | net <网卡|IP> | net off | list | off',
    serial: '串口',
    adapter: '网口',
    none: '未锁定',
    noPorts: '没有发现串口。',
    noAdapters: '没有发现网口。',
    scanFailed: '串口枚举失败：',
    statusNone: '本会话还没有锁定接口：智能体会自行枚举串口。\n用 /port COM5 COM6 锁定串口（可以多个），用 /port net 以太网 锁定网口，或点输入框左侧的「串口/网口」按钮。',
    statusHead: '本会话已锁定：',
    statusHint: '/port list 查看可用接口，/port add COM6 追加串口，/port rm COM6 移除串口，/port off 解除锁定。',
    missing: '当前未检测到',
    replaced: '设备已更换',
    cleared: '已解除本会话的接口锁定。智能体又可以看到全部串口了。',
    errPortMissing: '没有找到串口',
    errAdapterMissing: '没有找到网口',
    errGiveAdd: '请给出要追加的串口，例如 /port add COM7',
    errGiveRemove: '请给出要移除的串口，例如 /port rm COM6',
    errGiveAdapter: '请给出网口名称或 IPv4，例如 /port net 以太网',
    errMaxPorts: '一个会话最多锁定 {max} 个串口',
    availablePorts: '可用串口：',
    colon: '：',
    scanRefusal: '本会话已锁定串口 {names}，不需要枚举或探测串口。请直接使用已锁定的串口作为端口参数（例如 -p {first}），不要再扫描其它串口。',
    portRefusal: '本会话已锁定串口 {names}，这次调用里出现了 {wrong}。请只用 {names}；如果确实需要换口或加口，让用户点输入框左侧的「串口/网口」按钮或执行 /port 修改锁定，不要自行换口。',
    promptHead: '## 本会话固定的硬件接口（用户锁定）',
    promptIntro: '用户已经把本会话固定到下面的接口。这是硬约束，不是建议：这些是当前会话唯一可用的串口与网口。',
    promptOne: '所有串口操作只用 {names}；不要枚举、扫描或试连其它 COM 口。',
    promptSet: '本会话可以用且只能用这 {count} 个串口：{names}。不要枚举、扫描或试连其它 COM 口。',
    promptRoles: '按用户说明的收发分工使用对应的端口；用户没说时，先问清楚哪个口负责什么，不要猜。',
    promptParam: '端口参数直接写具体口名（例如 `-p {first}`），不需要任何端口探测步骤。',
    promptRefuseOne: '命令里出现其它串口会被 harness 拒绝执行；不要试图绕过这个检查。',
    promptRefuseSet: '命令里出现这 {count} 个之外的串口会被 harness 拒绝执行；不要试图绕过这个检查。',
    promptStuck: '设备没反应时向用户报告，不要自行换口；用户可以点输入框左侧的「串口/网口」按钮或执行 /port 修改锁定。',
    promptReplaced: '注意：{ports} 现在对应的设备与锁定时不同。执行烧录/写入前先向用户确认，不要直接写。',
    promptAdapter: '网络流量只走 {name}{ip}；不要绑定或路由到其它网卡。',
    promptMissingNote: '当前未检测到，可能已拔出',
    promptReplacedNote: '现在接的设备与锁定时不是同一台',
    promptAdapterMissingNote: '当前未检测到',
    parenOpen: '（',
    parenClose: '）',
    listSep: '、',
    detailSep: '；',
    rulesHead: '规则：',
  },
  en: {
    cmdDescription: 'Pin the serial ports and network adapter this session may use (multiple ports allowed)',
    cmdHint: 'COM5 COM6 | add COM7 | rm COM6 | net <adapter|IP> | net off | list | off',
    serial: 'Serial port',
    adapter: 'Network adapter',
    none: 'not pinned',
    noPorts: 'No serial port found.',
    noAdapters: 'No network adapter found.',
    scanFailed: 'Serial port scan failed: ',
    statusNone: 'This session has no pinned interfaces yet, so the agent enumerates serial ports itself.\nUse /port COM5 COM6 to pin ports (several are allowed), /port net <adapter> to pin an adapter, or click the plug button at the left of the composer.',
    statusHead: 'This session is pinned to:',
    statusHint: '/port list shows available interfaces, /port add COM6 appends a port, /port rm COM6 removes one, /port off clears the pin.',
    missing: 'not detected',
    replaced: 'different device',
    cleared: 'Cleared this session\'s interface pin. The agent can see every serial port again.',
    errPortMissing: 'Serial port not found',
    errAdapterMissing: 'Network adapter not found',
    errGiveAdd: 'Name the port to add, for example /port add COM7',
    errGiveRemove: 'Name the port to remove, for example /port rm COM6',
    errGiveAdapter: 'Name the adapter or its IPv4, for example /port net Ethernet',
    errMaxPorts: 'One session can pin at most {max} serial ports',
    availablePorts: 'Available ports:',
    colon: ': ',
    scanRefusal: 'Serial ports {names} are pinned to this session; no enumeration or probing is needed. Use a pinned port directly (for example -p {first}) instead of scanning for others.',
    portRefusal: 'Serial ports {names} are pinned to this session, but this call names {wrong}. Use only {names}; if the port set really must change, ask the user to click the plug button at the left of the composer or run /port, and do not switch ports on your own.',
    promptHead: '## Hardware interfaces pinned to this session (set by the user)',
    promptIntro: 'The user pinned this session to the interfaces below. This is a hard constraint, not a suggestion: they are the only serial ports and network adapter this session may use.',
    promptOne: 'Use only {names} for every serial operation; do not enumerate, scan, or try other COM ports.',
    promptSet: 'This session may use exactly these {count} serial ports: {names}. Do not enumerate, scan, or try other COM ports.',
    promptRoles: 'Use each port for the role the user described; if the user has not said which port sends and which receives, ask instead of guessing.',
    promptParam: 'Pass the concrete port name (for example `-p {first}`); no port discovery step is needed.',
    promptRefuseOne: 'A command that names another serial port is refused by the harness; do not try to work around it.',
    promptRefuseSet: 'A command that names a port outside these {count} is refused by the harness; do not try to work around it.',
    promptStuck: 'If a device does not respond, report that to the user instead of switching ports; the user changes the pin with the plug button at the left of the composer or with /port.',
    promptReplaced: 'Note: the device now answering on {ports} is not the one pinned. Confirm with the user before flashing or writing.',
    promptAdapter: 'Send network traffic only through {name}{ip}; do not bind or route through another adapter.',
    promptMissingNote: 'not detected right now; it may be unplugged',
    promptReplacedNote: 'the device attached now is not the pinned one',
    promptAdapterMissingNote: 'not detected right now',
    parenOpen: ' (',
    parenClose: ')',
    listSep: ', ',
    detailSep: '; ',
    rulesHead: 'Rules:',
  },
}

/** Fill `{name}` placeholders in one localized template. */
export function fillText(template, params) {
  return String(template).replace(/\{([a-z0-9_]+)\}/gi, (match, key) =>
    (params !== undefined && Object.hasOwn(params, key) ? String(params[key]) : match),
  )
}

/**
 * Tools whose arguments carry a command this session will actually execute.
 * Prompts passed to subagents are deliberately absent: a child Session inherits
 * the root pin and its own command calls are guarded, while the instruction text
 * often quotes logs and error messages that mention other ports. Blocking those
 * would punish delegation, not protect the board.
 */
export const GUARDED_TOOLS = [
  'bash',
  'pwsh',
  'terminal_open',
  'terminal_send',
]

/** Markers that mean "look for serial ports" rather than "use one port". */
const SCAN_MARKERS = [
  /\bGetPortNames\s*\(/i,
  /\bserial\.tools\b/i,
  /\blist_ports\b/i,
  /\bWin32_SerialPort\b/i,
  /\bWin32_PnPEntity\b/i,
  /\bGet-PnpDevice\b/i,
  /\bDEVICEMAP[\\/]SERIALCOMM\b/i,
  /\bdmesg\b[^\n]*\btty\b/i,
  /\bls\s+[^\n]*\/dev\/tty/i,
]

const COM_MENTION = /\bCOM([0-9]{1,3})\b/gi
const TTY_MENTION = /\/dev\/tty(?:USB|ACM|S)[0-9]+/gi

/* ------------------------------------------------------------------ */
/* Pure helpers (exported for the offline checks)                      */
/* ------------------------------------------------------------------ */

/** Canonical identity of one serial port name ("com05" → "COM5"). */
export function canonicalPort(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed === '') return ''
  const com = /^COM0*([0-9]{1,3})$/i.exec(trimmed)
  if (com !== null) return `COM${Number(com[1])}`
  const tty = /^(\/dev\/(?:ttyUSB|ttyACM|ttyS)[0-9]+)$/i.exec(trimmed)
  if (tty !== null) return tty[1].toLowerCase()
  return trimmed.toUpperCase()
}

/**
 * A device label without the redundant trailing "(COMx)" the driver appends.
 * @param port - the port the label belongs to.
 * @param label - the raw friendly name, for example `USB-SERIAL CH340 (COM9)`.
 * @returns `USB-SERIAL CH340`, or the raw label when it does not end in this port.
 */
export function cleanPortLabel(port, label) {
  if (typeof label !== 'string' || label.trim() === '') return ''
  const canonical = canonicalPort(port)
  const com = /^COM([0-9]{1,3})$/.exec(canonical)
  const tail = com !== null
    ? `COM0*${com[1]}`
    : String(port ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (tail === '') return label.trim()
  const cleaned = label.replace(new RegExp(`\\s*\\(${tail}\\)\\s*$`, 'i'), '').trim()
  return cleaned === '' ? label.trim() : cleaned
}

/** The serial port names a command text mentions, canonicalized and unique. */
export function mentionedPorts(text) {
  if (typeof text !== 'string' || text === '') return []
  const found = new Set()
  for (const match of text.matchAll(new RegExp(COM_MENTION.source, 'gi'))) {
    found.add(`COM${Number(match[1])}`)
  }
  for (const match of text.matchAll(new RegExp(TTY_MENTION.source, 'gi'))) {
    found.add(match[0].toLowerCase())
  }
  return [...found]
}

/** Whether a command text looks like it enumerates serial ports. */
export function looksLikePortScan(text) {
  if (typeof text !== 'string' || text === '') return false
  return SCAN_MARKERS.some((pattern) => pattern.test(text))
}

/** Decode the base64 JSON envelope an enumerator prints. */
export function decodeEnumeratorPayload(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
  if (lines.length === 0) throw new Error('the port enumerator printed nothing')
  const last = lines[lines.length - 1]
  let text
  try {
    text = Buffer.from(last, 'base64').toString('utf8')
  } catch {
    throw new Error('the port enumerator payload is not base64')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('the port enumerator payload is not JSON')
  }
}

/** Decode the live-port enumerator payload. */
export function decodeEnumeratorOutput(stdout) {
  const parsed = decodeEnumeratorPayload(stdout)
  return { ports: asArray(parsed?.ports), adapters: asArray(parsed?.adapters) }
}

/** One-line label for a probe result; keeps the wire payload small. */
export function shortDeviceId(deviceId) {
  if (typeof deviceId !== 'string') return ''
  const parts = deviceId.split(/[\\/]/)
  return parts.length === 0 ? deviceId : parts[parts.length - 1]
}

function asArray(value) {
  if (Array.isArray(value)) return value
  return value === null || value === undefined ? [] : [value]
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Remove a UTF-8 BOM an editor may have prepended to a hand-edited store. */
export function stripBom(text) {
  return typeof text === 'string' ? text.replace(/^\uFEFF/, '') : text
}

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

/** The on-disk location of the plugin store. */
export function storeFile() {
  const home = process.env.DSH_HOME?.trim()
  const base = home !== undefined && home !== '' ? resolve(home) : join(homedir(), '.dsh')
  return join(base, 'storages', 'port-lock', 'bindings.json')
}

function emptyStore() {
  return { version: STORE_VERSION, sessions: {} }
}

/**
 * Validate one stored pin. Everything this plugin keeps on disk passes here,
 * so a hand-edited or older file degrades instead of breaking the prompt.
 * Older records stored a single `port`; they load as a one-port set.
 * @param raw - one `sessions[sessionId]` value.
 * @returns the normalized pin, or `undefined` when it holds nothing usable.
 */
export function normalizeBinding(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const binding = {}
  const entries = []
  const seen = new Set()
  const push = (entry) => {
    if (entry === undefined) return
    const key = canonicalPort(entry.port)
    if (key === '' || seen.has(key) || entries.length >= MAX_PORTS) return
    seen.add(key)
    entries.push(entry)
  }
  for (const item of Array.isArray(raw.ports) ? raw.ports : []) push(normalizePortEntry(item))
  if (entries.length === 0 && raw.port !== undefined) {
    push(normalizePortEntry({ port: raw.port, label: raw.portLabel, deviceId: raw.deviceId }))
  }
  if (entries.length > 0) binding.ports = entries
  if (raw.adapter !== null && typeof raw.adapter === 'object') {
    const adapter = {
      name: textOf(raw.adapter.name),
      description: textOf(raw.adapter.description),
      ipv4: textOf(raw.adapter.ipv4),
      mac: textOf(raw.adapter.mac),
    }
    if (adapter.name !== '') binding.adapter = adapter
  }
  if (binding.ports === undefined && binding.adapter === undefined) return undefined
  binding.updatedAt = textOf(raw.updatedAt) || new Date().toISOString()
  return binding
}

/** Validate one port of a pin set. */
function normalizePortEntry(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const port = canonicalPort(raw.port)
  if (port === '') return undefined
  const entry = { port }
  const label = textOf(raw.label ?? raw.portLabel)
  if (label !== '') entry.label = label
  const deviceId = textOf(raw.deviceId)
  if (deviceId !== '') entry.deviceId = deviceId
  return entry
}

export function normalizeStore(raw) {
  const store = emptyStore()
  const sessions = raw?.sessions
  if (sessions === null || typeof sessions !== 'object') return store
  const now = Date.now()
  const entries = []
  for (const [sessionId, value] of Object.entries(sessions)) {
    if (typeof sessionId !== 'string' || sessionId === '') continue
    const binding = normalizeBinding(value)
    if (binding === undefined) continue
    const at = Date.parse(binding.updatedAt)
    if (Number.isFinite(at) && now - at > STORE_RETENTION_MS) continue
    entries.push([sessionId, binding, Number.isFinite(at) ? at : 0])
  }
  entries.sort((a, b) => b[2] - a[2])
  for (const [sessionId, binding] of entries.slice(0, STORE_MAX_SESSIONS)) {
    store.sessions[sessionId] = binding
  }
  return store
}

/* ------------------------------------------------------------------ */
/* PowerShell enumeration                                              */
/* ------------------------------------------------------------------ */

/**
 * The Windows enumerator, kept as a plain script string so the offline checks
 * can run it against a stubbed live-port list.
 */
export const POWERSHELL_ENUMERATE = `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$ports = New-Object System.Collections.ArrayList
$seen = @{}
function AddPort([string]$com, [string]$label, [string]$deviceId, [string]$status) {
  if ([string]::IsNullOrWhiteSpace($com)) { return }
  $key = $com.Trim().ToUpperInvariant()
  if ($script:seen.ContainsKey($key)) { return }
  $script:seen[$key] = $true
  [void]$script:ports.Add([pscustomobject]@{ port = $com.Trim(); label = $label; deviceId = $deviceId; status = $status })
}
# Only ports a program can actually open: the .NET list reads the driver's
# SERIALCOMM registration. The registry walk supplies the friendly name and
# the PnP instance id, which is what tells two identical USB-serial adapters
# apart (Win32_PnPEntity.Name omits the "(COMx)" suffix for these devices).
$live = @()
try { $live = @([System.IO.Ports.SerialPort]::GetPortNames()) } catch { $live = @() }
if ($live.Count -gt 0) {
  $meta = @{}
  try {
    foreach ($vendor in @(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\USB' -ErrorAction Stop)) {
      foreach ($instance in @(Get-ChildItem $vendor.PSPath -ErrorAction SilentlyContinue)) {
        $portName = [string](Get-ItemProperty -Path (Join-Path $instance.PSPath 'Device Parameters') -ErrorAction SilentlyContinue).PortName
        if ([string]::IsNullOrWhiteSpace($portName)) { continue }
        $key = $portName.Trim().ToUpperInvariant()
        if ($meta.ContainsKey($key)) { continue }
        $properties = Get-ItemProperty -Path $instance.PSPath -ErrorAction SilentlyContinue
        $meta[$key] = [pscustomobject]@{
          label = [string]$properties.FriendlyName
          deviceId = $vendor.PSChildName + '/' + $instance.PSChildName
          status = 'OK'
        }
      }
    }
  } catch { }
  foreach ($raw in $live) {
    $com = ([string]$raw).Trim()
    if ($com -eq '') { continue }
    $key = $com.ToUpperInvariant()
    if ($seen.ContainsKey($key)) { continue }
    $info = $null
    if ($meta.ContainsKey($key)) { $info = $meta[$key] }
    if ($info -eq $null) {
      AddPort $com '' '' ''
    } else {
      AddPort $com $info.label $info.deviceId $info.status
    }
  }
}
$adapters = New-Object System.Collections.ArrayList
try {
  $addresses = @{}
  foreach ($address in (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop)) {
    if ($address.IPAddress -like '127.*') { continue }
    $index = [int]$address.InterfaceIndex
    if (-not $addresses.ContainsKey($index)) { $addresses[$index] = New-Object System.Collections.ArrayList }
    [void]$addresses[$index].Add([string]$address.IPAddress)
  }
  foreach ($adapter in (Get-NetAdapter -ErrorAction Stop)) {
    $index = [int]$adapter.ifIndex
    $ips = @()
    if ($addresses.ContainsKey($index)) { $ips = @($addresses[$index]) }
    [void]$adapters.Add([pscustomobject]@{
      name = [string]$adapter.Name
      description = [string]$adapter.InterfaceDescription
      status = [string]$adapter.Status
      mac = [string]$adapter.MacAddress
      speed = [string]$adapter.LinkSpeed
      ifIndex = $index
      ipv4 = ($ips -join ', ')
      id = [string]$adapter.InterfaceGuid
    })
  }
} catch {
  try {
    foreach ($adapter in (Get-WmiObject -Class Win32_NetworkAdapter -ErrorAction Stop)) {
      if (-not $adapter.NetConnectionID) { continue }
      [void]$adapters.Add([pscustomobject]@{
        name = [string]$adapter.NetConnectionID
        description = [string]$adapter.Name
        status = [string]$adapter.NetEnabled
        mac = [string]$adapter.MACAddress
        speed = ''
        ifIndex = [int]$adapter.Index
        ipv4 = ''
        id = [string]$adapter.GUID
      })
    }
  } catch { }
}
$payload = [pscustomobject]@{ ports = @($ports); adapters = @($adapters) }
$json = $payload | ConvertTo-Json -Depth 4 -Compress
[Console]::Out.WriteLine([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)))
`

/**
 * Present serial devices that have no registered COM port (disabled, or the
 * driver failed to start). Run only when the client asks for a diagnosis: the
 * PnP query costs a couple of seconds, and the live list is what matters.
 */
export const POWERSHELL_DEVICES = `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$devices = New-Object System.Collections.ArrayList
foreach ($device in @(Get-PnpDevice -Class Ports -PresentOnly -ErrorAction SilentlyContinue)) {
  $friendly = [string]$device.FriendlyName
  $match = [regex]::Match($friendly, '[(](COM[0-9]+)[)]')
  if (-not $match.Success) { continue }
  $label = $friendly -replace '\\s*\\(COM[0-9]+\\)\\s*$', ''
  [void]$devices.Add([pscustomobject]@{
    port = $match.Groups[1].Value
    label = $label
    deviceId = [string]$device.InstanceId
    status = [string]$device.Status
    problem = [string]$device.Problem
  })
}
$payload = [pscustomobject]@{ devices = @($devices) }
$json = $payload | ConvertTo-Json -Depth 3 -Compress
[Console]::Out.WriteLine([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)))
`

function runPowerShell(script, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const candidates = process.env.DSH_POWERSHELL?.trim()
      ? [process.env.DSH_POWERSHELL.trim()]
      : ['powershell.exe', 'pwsh']
    const attempt = (index) => {
      execFile(
        candidates[index],
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { timeout: 15_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer', signal },
        (error, stdout, stderr) => {
          if (error === null) {
            resolvePromise(stdout.toString('utf8'))
            return
          }
          const missing = error.code === 'ENOENT'
          if (missing && index + 1 < candidates.length) {
            attempt(index + 1)
            return
          }
          const stderrText = stderr?.toString?.('utf8')?.trim() ?? ''
          rejectPromise(new Error(stderrText !== '' ? stderrText : error.message))
        },
      )
    }
    attempt(0)
  })
}

function normalizePorts(raw) {
  const out = []
  const seen = new Set()
  for (const entry of asArray(raw)) {
    const port = canonicalPort(entry?.port)
    if (port === '' || seen.has(port)) continue
    seen.add(port)
    out.push({
      port,
      label: cleanPortLabel(port, entry?.label),
      deviceId: textOf(entry?.deviceId),
      status: textOf(entry?.status),
    })
  }
  out.sort((a, b) => a.port.localeCompare(b.port, 'en', { numeric: true }))
  return out
}

/**
 * Normalize present-but-unregistered serial devices (disabled or driver error).
 * These are never selectable; they only explain an empty port list.
 * @param raw - decoded `devices` array from {@link POWERSHELL_DEVICES}.
 * @returns normalized `{ port, label, deviceId, status, problem }` entries.
 */
export function normalizeUnavailable(raw) {
  const out = []
  const seen = new Set()
  for (const entry of asArray(raw)) {
    const port = canonicalPort(entry?.port)
    if (port === '' || seen.has(port)) continue
    seen.add(port)
    out.push({
      port,
      label: cleanPortLabel(port, entry?.label),
      deviceId: textOf(entry?.deviceId),
      status: textOf(entry?.status),
      problem: textOf(entry?.problem),
    })
  }
  out.sort((a, b) => a.port.localeCompare(b.port, 'en', { numeric: true }))
  return out
}

function normalizeAdapters(raw) {
  const out = []
  const seen = new Set()
  for (const entry of asArray(raw)) {
    const adapterName = textOf(entry?.name)
    if (adapterName === '' || seen.has(adapterName)) continue
    seen.add(adapterName)
    out.push({
      name: adapterName,
      description: textOf(entry?.description),
      status: textOf(entry?.status),
      mac: textOf(entry?.mac),
      ipv4: textOf(entry?.ipv4),
      speed: textOf(entry?.speed),
      ifIndex: Number.isFinite(Number(entry?.ifIndex)) ? Number(entry.ifIndex) : undefined,
    })
  }
  const up = (adapter) => (/^up$/i.test(adapter.status) ? 0 : 1)
  out.sort((a, b) => up(a) - up(b) || a.name.localeCompare(b.name, 'zh', { numeric: true }))
  return out
}

async function enumeratePosix() {
  const ports = []
  try {
    const entries = await readdir('/dev')
    for (const entry of entries) {
      if (!/^(ttyUSB|ttyACM|ttyS)[0-9]+$/.test(entry)) continue
      ports.push({ port: `/dev/${entry}`, label: `/dev/${entry}`, deviceId: '', status: '' })
    }
  } catch {
    // a host without /dev simply reports no serial ports
  }
  const adapters = []
  try {
    for (const [adapterName, addresses] of Object.entries(networkInterfaces())) {
      const list = asArray(addresses)
      const v4 = list.filter((address) => address?.family === 'IPv4' || address?.family === 4)
      if (v4.length === 0) continue
      adapters.push({
        name: adapterName,
        description: '',
        status: v4.some((address) => !address.internal) ? 'Up' : 'Down',
        mac: textOf(v4[0]?.mac),
        ipv4: v4.map((address) => textOf(address.address)).filter((value) => value !== '').join(', '),
        speed: '',
      })
    }
  } catch {
    // network enumeration is best effort
  }
  return { ports: normalizePorts(ports), adapters: normalizeAdapters(adapters) }
}

/**
 * Enumerate serial ports and network adapters once, on this host.
 * @param signal - optional cancellation for the helper process (Windows).
 * @returns normalized `{ ports, adapters }`.
 */
export async function enumerateHardware(signal) {
  if (process.platform === 'win32') {
    const decoded = decodeEnumeratorOutput(await runPowerShell(POWERSHELL_ENUMERATE, signal))
    return { ports: normalizePorts(decoded.ports), adapters: normalizeAdapters(decoded.adapters) }
  }
  return enumeratePosix()
}

/* ------------------------------------------------------------------ */
/* Plugin                                                              */
/* ------------------------------------------------------------------ */

/**
 * Register the enumeration cache, the binding store, the Web routes, the
 * per-agent prompt section, the serial-port guard, and the `/port` command.
 * @param ctx - Host plugin context (requires `webServer`).
 */
export function apply(ctx) {
  const logger = ctx.logger ?? console
  let database = emptyStore()
  let loaded = false
  let loadPromise
  let persistChain = Promise.resolve()

  /**
   * Text the Host produces (command output, command menu copy, the model-facing
   * section) follows the UI language the Client reports with each request. The
   * Client owns the locale preference; the Host only remembers the last one.
   */
  let locale = 'zh'
  /** Re-registers `/port` after a locale switch changes its menu copy. */
  let refreshCommandText = null
  const T = () => TEXTS[locale] ?? TEXTS.zh
  const rememberLocale = (value) => {
    const id = String(value ?? '').trim().toLowerCase()
    const next = id.startsWith('en') ? 'en' : id.startsWith('zh') ? 'zh' : null
    if (next === null || next === locale) return
    locale = next
    try {
      refreshCommandText?.()
    } catch (error) {
      logger.warn(`port-lock: could not refresh the /port menu text: ${String(error?.message ?? error)}`)
    }
  }

  /** Latest enumeration result; `at` is 0 until the first attempt finishes. */
  let hardware = { at: 0, ports: [], adapters: [], error: null }
  let hardwarePromise

  /* ---------------------------------------------------------------- */
  /* store plumbing                                                    */
  /* ---------------------------------------------------------------- */

  async function load() {
    if (loaded) return database
    if (loadPromise !== undefined) return loadPromise
    loadPromise = (async () => {
      try {
        // Tolerate a BOM: people edit this file by hand and some editors add one.
        const raw = JSON.parse(stripBom(await readFile(storeFile(), 'utf8')))
        database = normalizeStore(raw)
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          logger.warn(`port-lock: could not read ${storeFile()}: ${String(error?.message ?? error)}`)
        }
        database = emptyStore()
      }
      loaded = true
      return database
    })().finally(() => {
      loadPromise = undefined
    })
    return loadPromise
  }

  function persist() {
    const snapshot = JSON.stringify(database, null, 2)
    persistChain = persistChain.then(async () => {
      const file = storeFile()
      await mkdir(resolve(file, '..'), { recursive: true })
      const temporary = `${file}.${process.pid}.tmp`
      await writeFile(temporary, snapshot, 'utf8')
      await rename(temporary, file)
    }).catch((error) => {
      logger.warn(`port-lock: could not write ${storeFile()}: ${String(error?.message ?? error)}`)
    })
    return persistChain
  }

  async function setBinding(sessionId, binding) {
    await load()
    if (binding === undefined) delete database.sessions[sessionId]
    else database.sessions[sessionId] = binding
    await persist()
  }

  /* ---------------------------------------------------------------- */
  /* enumeration cache                                                 */
  /* ---------------------------------------------------------------- */

  async function refreshHardware(force = false) {
    if (!force && hardware.at !== 0 && Date.now() - hardware.at < SNAPSHOT_TTL_MS) return hardware
    if (hardwarePromise !== undefined) return hardwarePromise
    hardwarePromise = (async () => {
      try {
        const enumerated = await enumerateHardware()
        hardware = { at: Date.now(), ...enumerated, error: null }
      } catch (error) {
        const message = String(error?.message ?? error)
        logger.warn(`port-lock: hardware enumeration failed: ${message}`)
        hardware = { ...hardware, at: Date.now(), error: message }
      }
      return hardware
    })().finally(() => {
      hardwarePromise = undefined
    })
    return hardwarePromise
  }

  /**
   * Whether the cached enumeration is recent enough to say "not detected".
   * Prompt assembly never starts a helper process: it reads the cache the
   * dialog (or the warm-up) produced, and stays quiet when that is old.
   */
  function cacheIsCurrent() {
    return hardware.at !== 0 && Date.now() - hardware.at <= PRESENCE_FRESH_MS
  }

  /**
   * Present serial devices with no registered COM port (disabled, or the driver
   * failed to start). Only the dialog asks for this: the PnP query costs a
   * couple of seconds and the live list is what the agent may use.
   */
  let unavailable = { at: 0, list: [] }
  let unavailablePromise

  async function refreshUnavailable() {
    if (process.platform !== 'win32') return []
    if (unavailable.at !== 0 && Date.now() - unavailable.at < UNAVAILABLE_TTL_MS) return unavailable.list
    if (unavailablePromise !== undefined) return unavailablePromise
    unavailablePromise = (async () => {
      try {
        const parsed = decodeEnumeratorPayload(await runPowerShell(POWERSHELL_DEVICES))
        const live = new Set(hardware.ports.map((entry) => canonicalPort(entry.port)))
        unavailable = {
          at: Date.now(),
          list: normalizeUnavailable(parsed?.devices).filter((entry) => !live.has(canonicalPort(entry.port))),
        }
      } catch (error) {
        logger.warn(`port-lock: device diagnosis failed: ${String(error?.message ?? error)}`)
        unavailable = { at: Date.now(), list: [] }
      }
      return unavailable.list
    })().finally(() => {
      unavailablePromise = undefined
    })
    return unavailablePromise
  }

  /* ---------------------------------------------------------------- */
  /* resolution                                                        */
  /* ---------------------------------------------------------------- */

  /**
   * The binding that governs this agent: its own Session first, then the root
   * Session of a subagent tree (children inherit the person's pin).
   */
  function bindingForAgent(agent) {
    const sessionId = typeof agent?.id === 'string' ? agent.id : ''
    if (sessionId === '') return undefined
    const own = database.sessions[sessionId]
    if (own !== undefined) return own
    try {
      const root = ctx.get('subagents')?.rootOf?.(agent)
      if (root !== undefined && root !== null && root.id !== sessionId) {
        return database.sessions[root.id]
      }
    } catch {
      // a non-subagent agent has no root; the pin simply does not apply
    }
    return undefined
  }

  /** Live view of one stored pin set against the current enumeration. */
  function resolveBinding(binding) {
    const fresh = cacheIsCurrent()
    const stored = Array.isArray(binding.ports) ? binding.ports : []
    const ports = stored.map((entry) => {
      let port = entry.port
      let label = entry.label ?? ''
      const deviceId = entry.deviceId ?? ''
      let matchedDevice = false
      if (deviceId !== '' && hardware.ports.length > 0) {
        const match = hardware.ports.find((candidate) => candidate.deviceId === deviceId)
        if (match !== undefined) {
          port = match.port
          label = match.label !== '' ? match.label : label
          matchedDevice = true
        }
      }
      const live = hardware.ports.find((candidate) => canonicalPort(candidate.port) === canonicalPort(port))
      let present
      // A successful scan that found nothing means "gone", not "unknown": this is
      // the case where the pin still applies and the UI must say so.
      if (fresh && hardware.error === null) present = live !== undefined
      // Another device now answers on the pinned port (swapped dongle or USB port):
      // saying so beats silently flashing the wrong board.
      let replaced
      if (fresh && !matchedDevice && live !== undefined && deviceId !== '' && live.deviceId !== '') {
        replaced = live.deviceId !== deviceId
      }
      return { port, label, deviceId, present, replaced }
    })
    let adapter = binding.adapter ?? null
    let adapterPresent
    if (adapter !== null && fresh && hardware.error === null) {
      const liveAdapter = hardware.adapters.find((entry) => entry.name === adapter.name)
      if (liveAdapter !== undefined) {
        adapter = {
          ...adapter,
          description: adapter.description || liveAdapter.description,
          ipv4: adapter.ipv4 || liveAdapter.ipv4,
          status: liveAdapter.status,
        }
      }
      adapterPresent = liveAdapter !== undefined
    }
    return { ports, adapter, adapterPresent }
  }

  function conflictsFor(sessionId) {
    const counts = new Map()
    for (const [otherId, binding] of Object.entries(database.sessions)) {
      if (otherId === sessionId) continue
      for (const entry of Array.isArray(binding.ports) ? binding.ports : []) {
        const key = canonicalPort(entry.port)
        if (key === '') continue
        const row = counts.get(key) ?? { port: entry.port, sessions: 0 }
        row.sessions += 1
        counts.set(key, row)
      }
    }
    return [...counts.values()]
  }

  async function buildSnapshot(sessionId, force, diagnose = false) {
    await load()
    const enumerated = await refreshHardware(force)
    const unavailableDevices = diagnose ? await refreshUnavailable() : []
    const binding = database.sessions[sessionId] ?? null
    return {
      sessionId,
      platform: process.platform,
      binding,
      resolved: binding === null ? null : resolveBinding(binding),
      ports: enumerated.ports,
      adapters: enumerated.adapters,
      unavailable: unavailableDevices,
      error: enumerated.error,
      conflicts: conflictsFor(sessionId),
      at: enumerated.at,
    }
  }

  /* ---------------------------------------------------------------- */
  /* command text                                                      */
  /* ---------------------------------------------------------------- */

  function promptTextFor(agent) {
    const binding = bindingForAgent(agent)
    if (binding === undefined) return ''
    const resolved = resolveBinding(binding)
    const t = T()
    const wrap = (text) => (text === '' ? '' : `${t.parenOpen}${text}${t.parenClose}`)
    const lines = [t.promptHead, t.promptIntro]
    for (const entry of resolved.ports) {
      const detail = []
      if (entry.label !== '') detail.push(entry.label)
      if (entry.present === false) detail.push(t.promptMissingNote)
      if (entry.replaced === true) detail.push(t.promptReplacedNote)
      lines.push(`- ${t.serial}${t.colon}${entry.port}${wrap(detail.join(t.detailSep))}`)
    }
    if (resolved.adapter !== null) {
      const detail = [resolved.adapter.description, resolved.adapter.ipv4 !== '' ? `IPv4 ${resolved.adapter.ipv4}` : '']
        .filter((value) => value !== undefined && value !== '')
      if (resolved.adapterPresent === false) detail.push(t.promptAdapterMissingNote)
      lines.push(`- ${t.adapter}${t.colon}${resolved.adapter.name}${wrap(detail.join(t.detailSep))}`)
    }
    lines.push(t.rulesHead)
    let rule = 1
    const portNames = resolved.ports.map((entry) => entry.port)
    if (portNames.length === 1) {
      lines.push(`${rule++}. ${fillText(t.promptOne, { names: portNames[0] })}`)
      lines.push(`${rule++}. ${fillText(t.promptParam, { first: portNames[0] })}`)
      lines.push(`${rule++}. ${t.promptRefuseOne}`)
      lines.push(`${rule++}. ${t.promptStuck}`)
    } else if (portNames.length > 1) {
      const names = portNames.join(t.listSep)
      lines.push(`${rule++}. ${fillText(t.promptSet, { count: portNames.length, names })}`)
      lines.push(`${rule++}. ${t.promptRoles}`)
      lines.push(`${rule++}. ${fillText(t.promptParam, { first: portNames[0] })}`)
      lines.push(`${rule++}. ${fillText(t.promptRefuseSet, { count: portNames.length })}`)
      lines.push(`${rule++}. ${t.promptStuck}`)
    }
    const replaced = resolved.ports.filter((entry) => entry.replaced === true).map((entry) => entry.port)
    if (replaced.length > 0) {
      lines.push(`${rule++}. ${fillText(t.promptReplaced, { ports: replaced.join(t.listSep) })}`)
    }
    if (resolved.adapter !== null) {
      const ip = resolved.adapter.ipv4 !== '' ? ` (${resolved.adapter.ipv4})` : ''
      lines.push(`${rule++}. ${fillText(t.promptAdapter, { name: resolved.adapter.name, ip })}`)
    }
    return lines.join('\n')
  }

  function describePorts() {
    const t = T()
    if (hardware.error !== null) return `${t.scanFailed}${hardware.error}`
    if (hardware.ports.length === 0) return t.noPorts
    return hardware.ports
      .map((entry) => `- ${entry.port}${entry.label !== '' ? `  ${entry.label}` : ''}`)
      .join('\n')
  }

  function describeAdapters() {
    const t = T()
    if (hardware.adapters.length === 0) return t.noAdapters
    return hardware.adapters
      .map((entry) => {
        const bits = [entry.description, entry.ipv4, entry.status].filter((value) => value !== undefined && value !== '')
        return `- ${entry.name}${bits.length > 0 ? `  ${bits.join('  ')}` : ''}`
      })
      .join('\n')
  }

  function describeBinding(sessionId) {
    const t = T()
    const binding = database.sessions[sessionId]
    if (binding === undefined) return t.statusNone
    const resolved = resolveBinding(binding)
    const wrap = (text) => (text === '' ? '' : `${t.parenOpen}${text}${t.parenClose}`)
    const lines = [t.statusHead]
    if (resolved.ports.length > 0) {
      for (const entry of resolved.ports) {
        const notes = []
        if (entry.present === false) notes.push(t.missing)
        if (entry.replaced === true) notes.push(t.replaced)
        const suffix = notes.length > 0 ? ` —— ${notes.join(t.detailSep)}` : ''
        lines.push(`- ${t.serial} ${entry.port}${wrap(entry.label)}${suffix}`)
      }
    } else {
      lines.push(`- ${t.serial}: ${t.none}`)
    }
    if (resolved.adapter !== null) {
      lines.push(`- ${t.adapter} ${resolved.adapter.name}${wrap(resolved.adapter.ipv4)}`)
    } else {
      lines.push(`- ${t.adapter}: ${t.none}`)
    }
    lines.push(t.statusHint)
    return lines.join('\n')
  }

  function findPort(query) {
    const wanted = canonicalPort(query)
    if (wanted === '') return undefined
    return hardware.ports.find((entry) => canonicalPort(entry.port) === wanted)
      ?? hardware.ports.find((entry) => entry.deviceId !== '' && entry.deviceId.toLowerCase().includes(query.toLowerCase()))
      ?? hardware.ports.find((entry) => entry.label.toLowerCase().includes(query.toLowerCase()))
  }

  function findAdapter(query) {
    const needle = String(query ?? '').trim().toLowerCase()
    if (needle === '') return undefined
    return hardware.adapters.find((entry) => entry.name.toLowerCase() === needle)
      ?? hardware.adapters.find((entry) => entry.ipv4.split(',').map((value) => value.trim()).includes(needle))
      ?? hardware.adapters.find((entry) => entry.description.toLowerCase().includes(needle))
      ?? hardware.adapters.find((entry) => entry.name.toLowerCase().includes(needle))
  }

  /**
   * Replace the session's whole port set. `entries` is already resolved against
   * the live enumeration, so the store keeps names and device ids only.
   */
  async function setPortsFor(sessionId, entries) {
    await load()
    const current = database.sessions[sessionId]
    const next = current === undefined ? {} : { ...current }
    delete next.port
    delete next.portLabel
    delete next.deviceId
    if (entries.length === 0) delete next.ports
    else next.ports = entries
    if (next.ports === undefined && next.adapter === undefined) {
      await setBinding(sessionId, undefined)
      return
    }
    next.updatedAt = new Date().toISOString()
    await setBinding(sessionId, normalizeBinding(next))
  }

  async function setAdapterFor(sessionId, adapterName) {
    await load()
    const current = database.sessions[sessionId]
    const next = current === undefined ? {} : { ...current }
    if (adapterName === null) {
      delete next.adapter
    } else {
      const found = findAdapter(adapterName)
      if (found === undefined) throw new ApiError('adapter/not-found', `没有找到网口「${adapterName}」`)
      next.adapter = {
        name: found.name,
        description: found.description,
        ipv4: found.ipv4,
        mac: found.mac,
      }
    }
    if (next.ports === undefined && next.adapter === undefined) {
      await setBinding(sessionId, undefined)
      return
    }
    next.updatedAt = new Date().toISOString()
    await setBinding(sessionId, normalizeBinding(next))
  }

  /* ---------------------------------------------------------------- */
  /* Web routes                                                        */
  /* ---------------------------------------------------------------- */

  async function dispatch(method, payload) {
    const sessionId = textOf(payload?.sessionId)
    // Every Client request carries the active UI language; the command menu,
    // command output, guard refusals and prompt section follow it.
    rememberLocale(payload?.locale)
    if (method === 'locale') {
      return { locale, sessionId: sessionId === '' ? null : sessionId }
    }
    if (sessionId === '') throw new ApiError('bad-request', 'sessionId is required')
    switch (method) {
      case 'snapshot':
        return buildSnapshot(sessionId, false, payload?.diagnose === true)
      case 'refresh':
        return buildSnapshot(sessionId, true, payload?.diagnose === true)
      case 'set': {
        await load()
        if (Object.hasOwn(payload, 'ports') || Object.hasOwn(payload, 'port')) {
          const raw = Object.hasOwn(payload, 'ports')
            ? payload.ports
            : (payload.port === null || payload.port === undefined ? [] : [payload.port])
          const list = raw === null ? [] : (Array.isArray(raw) ? raw : [raw])
          // A port that is pinned but currently unplugged is not enumerable; keep
          // its stored entry so editing the rest of the set does not drop it.
          const stored = new Map(
            (database.sessions[sessionId]?.ports ?? []).map((entry) => [canonicalPort(entry.port), entry]),
          )
          const entries = []
          const seen = new Set()
          for (const item of list) {
            const query = textOf(item)
            if (query === '') continue
            const found = findPort(query)
            const key = canonicalPort(found?.port ?? query)
            if (key === '') continue
            if (seen.has(key)) continue
            if (entries.length >= MAX_PORTS) {
              throw new ApiError('bad-request', `一个会话最多锁定 ${MAX_PORTS} 个串口`)
            }
            if (found !== undefined) {
              entries.push({ port: found.port, label: found.label, deviceId: found.deviceId })
            } else {
              const kept = stored.get(key)
              if (kept === undefined) {
                throw new ApiError('port/not-found', `没有找到串口「${query}」；刷新后再试`)
              }
              entries.push({ ...kept })
            }
            seen.add(key)
          }
          await setPortsFor(sessionId, entries)
        }
        if (Object.hasOwn(payload, 'adapter')) {
          await setAdapterFor(sessionId, payload.adapter === null ? null : textOf(payload.adapter))
        }
        return buildSnapshot(sessionId, false)
      }
      case 'clear':
        await setBinding(sessionId, undefined)
        return buildSnapshot(sessionId, false)
      default:
        throw new ApiError('not-found', `unknown port-lock API method "${method}"`, 404)
    }
  }

  const API_ROUTES = [
    { method: 'snapshot', path: `${API_PREFIX}/snapshot` },
    { method: 'refresh', path: `${API_PREFIX}/refresh` },
    { method: 'set', path: `${API_PREFIX}/set` },
    { method: 'clear', path: `${API_PREFIX}/clear` },
    { method: 'locale', path: `${API_PREFIX}/locale` },
  ]

  const connection = ctx.get('connection')
  if (connection?.fetch?.register !== undefined) {
    ctx.effect(() => {
      const disposers = API_ROUTES.map((route) => connection.fetch.register({
        path: route.path,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            const payload = await readWebJson(request)
            return jsonResponse(await dispatch(route.method, payload))
          } catch (error) {
            return errorResponse(error)
          }
        },
      }))
      return async () => {
        await Promise.allSettled(disposers.map((dispose) => dispose()))
      }
    }, 'port-lock: API routes')
  } else {
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: async (request, response) => {
        if (!trustedNodeRequest(request)) {
          writeNodeJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
          return
        }
        const url = new URL(request.url ?? '/', 'http://dsh.internal')
        const method = url.pathname.startsWith(`${API_PREFIX}/`)
          ? url.pathname.slice(API_PREFIX.length + 1)
          : undefined
        if (method === undefined || method.includes('/') || !API_ROUTES.some((route) => route.method === method)) {
          writeNodeJson(response, 404, { ok: false, error: { code: 'not-found', message: 'unknown route' } })
          return
        }
        try {
          const payload = await readNodeJson(request)
          writeNodeJson(response, 200, { ok: true, value: await dispatch(method, payload) })
        } catch (error) {
          writeNodeError(response, error)
        }
      },
    }), 'port-lock: API fallback route')
  }

  /* ---------------------------------------------------------------- */
  /* prompt + guard + command                                          */
  /* ---------------------------------------------------------------- */

  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => scope.systemPrompt.section({
      name: PROMPT_SECTION,
      order: 950,
      text: (context) => {
        try {
          return promptTextFor(context?.agent ?? context?.scope)
        } catch (error) {
          logger.warn(`port-lock: prompt section failed: ${String(error?.message ?? error)}`)
          return ''
        }
      },
    }), 'port-lock: session prompt section')
  })

  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.guard((exec) => {
      try {
        return guardExecution(exec)
      } catch (error) {
        logger.warn(`port-lock: tool guard failed: ${String(error?.message ?? error)}`)
        return undefined
      }
    }), 'port-lock: serial port guard')

    function guardExecution(exec) {
      const agent = exec?.agent
      if (agent === undefined || agent === null) return undefined
      const toolName = String(exec?.name ?? '')
      if (!GUARDED_TOOLS.includes(toolName)) return undefined
      const binding = bindingForAgent(agent)
      if (binding === undefined || binding.ports === undefined) return undefined
      const text = typeof exec.arguments === 'string' ? exec.arguments : JSON.stringify(exec.arguments ?? null)
      if (typeof text !== 'string' || text === '') return undefined
      const resolved = resolveBinding(binding)
      const locked = resolved.ports.map((entry) => entry.port).filter((entry) => entry !== '')
      if (locked.length === 0) return undefined
      const t = T()
      const lockedText = locked.join(t.listSep)
      if (looksLikePortScan(text)) {
        return denial(fillText(t.scanRefusal, { names: lockedText, first: locked[0] }))
      }
      const allowed = new Set(locked.map((entry) => canonicalPort(entry)))
      const wrong = mentionedPorts(text).filter((entry) => !allowed.has(canonicalPort(entry)))
      if (wrong.length === 0) return undefined
      return denial(fillText(t.portRefusal, { names: lockedText, wrong: wrong.join(t.listSep) }))
    }

    function denial(reason) {
      return {
        reason,
        info: { name: 'port-lock', code: 'SERIAL_PORT_LOCKED', reason },
      }
    }
  })

  ctx.inject(['commands'], (scope) => {
    const portHandler = async ({ agent, rawInput }) => {
      const t = T()
      const sessionId = typeof agent?.id === 'string' ? agent.id : ''
      if (sessionId === '') return { kind: 'error', text: t.statusNone }
      await load()
      const args = String(rawInput ?? '').trim().split(/\s+/).filter((token) => token !== '')
      if (args.length === 0) return { kind: 'success', text: describeBinding(sessionId) }
      const head = args[0].toLowerCase()
      const missingText = (missing) => `${t.errPortMissing}${t.colon}${missing.join(t.listSep)}\n${t.availablePorts}\n${describePorts()}`
      if (['off', 'none', 'clear', 'reset', '解除', '取消', '-'].includes(head)) {
        await setBinding(sessionId, undefined)
        return { kind: 'success', text: t.cleared }
      }
      if (['list', 'ls', '列表'].includes(head)) {
        await refreshHardware(true)
        return { kind: 'success', text: `${t.serial}${t.colon}\n${describePorts()}\n\n${t.adapter}${t.colon}\n${describeAdapters()}` }
      }
      await refreshHardware(false)
      const currentPorts = () => {
        const binding = database.sessions[sessionId]
        return Array.isArray(binding?.ports) ? binding.ports.map((entry) => ({ ...entry })) : []
      }
      const resolveTokens = (tokens) => {
        const resolved = []
        const missing = []
        for (const token of tokens) {
          const found = findPort(token)
          if (found === undefined) missing.push(token)
          else resolved.push({ port: found.port, label: found.label, deviceId: found.deviceId })
        }
        return { resolved, missing }
      }
      try {
        if (['net', 'nic', '网口', '网络'].includes(head)) {
          const query = args.slice(1).join(' ')
          if (query === '') return { kind: 'error', text: t.errGiveAdapter }
          if (['off', 'none', 'clear', '解除', '取消'].includes(query.toLowerCase())) {
            await setAdapterFor(sessionId, null)
            return { kind: 'success', text: describeBinding(sessionId) }
          }
          try {
            await setAdapterFor(sessionId, query)
          } catch {
            return { kind: 'error', text: `${t.errAdapterMissing}${t.colon}${query}` }
          }
          return { kind: 'success', text: describeBinding(sessionId) }
        }
        if (['add', '添加'].includes(head)) {
          const tokens = args.slice(1)
          if (tokens.length === 0) return { kind: 'error', text: t.errGiveAdd }
          const { resolved, missing } = resolveTokens(tokens)
          if (missing.length > 0) return { kind: 'error', text: missingText(missing) }
          const entries = currentPorts()
          const seen = new Set(entries.map((entry) => canonicalPort(entry.port)))
          for (const entry of resolved) {
            const key = canonicalPort(entry.port)
            if (seen.has(key)) continue
            if (entries.length >= MAX_PORTS) {
              return { kind: 'error', text: fillText(t.errMaxPorts, { max: MAX_PORTS }) }
            }
            seen.add(key)
            entries.push(entry)
          }
          await setPortsFor(sessionId, entries)
          return { kind: 'success', text: describeBinding(sessionId) }
        }
        if (['rm', 'remove', 'delete', '删除', '移除'].includes(head)) {
          const tokens = args.slice(1)
          if (tokens.length === 0) return { kind: 'error', text: t.errGiveRemove }
          const { resolved, missing } = resolveTokens(tokens)
          if (missing.length > 0) return { kind: 'error', text: missingText(missing) }
          const drop = new Set(resolved.map((entry) => canonicalPort(entry.port)))
          const entries = currentPorts().filter((entry) => !drop.has(canonicalPort(entry.port)))
          await setPortsFor(sessionId, entries)
          return { kind: 'success', text: describeBinding(sessionId) }
        }
        // Bare tokens replace the whole port set: `/port COM5 COM6`.
        const { resolved, missing } = resolveTokens(args)
        if (missing.length > 0 || resolved.length === 0) return { kind: 'error', text: missingText(missing) }
        const entries = []
        const seen = new Set()
        for (const entry of resolved) {
          const key = canonicalPort(entry.port)
          if (seen.has(key)) continue
          seen.add(key)
          entries.push(entry)
          if (entries.length > MAX_PORTS) {
            return { kind: 'error', text: fillText(t.errMaxPorts, { max: MAX_PORTS }) }
          }
        }
        await setPortsFor(sessionId, entries)
        return { kind: 'success', text: describeBinding(sessionId) }
      } catch (error) {
        return { kind: 'error', text: String(error?.message ?? error) }
      }
    }

    let commandDisposer = null
    const registerCommand = () => {
      const t = T()
      commandDisposer = scope.effect(() => scope.commands.register({
        name: 'port',
        description: t.cmdDescription,
        input: { hint: t.cmdHint },
        handler: portHandler,
      }), 'port-lock: /port command')
    }
    registerCommand()
    // The menu copy is static per registration, so a locale switch re-registers.
    refreshCommandText = () => {
      if (commandDisposer !== null) {
        try { commandDisposer() } catch { }
        commandDisposer = null
      }
      registerCommand()
    }
    scope.effect(() => () => {
      refreshCommandText = null
      if (commandDisposer !== null) {
        try { commandDisposer() } catch { }
        commandDisposer = null
      }
    }, 'port-lock: /port command cleanup')
  })

  // Warm the cache once so the first prompt and the first dialog are fast, and
  // read the store at apply time: the prompt section and the guard are
  // synchronous, so a resumed Session's pin must already be in memory.
  void load()
  void refreshHardware(false)
}

/* ------------------------------------------------------------------ */
/* HTTP plumbing                                                       */
/* ------------------------------------------------------------------ */

class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

function sanitizeError(error) {
  if (error instanceof ApiError) {
    return { status: error.status, body: { ok: false, error: { code: error.code, message: error.message } } }
  }
  return {
    status: 500,
    body: { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error) } },
  }
}

function jsonResponse(value) {
  return Response.json({ ok: true, value })
}

function errorResponse(error) {
  const result = sanitizeError(error)
  return Response.json(result.body, { status: result.status })
}

async function readWebJson(request) {
  const length = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(length) && length > BODY_LIMIT) {
    throw new ApiError('bad-request', 'request body is too large', 413)
  }
  const text = await request.text()
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError('bad-request', 'request body is not valid JSON')
  }
}

function writeNodeJson(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

function writeNodeError(response, error) {
  const result = sanitizeError(error)
  writeNodeJson(response, result.status, result.body)
}

async function readNodeJson(request) {
  const chunks = []
  let total = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    total += buffer.length
    if (total > BODY_LIMIT) throw new ApiError('bad-request', 'request body is too large', 413)
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError('bad-request', 'request body is not valid JSON')
  }
}

function trustedNodeRequest(request) {
  const host = request.headers.host
  if (typeof host !== 'string' || host === '') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  if (origin !== undefined) {
    try {
      if (new URL(origin).host !== hostUrl.host) return false
    } catch {
      return false
    }
  }
  return true
}
