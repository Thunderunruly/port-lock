/**
 * Offline checks for the Host half of `dsh-port-lock`.
 *
 * These run with plain Node (no DSH process): pure helpers, the store shape,
 * and — on Windows — one real enumeration of this machine's ports and adapters.
 * Run with `node --test test/host.check.mjs`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import {
  apply,
  canonicalPort,
  cleanPortLabel,
  decodeEnumeratorOutput,
  enumerateHardware,
  GUARDED_TOOLS,
  looksLikePortScan,
  mentionedPorts,
  normalizeBinding,
  normalizeStore,
  normalizeUnavailable,
  POWERSHELL_ENUMERATE,
  shortDeviceId,
  storeFile,
  stripBom,
} from '../index.js'

const run = promisify(execFile)

test('canonicalPort normalizes COM spellings and POSIX ttys', () => {
  assert.equal(canonicalPort('com5'), 'COM5')
  assert.equal(canonicalPort('COM05'), 'COM5')
  assert.equal(canonicalPort(' COM12 '), 'COM12')
  assert.equal(canonicalPort('/dev/ttyUSB0'), '/dev/ttyusb0')
  assert.equal(canonicalPort(''), '')
  assert.equal(canonicalPort(undefined), '')
})

test('mentionedPorts finds every concrete port and nothing vague', () => {
  assert.deepEqual(
    mentionedPorts('esptool -p COM5 --baud 115200 && cat /dev/ttyUSB0'),
    ['COM5', '/dev/ttyusb0'],
  )
  assert.deepEqual(mentionedPorts('echo "use the COM port"'), [])
  assert.deepEqual(mentionedPorts('COMM3 is not a port'), [])
  assert.deepEqual(mentionedPorts('COM05 COM5'), ['COM5'])
})

test('looksLikePortScan recognizes enumeration but not ordinary use', () => {
  assert.equal(looksLikePortScan('[System.IO.Ports.SerialPort]::GetPortNames()'), true)
  assert.equal(looksLikePortScan('python -c "import serial.tools.list_ports"'), true)
  assert.equal(looksLikePortScan('Get-CimInstance Win32_PnPEntity'), true)
  assert.equal(looksLikePortScan('Get-PnpDevice -Class Ports'), true)
  assert.equal(looksLikePortScan('esptool.py -p COM5 write_flash 0x0 app.bin'), false)
  assert.equal(looksLikePortScan('idf.py -p /dev/ttyUSB0 flash'), false)
})

test('decodeEnumeratorOutput reads the base64 payload the script prints', () => {
  const payload = {
    ports: [{ port: 'COM5', label: 'USB-SERIAL CH340 (COM5)', deviceId: 'USB\\VID_1A86', status: 'OK' }],
    adapters: [{ name: '以太网', description: 'Intel(R) I219-V', status: 'Up', ipv4: '192.168.1.20' }],
  }
  const line = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
  const decoded = decodeEnumeratorOutput(`noise\n${line}\n`)
  assert.equal(decoded.ports[0].port, 'COM5')
  assert.equal(decoded.adapters[0].name, '以太网')
})

test('decodeEnumeratorOutput accepts single-object arrays and rejects junk', () => {
  const single = Buffer.from(JSON.stringify({ ports: { port: 'COM3' }, adapters: null }), 'utf8').toString('base64')
  assert.equal(decodeEnumeratorOutput(single).ports.length, 1)
  assert.throws(() => decodeEnumeratorOutput(''), /printed nothing/)
  assert.throws(() => decodeEnumeratorOutput('not-base64-json'), /not JSON/)
})

test('shortDeviceId keeps the tail of a PnP instance id', () => {
  assert.equal(shortDeviceId('USB\\VID_1A86&PID_7523\\5&2B3D4F&0&2'), '5&2B3D4F&0&2')
  assert.equal(shortDeviceId(''), '')
})

test('cleanPortLabel drops the redundant COM suffix only for the same port', () => {
  assert.equal(cleanPortLabel('COM9', 'USB-SERIAL CH340 (COM9)'), 'USB-SERIAL CH340')
  assert.equal(cleanPortLabel('COM9', 'USB-SERIAL CH340 (COM12)'), 'USB-SERIAL CH340 (COM12)')
  assert.equal(cleanPortLabel('COM9', 'USB 串行设备 (COM09)'), 'USB 串行设备')
  assert.equal(cleanPortLabel('/dev/ttyUSB0', 'USB-SERIAL CH340 (/dev/ttyUSB0)'), 'USB-SERIAL CH340')
  assert.equal(cleanPortLabel('COM9', ''), '')
})

test('the guarded tool set covers every command carrier', () => {
  for (const tool of ['bash', 'pwsh', 'terminal_open', 'terminal_send']) {
    assert.ok(GUARDED_TOOLS.includes(tool), tool)
  }
  // Delegation prompts may quote logs mentioning other ports; the child's own
  // command calls stay guarded, so the prompt itself must not be refused.
  for (const tool of ['subagent', 'workflow', 'read', 'write']) {
    assert.equal(GUARDED_TOOLS.includes(tool), false, tool)
  }
})

test('the store lives under DSH_HOME and keeps a stable name', () => {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = 'C:\\tmp\\dsh-home'
  try {
    assert.match(storeFile(), /storages[\\/]port-lock[\\/]bindings\.json$/)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

test('enumerateHardware returns sorted, normalized hardware', async () => {
  const hardware = await enumerateHardware()
  assert.ok(Array.isArray(hardware.ports))
  assert.ok(Array.isArray(hardware.adapters))
  for (const port of hardware.ports) {
    assert.equal(port.port, canonicalPort(port.port))
    assert.equal(typeof port.deviceId, 'string')
  }
  for (const adapter of hardware.adapters) {
    assert.equal(typeof adapter.name, 'string')
    assert.equal(typeof adapter.ipv4, 'string')
  }
  assert.ok(hardware.adapters.length > 0, 'every machine has at least one network adapter')
})

test('the Windows enumerator enriches a live port from the registry', { skip: process.platform !== 'win32' }, async () => {
  // Stub the live-port list: this machine currently has no serial device
  // attached, so the registry walk would return nothing to enrich.
  const script = POWERSHELL_ENUMERATE.replace(
    '@([System.IO.Ports.SerialPort]::GetPortNames())',
    "@('COM9')",
  )
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await run('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded,
  ], { timeout: 30_000, windowsHide: true })
  const decoded = decodeEnumeratorOutput(stdout)
  assert.equal(decoded.ports.length, 1)
  assert.equal(decoded.ports[0].port, 'COM9')
  const adapters = decoded.adapters.length === 1 ? [decoded.adapters[0]] : decoded.adapters
  assert.ok(adapters.length > 0, 'the enumerator still reports adapters')
  for (const adapter of adapters) assert.ok(typeof adapter.name === 'string')
})

test('normalizeBinding keeps a usable pin and rejects an empty one', () => {
  const legacy = normalizeBinding({
    port: 'com09',
    portLabel: 'USB-SERIAL CH340 (COM9)',
    deviceId: 'VID_1A86&PID_7523/5&1e409185&0&2',
    adapter: { name: '以太网', description: 'Intel(R) I219-V', ipv4: '192.168.1.20', mac: 'AA-BB' },
    updatedAt: '2026-12-03T02:00:00.000Z',
  })
  assert.deepEqual(legacy.ports, [{ port: 'COM9', label: 'USB-SERIAL CH340 (COM9)', deviceId: 'VID_1A86&PID_7523/5&1e409185&0&2' }])
  assert.equal(legacy.adapter.name, '以太网')

  const multi = normalizeBinding({
    ports: [{ port: 'COM5' }, { port: 'com06', label: 'CH340' }, { port: 'COM05' }, { port: '' }],
    updatedAt: '2026-12-03T02:00:00.000Z',
  })
  assert.deepEqual(multi.ports.map((entry) => entry.port), ['COM5', 'COM6'])
  assert.equal(multi.ports[1].label, 'CH340')

  assert.equal(normalizeBinding({ port: '' }), undefined)
  assert.equal(normalizeBinding({ ports: [] }), undefined)
  assert.equal(normalizeBinding(null), undefined)
})

test('normalizeStore drops expired and unusable records', () => {
  const now = Date.now()
  const recent = new Date(now - 1000).toISOString()
  const old = new Date(now - 40 * 24 * 60 * 60 * 1000).toISOString()
  const store = normalizeStore({
    sessions: {
      a: { port: 'COM3', updatedAt: old },
      b: { port: 'COM5', updatedAt: recent },
      c: { nothing: true },
      d: { port: '', adapter: { name: '' } },
    },
  })
  assert.deepEqual(Object.keys(store.sessions), ['b'])
  assert.equal(store.version, 1)
})

test('stripBom keeps a hand-edited store readable', () => {
  assert.equal(stripBom('\uFEFF{"version":1}'), '{"version":1}')
  assert.equal(stripBom('{"version":1}'), '{"version":1}')
  assert.deepEqual(normalizeStore(JSON.parse(stripBom('\uFEFF{"sessions":{}}'))).sessions, {})
})

test('normalizeUnavailable keeps the port identity and its status', () => {
  const list = normalizeUnavailable([
    { port: 'com09', label: 'USB-SERIAL CH340 (COM9)', status: 'Error', problem: 'CM_PROB_DISABLED' },
    { port: 'COM9', label: 'duplicate' },
    { port: '' },
    { port: 'COM12', label: 'USB 串行设备 (COM12)', status: 'OK', problem: 'CM_PROB_NONE' },
  ])
  assert.deepEqual(list.map((entry) => entry.port), ['COM9', 'COM12'])
  assert.equal(list[0].label, 'USB-SERIAL CH340')
  assert.equal(list[0].problem, 'CM_PROB_DISABLED')
  assert.equal(list[0].status, 'Error')
  assert.equal(list[1].label, 'USB 串行设备')
})

/* ------------------------------------------------------------------ */
/* apply() wiring, against a fake Cordis context                       */
/* ------------------------------------------------------------------ */

function makeHostContext() {
  const captured = { routes: [], sections: [], guards: [], commands: [], effects: [] }
  const services = {
    connection: undefined,
    webServer: {
      register(route) {
        captured.routes.push(route)
        return () => {}
      },
    },
    systemPrompt: {
      section(section) {
        captured.sections.push(section)
        return () => {}
      },
    },
    tools: {
      guard(fn) {
        captured.guards.push(fn)
        return () => {}
      },
    },
    commands: {
      register(definition) {
        captured.commands.push(definition)
        return () => {}
      },
    },
    subagents: { rootOf: () => undefined },
  }
  const ctx = {
    logger: { warn() {}, info() {}, error() {} },
    ...services,
    get: (name) => services[name],
    on: () => () => {},
    effect: (fn) => {
      const disposer = fn()
      captured.effects.push(disposer)
      return disposer
    },
    inject: (_deps, callback) => callback(ctx),
  }
  return { ctx, captured }
}

function nodeRequest(path, payload) {
  return {
    url: path,
    headers: { host: '127.0.0.1:56694', origin: 'http://127.0.0.1:56694' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(payload))
    },
  }
}

async function callRoute(handler, path, payload) {
  let response
  const finished = new Promise((resolve) => {
    response = {
      status: 0,
      writeHead(status) {
        this.status = status
      },
      end(body) {
        resolve({ status: this.status, body: JSON.parse(body) })
      },
    }
  })
  const run = handler(nodeRequest(path, payload), response)
  const settled = await finished
  await run
  return settled
}

test('apply() pins one Session: prompt section, guard, /port and the API', async () => {
  const home = await mkdtemp(join(tmpdir(), 'port-lock-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const sessionId = 'session-fake-1'
  try {
    await mkdir(join(home, 'storages', 'port-lock'), { recursive: true })
    await writeFile(storeFile(), JSON.stringify({
      version: 1,
      sessions: {
        [sessionId]: {
          ports: [
            { port: 'COM5', label: 'USB-SERIAL CH340', deviceId: 'VID_1A86&PID_7523/5&1e409185&0&2' },
            { port: 'COM6', label: 'USB-SERIAL CH340' },
          ],
          updatedAt: new Date().toISOString(),
        },
        'session-legacy': {
          port: 'COM3',
          updatedAt: new Date().toISOString(),
        },
        'session-other': {
          port: 'COM7',
          updatedAt: new Date().toISOString(),
        },
      },
    }), 'utf8')

    const { ctx, captured } = makeHostContext()
    apply(ctx)
    // apply() reads the store without blocking the plugin; give the read a moment.
    await new Promise((resolve) => setTimeout(resolve, 100))

    assert.equal(captured.sections.length, 1)
    const section = captured.sections[0]
    assert.equal(section.name, 'port-lock:session')
    const pinned = section.text({ agent: { id: sessionId } })
    assert.match(pinned, /COM5/)
    assert.match(pinned, /COM6/)
    assert.match(pinned, /只能用这 2 个串口/)
    assert.doesNotMatch(pinned, /COM7/)
    // A record written before multi-port support still pins its single port.
    assert.match(section.text({ agent: { id: 'session-legacy' } }), /COM3/)
    assert.equal(section.text({ agent: { id: 'session-unpinned' } }), '')

    assert.equal(captured.guards.length, 1)
    const guard = captured.guards[0]
    const denied = guard({ name: 'bash', agent: { id: sessionId }, arguments: { command: 'esptool -p COM9' } })
    assert.ok(denied && /COM9/.test(denied.reason), 'another serial port is refused')
    assert.equal(guard({ name: 'bash', agent: { id: sessionId }, arguments: { command: 'esptool -p COM5 write_flash' } }), undefined)
    assert.equal(guard({ name: 'bash', agent: { id: sessionId }, arguments: { command: 'cat COM6 < /dev/null' } }), undefined)
    assert.ok(guard({ name: 'pwsh', agent: { id: sessionId }, arguments: { command: 'Get-PnpDevice -Class Ports' } }))
    assert.equal(guard({ name: 'read', agent: { id: sessionId }, arguments: { file_path: 'notes/COM9.md' } }), undefined)
    assert.equal(guard({ name: 'bash', agent: { id: 'session-unpinned' }, arguments: { command: 'COM9' } }), undefined)

    assert.equal(captured.commands.length, 1)
    const command = captured.commands[0]
    assert.equal(command.name, 'port')
    const status = await command.handler({ agent: { id: sessionId }, rawInput: '' })
    assert.match(status.text, /COM5/)
    assert.match(status.text, /COM6/)
    const off = await command.handler({ agent: { id: 'session-legacy' }, rawInput: 'off' })
    assert.match(off.text, /已解除/)

    const route = captured.routes[0]
    assert.equal(route.path, '/api/port-lock')
    const snapshot = await callRoute(route.handler, '/api/port-lock/snapshot', { sessionId })
    assert.equal(snapshot.status, 200)
    assert.equal(snapshot.body.ok, true)
    assert.deepEqual(snapshot.body.value.binding.ports.map((entry) => entry.port), ['COM5', 'COM6'])
    assert.ok(Array.isArray(snapshot.body.value.ports))
    assert.deepEqual(snapshot.body.value.conflicts, [{ port: 'COM7', sessions: 1 }])

    const cleared = await callRoute(route.handler, '/api/port-lock/clear', { sessionId })
    assert.equal(cleared.body.value.binding, null)
    const stored = JSON.parse(await readFile(storeFile(), 'utf8'))
    assert.equal(stored.sessions[sessionId], undefined)
    assert.ok(stored.sessions['session-other'], 'other sessions keep their pins')

    // The Client reports its UI language with each request; the command menu,
    // command output, guard refusals and prompt section switch with it.
    const english = await callRoute(route.handler, '/api/port-lock/locale', { locale: 'en' })
    assert.equal(english.body.value.locale, 'en')
    assert.match(section.text({ agent: { id: 'session-other' } }), /pinned to this session/)
    const deniedEn = captured.guards[0]({ name: 'bash', agent: { id: 'session-other' }, arguments: { command: 'esptool -p COM9' } })
    assert.match(deniedEn.reason, /Use only COM7/)
    assert.equal(captured.commands.length, 2, 'the command menu copy is re-registered')
    const commandEn = captured.commands[1]
    assert.match(commandEn.description, /Pin the serial ports/)
    const addErr = await commandEn.handler({ agent: { id: 'session-other' }, rawInput: 'add COM7' })
    assert.match(addErr.text, /Serial port not found/)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})
