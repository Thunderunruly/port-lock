/**
 * Client half of `dsh-port-lock`.
 *
 * One compact control in the composer tool row (`conversation.input.left`) and
 * one dialog: pick the serial port and network adapter this Session may use.
 * The control carries the lock state, so a glance at the composer answers
 * "which COM port is this conversation on?".
 *
 * The dialog is written with plain elements and theme tokens rather than the
 * host UI primitives: a primitive change must not blank the slot, so only the
 * look (row geometry, type sizes, radius, hover) is copied from host chrome.
 */
window.__ModuleLoader__.load({
  id: 'dsh-port-lock',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'port-lock'
    const API = '/api/port-lock'
    let ReactDOM = null
    try {
      ReactDOM = require('react-dom')
    } catch {
      // Older compositions may not expose react-dom; the dialog still renders
      // in place, just without a portal to the document body.
    }

    /* ---------------------------------------------------------------- */
    /* localisation                                                      */
    /* ---------------------------------------------------------------- */

    const DICT = {
      zh: {
        'chip.lock': '串口/网口',
        'chip.tip': '锁定本会话使用的串口与网口',
        'chip.tipLocked': '本会话已锁定：{ports}',
        'chip.serialPart': '串口 {port}',
        'chip.networkPart': '网口 {name}',
        'dialog.title': '串口与网口',
        'dialog.subtitle': '只影响当前会话。选完立即生效：串口可多选（例如发送口和接收口），锁定的串口之外会被工具守卫拒绝；网口写进系统提示。',
        'dialog.close': '关闭',
        'dialog.done': '完成',
        'dialog.refresh': '刷新',
        'dialog.refreshing': '刷新中…',
        'dialog.hint': '锁定串口后，命令里出现锁定之外的 COM 口会被拒绝执行。',
        'section.serial': '串口',
        'section.network': '网口',
        'section.serialDesc': '当前：{value}',
        'section.networkDesc': '当前：{value}',
        'section.serialEmpty': '没有发现可用串口。插上设备后点「刷新」。',
        'section.networkEmpty': '没有发现网口。',
        'row.none': '不锁定',
        'row.noneSerial': '允许智能体自行枚举串口',
        'row.noneNetwork': '不限制网口',
        'row.inUse': '另一会话在用',
        'row.missing': '未检测到',
        'row.replaced': '设备已更换',
        'row.disabled': '已禁用',
        'row.driverError': '驱动错误',
        'row.unavailable': '未注册',
        'row.unavailableHintItem': '检测到设备，但系统没有注册 COM 口',
        'section.unavailableHint': '检测到 {count} 个串口设备，但系统没有注册 COM 口（已禁用或驱动异常）。在设备管理器里启用或修复后点「刷新」。',
        'row.confirmInUse': '再点一次确认',
        'state.enumError': '接口枚举失败：{message}',
        'error.portNotFound': '这个串口已经不可用了，刷新后再试。',
        'error.adapterNotFound': '这个网口已经不可用了，刷新后再试。',
        'row.device': '设备 {id}',
        'state.loading': '正在读取串口与网口…',
        'state.error': '读取失败：{message}',
        'state.refreshing': '刷新中…',
        'common.none': '未锁定',
        'common.joiner': '，',
        'common.generic': '未知错误',
      },
      en: {
        'chip.lock': 'Serial/network',
        'chip.tip': 'Pin the serial port and network adapter for this session',
        'chip.tipLocked': 'This session is pinned to: {ports}',
        'chip.serialPart': 'serial {port}',
        'chip.networkPart': 'network {name}',
        'dialog.title': 'Serial port and network',
        'dialog.subtitle': 'Applies to this session. Changes apply immediately: pick one or more serial ports (send + receive, for example); commands naming any other COM port are refused. The adapter is written into the prompt.',
        'dialog.close': 'Close',
        'dialog.done': 'Done',
        'dialog.refresh': 'Refresh',
        'dialog.refreshing': 'Refreshing…',
        'dialog.hint': 'While serial ports are pinned, commands naming any other COM port are refused.',
        'section.serial': 'Serial port',
        'section.network': 'Network adapter',
        'section.serialDesc': 'Current: {value}',
        'section.networkDesc': 'Current: {value}',
        'section.serialEmpty': 'No serial port found. Connect the device, then refresh.',
        'section.networkEmpty': 'No network adapter found.',
        'row.none': 'Not pinned',
        'row.noneSerial': 'Let the agent enumerate ports itself',
        'row.noneNetwork': 'Do not restrict the adapter',
        'row.inUse': 'Used by another session',
        'row.missing': 'Not detected',
        'row.replaced': 'Different device',
        'row.disabled': 'Disabled',
        'row.driverError': 'Driver error',
        'row.unavailable': 'Not registered',
        'row.unavailableHintItem': 'Device present, but no COM port is registered',
        'section.unavailableHint': 'Found {count} serial device(s) with no registered COM port (disabled or driver error). Enable or repair them in Device Manager, then refresh.',
        'row.confirmInUse': 'Click again to confirm',
        'state.enumError': 'Interface scan failed: {message}',
        'error.portNotFound': 'That serial port is gone. Refresh and try again.',
        'error.adapterNotFound': 'That adapter is gone. Refresh and try again.',
        'row.device': 'Device {id}',
        'state.loading': 'Reading serial ports and network adapters…',
        'state.error': 'Could not read: {message}',
        'state.refreshing': 'Refreshing…',
        'common.none': 'Not pinned',
        'common.joiner': ', ',
        'common.generic': 'Unknown error',
      },
    }

    const CSS = `
.pl-root{display:inline-flex;min-width:0;flex:none}
.pl-chip{display:inline-flex;align-items:center;gap:5px;height:28px;max-width:150px;padding:0 7px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap;flex:none;outline:none}
.pl-chip:hover,.pl-chip:focus-visible,.pl-chip.is-open{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.pl-chip.is-locked{color:var(--dsw-alias-label-primary)}
.pl-chip:disabled{opacity:.55;cursor:default}
.pl-chip-icon{width:16px;height:16px;display:block;flex:none}
.pl-chip-port{min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:12px;font-weight:500;letter-spacing:.01em}
.pl-chip-dot{width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-brand-primary);flex:none}
.pl-overlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:24px;background:rgba(0,0,0,.45)}
.pl-dialog{box-sizing:border-box;display:flex;flex-direction:column;width:min(560px,calc(100vw - 32px));max-height:min(680px,calc(100vh - 64px));overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border-radius:var(--dsw-radius-lg,14px);box-shadow:var(--dsw-elevation-prominent,0 12px 32px rgba(0,0,0,.3));outline:none}
.pl-dialog *{box-sizing:border-box}
.pl-header{display:flex;align-items:flex-start;gap:12px;padding:18px 18px 12px;flex:none}
.pl-header-text{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}
.pl-title{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:22px}
.pl-subtitle{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pl-icon-button{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;flex:none}
.pl-icon-button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.pl-icon{width:16px;height:16px;display:block}
.pl-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:0 18px 4px;scrollbar-width:thin}
.pl-section{padding:6px 0 10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pl-section:first-child{border-top:none;padding-top:0}
.pl-section-head{display:flex;align-items:baseline;gap:8px;padding:8px 0 2px}
.pl-section-title{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px}
.pl-section-count{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.pl-section-desc{margin:0 0 6px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pl-row{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:7px 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:inherit;text-align:left;cursor:pointer;font:inherit}
.pl-row:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pl-row:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.pl-row.is-selected{background:var(--dsw-alias-bg-layer-2)}
.pl-row:disabled{opacity:.55;cursor:default}
.pl-row.is-unavailable{opacity:.72;cursor:default}
.pl-row.is-unavailable:hover{background:transparent}
.pl-row-main{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.pl-row-line{display:flex;align-items:baseline;gap:6px;min-width:0}
.pl-row-port{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:19px;font-variant-numeric:tabular-nums}
.pl-row-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pl-row-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.pl-row-tags{display:flex;align-items:center;gap:6px;flex:none}
.pl-tag{padding:0 6px;border-radius:999px;font-size:11px;line-height:17px;white-space:nowrap}
.pl-tag.warn{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent)}
.pl-tag.error{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
.pl-check{display:grid;place-items:center;width:16px;height:16px;flex:none;color:var(--dsw-alias-brand-primary)}
.pl-footer{display:flex;align-items:center;gap:10px;padding:12px 18px 16px;flex:none;border-top:.5px solid var(--dsw-alias-border-l2)}
.pl-footer-hint{flex:1;min-width:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.pl-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;flex:none}
.pl-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pl-button:disabled{opacity:.55;cursor:default}
.pl-chip-icon.is-missing{color:var(--dsw-alias-state-error-primary)}
.pl-quiet{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.pl-quiet:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.pl-quiet:disabled{opacity:.55;cursor:default}
.pl-state{display:flex;align-items:center;gap:10px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;padding:22px 0}
.pl-error{margin:0 0 10px;padding:8px 10px;border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 11%,transparent);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pl-spinner{width:14px;height:14px;flex:none;border-radius:50%;border:2px solid color-mix(in srgb,var(--dsw-alias-label-secondary) 35%,transparent);border-top-color:var(--dsw-alias-label-secondary);animation:pl-spin .8s linear infinite}
@keyframes pl-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.pl-spinner{animation:none}}
@media (max-width:520px){.pl-overlay{padding:12px}.pl-dialog{width:calc(100vw - 16px);max-height:calc(100vh - 24px)}}
`

    /* ---------------------------------------------------------------- */
    /* helpers                                                           */
    /* ---------------------------------------------------------------- */

    function interpolate(text, params) {
      if (text === undefined || text === null) return ''
      if (params === undefined) return String(text)
      return String(text).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
      )
    }

    /** Active UI language, reported to the Host so its output follows the UI. */
    let activeLocale = 'zh'

    async function api(method, payload) {
      const response = await fetch(`${API}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(payload ?? {}), locale: activeLocale }),
      })
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      if (body === null || body.ok !== true) {
        const error = new Error(body?.error?.message ?? `HTTP ${response.status}`)
        error.code = body?.error?.code
        throw error
      }
      return body.value
    }

    /**
     * Localize the failures this plugin raises; keep an unknown server message
     * verbatim so a real diagnosis is never replaced by a generic sentence.
     */
    function localizeError(t, error) {
      if (error === null || error === undefined) return t('common.generic')
      if (error.code === 'port/not-found') return t('error.portNotFound')
      if (error.code === 'adapter/not-found') return t('error.adapterNotFound')
      return t('state.error', { message: error.message || t('common.generic') })
    }

    function deviceTail(deviceId) {
      if (typeof deviceId !== 'string' || deviceId === '') return ''
      const parts = deviceId.split(/[\\/]/)
      return parts[parts.length - 1]
    }

    /* ---------------------------------------------------------------- */
    /* icons                                                             */
    /* ---------------------------------------------------------------- */

    function Glyph(props) {
      return h('svg', {
        className: props?.className ?? 'pl-icon',
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.9,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, props?.children)
    }

    function PortIcon(props) {
      return h(Glyph, { className: props.className }, [
        h('path', { key: 'a', d: 'M9 8V3' }),
        h('path', { key: 'b', d: 'M15 8V3' }),
        h('path', { key: 'c', d: 'M18 8v2.5a6 6 0 0 1-12 0V8z' }),
        h('path', { key: 'd', d: 'M12 16.5V21' }),
      ])
    }

    function CloseIcon() {
      return h(Glyph, null, [h('path', { key: 'a', d: 'M6 6l12 12' }), h('path', { key: 'b', d: 'M18 6L6 18' })])
    }

    function CheckIcon() {
      return h(Glyph, { className: 'pl-check' }, [h('path', { key: 'a', d: 'M4 12.5l5 5L20 6.5' })])
    }

    function RefreshIcon() {
      return h(Glyph, { className: 'pl-icon' }, [
        h('path', { key: 'a', d: 'M20 11a8 8 0 1 0-2.3 6.3' }),
        h('path', { key: 'b', d: 'M20 4v7h-7' }),
      ])
    }

    /* ---------------------------------------------------------------- */
    /* data                                                              */
    /* ---------------------------------------------------------------- */

    function usePortLock(sessionId) {
      const [state, setState] = React.useState({ phase: 'idle', snapshot: null, error: null })
      const [busy, setBusy] = React.useState(false)
      const generation = React.useRef(0)
      const usable = typeof sessionId === 'string' && sessionId !== ''

      const load = React.useCallback(async (refresh) => {
        if (!usable) return
        const ticket = ++generation.current
        setState((current) => ({
          phase: current.snapshot === null ? 'loading' : 'refreshing',
          snapshot: current.snapshot,
          error: null,
        }))
        try {
          // Only the dialog asks for the diagnosis: it lists present devices that
          // have no registered COM port (disabled or driver error).
          const snapshot = await api(refresh === true ? 'refresh' : 'snapshot', {
            sessionId,
            diagnose: refresh === true,
          })
          if (ticket !== generation.current) return
          setState({ phase: 'ready', snapshot, error: null })
        } catch (error) {
          if (ticket !== generation.current) return
          setState((current) => ({
            phase: current.snapshot === null ? 'error' : 'ready',
            snapshot: current.snapshot,
            error,
          }))
        }
      }, [sessionId, usable])

      const mutate = React.useCallback(async (method, payload) => {
        if (!usable) return
        const ticket = ++generation.current
        setBusy(true)
        try {
          const snapshot = await api(method, { sessionId, ...(payload ?? {}) })
          if (ticket !== generation.current) return
          setState({ phase: 'ready', snapshot, error: null })
        } catch (error) {
          if (ticket !== generation.current) return
          setState((current) => ({ ...current, error }))
        } finally {
          if (ticket === generation.current) setBusy(false)
        }
      }, [sessionId, usable])

      React.useEffect(() => {
        setState({ phase: 'idle', snapshot: null, error: null })
        setBusy(false)
        void load(false)
      }, [load])

      return { state, busy, load, mutate, usable }
    }

    /* ---------------------------------------------------------------- */
    /* dialog                                                            */
    /* ---------------------------------------------------------------- */

    function SectionTitle({ title, count }) {
      return h('div', { className: 'pl-section-head' }, [
        h('span', { className: 'pl-section-title', key: 't' }, title),
        count === null ? null : h('span', { className: 'pl-section-count', key: 'c' }, String(count)),
      ])
    }

    function Tag({ kind, children }) {
      return h('span', { className: `pl-tag ${kind}` }, children)
    }

    function PortRows({ t, snapshot, busy, enumerateFailed, onChange }) {
      const ports = Array.isArray(snapshot?.ports) ? snapshot.ports : []
      const bindingPorts = Array.isArray(snapshot?.binding?.ports) ? snapshot.binding.ports : []
      const resolvedPorts = Array.isArray(snapshot?.resolved?.ports) ? snapshot.resolved.ports : []
      const [confirming, setConfirming] = React.useState(null)
      const conflicts = new Map(
        (Array.isArray(snapshot?.conflicts) ? snapshot.conflicts : []).map((row) => [row.port, row.sessions]),
      )
      const keyOf = (value) => String(value ?? '').trim().toUpperCase()
      // resolveBinding() keeps the stored order, so the live view of each stored
      // port sits at the same index.
      const pinned = bindingPorts.map((stored, index) => ({ stored, resolved: resolvedPorts[index] ?? {} }))
      const pinnedKeys = new Set(pinned.map(({ stored, resolved }) => keyOf(resolved.port ?? stored.port)))
      const resolvedByKey = new Map(pinned.map(({ stored, resolved }) => [keyOf(resolved.port ?? stored.port), resolved]))
      const current = pinned.length === 0
        ? t('common.none')
        : pinned.map(({ stored, resolved }) => resolved.port ?? stored.port).join('、')
      const storedNames = () => pinned.map(({ stored, resolved }) => resolved.port ?? stored.port)

      const toggle = (port) => {
        const key = keyOf(port)
        const names = storedNames()
        if (pinnedKeys.has(key)) onChange(names.filter((name) => keyOf(name) !== key))
        else onChange([...names, port])
      }

      // A pinned port that is no longer detected still gets a row: the pin is
      // active (and enforced) while the board is unplugged, and the user must be
      // able to see it and remove it.
      const listed = ports.slice()
      for (const { stored, resolved } of pinned) {
        const port = resolved.port ?? stored.port
        if (!listed.some((entry) => keyOf(entry.port) === keyOf(port))) {
          listed.push({
            port,
            label: resolved.label ?? stored.label ?? '',
            deviceId: resolved.deviceId ?? stored.deviceId ?? '',
            missing: true,
          })
        }
      }

      const rows = []
      rows.push(h('button', {
        key: 'none',
        type: 'button',
        className: pinned.length === 0 ? 'pl-row is-selected' : 'pl-row',
        'aria-pressed': pinned.length === 0,
        disabled: busy,
        onClick: () => {
          setConfirming(null)
          onChange([])
        },
      }, [
        h('span', { className: 'pl-row-main', key: 'm' }, [
          h('span', { className: 'pl-row-line', key: 'l' }, [
            h('span', { className: 'pl-row-port', key: 'p' }, t('row.none')),
          ]),
          h('span', { className: 'pl-row-meta', key: 'd' }, t('row.noneSerial')),
        ]),
        pinned.length === 0 ? h(CheckIcon, { key: 'c' }) : null,
      ]))
      for (const entry of listed) {
        const selected = pinnedKeys.has(keyOf(entry.port))
        const info = resolvedByKey.get(keyOf(entry.port))
        const conflict = !selected && conflicts.has(entry.port)
        const meta = [entry.label, deviceTail(entry.deviceId) !== '' ? t('row.device', { id: deviceTail(entry.deviceId) }) : '']
          .filter((value) => value !== '')
          .join(' · ')
        const tags = []
        if (conflict) {
          tags.push(h(Tag, { kind: 'warn', key: 'w' }, confirming === entry.port ? t('row.confirmInUse') : t('row.inUse')))
        }
        if (selected && (entry.missing === true || info?.present === false)) {
          tags.push(h(Tag, { kind: 'error', key: 'm' }, t('row.missing')))
        }
        if (selected && info?.replaced === true) {
          tags.push(h(Tag, { kind: 'error', key: 'r' }, t('row.replaced')))
        }
        rows.push(h('button', {
          key: entry.port,
          type: 'button',
          className: selected ? 'pl-row is-selected' : 'pl-row',
          'aria-pressed': selected,
          disabled: busy,
          onClick: () => {
            // Two sessions on one board is the failure this plugin exists to
            // prevent, so adding a port another session holds asks for a second
            // click.
            if (!selected && conflict && confirming !== entry.port) {
              setConfirming(entry.port)
              return
            }
            setConfirming(null)
            toggle(entry.port)
          },
        }, [
          h('span', { className: 'pl-row-main', key: 'm' }, [
            h('span', { className: 'pl-row-line', key: 'l' }, [
              h('span', { className: 'pl-row-port', key: 'p' }, entry.port),
              meta === '' ? null : h('span', { className: 'pl-row-label', key: 'n' }, meta),
            ]),
          ]),
          tags.length === 0 ? null : h('span', { className: 'pl-row-tags', key: 'g' }, tags),
          selected ? h(CheckIcon, { key: 'c' }) : null,
        ]))
      }

      // Present devices with no registered COM port: disabled or driver error.
      // They are not selectable, only an explanation for an empty list.
      const unavailableDevices = Array.isArray(snapshot?.unavailable) ? snapshot.unavailable : []
      for (const entry of unavailableDevices) {
        const problem = String(entry.problem ?? '')
        const tag = problem === 'CM_PROB_DISABLED'
          ? t('row.disabled')
          : (entry.status !== undefined && entry.status !== '' && entry.status !== 'OK'
            ? t('row.driverError')
            : t('row.unavailable'))
        rows.push(h('div', {
          key: `unavailable-${entry.port}`,
          className: 'pl-row is-unavailable',
          'aria-disabled': true,
        }, [
          h('span', { className: 'pl-row-main', key: 'm' }, [
            h('span', { className: 'pl-row-line', key: 'l' }, [
              h('span', { className: 'pl-row-port', key: 'p' }, entry.port),
              entry.label === undefined || entry.label === ''
                ? null
                : h('span', { className: 'pl-row-label', key: 'n' }, entry.label),
            ]),
            h('span', { className: 'pl-row-meta', key: 'd' }, t('row.unavailableHintItem')),
          ]),
          h('span', { className: 'pl-row-tags', key: 'g' }, [h(Tag, { kind: 'error', key: 't' }, tag)]),
        ]))
      }

      return h('div', { className: 'pl-section' }, [
        h(SectionTitle, { key: 'h', title: t('section.serial'), count: ports.length }),
        h('p', { className: 'pl-section-desc', key: 'd' }, t('section.serialDesc', { value: current })),
        ports.length === 0 && enumerateFailed !== true
          ? h('p', { className: 'pl-section-desc', key: 'e' }, t('section.serialEmpty'))
          : null,
        unavailableDevices.length > 0
          ? h('p', { className: 'pl-section-desc', key: 'u' }, t('section.unavailableHint', { count: unavailableDevices.length }))
          : null,
        h('div', { key: 'r', role: 'group', 'aria-label': t('section.serial') }, rows),
      ])
    }

    function AdapterRows({ t, snapshot, busy, enumerateFailed, onSelect }) {
      const adapters = Array.isArray(snapshot?.adapters) ? snapshot.adapters : []
      const bindingAdapter = snapshot?.binding?.adapter ?? null
      const resolved = snapshot?.resolved ?? null
      const selectedName = bindingAdapter?.name ?? null
      const current = selectedName !== null
        ? [selectedName, bindingAdapter?.ipv4].filter((value) => typeof value === 'string' && value !== '').join(' · ')
        : t('common.none')

      const listed = adapters.slice()
      if (selectedName !== null && !listed.some((entry) => entry.name === selectedName)) {
        listed.unshift({
          name: selectedName,
          description: bindingAdapter?.description ?? '',
          ipv4: bindingAdapter?.ipv4 ?? '',
          status: '',
          missing: true,
        })
      }

      const rows = []
      rows.push(h('button', {
        key: 'none',
        type: 'button',
        className: selectedName === null ? 'pl-row is-selected' : 'pl-row',
        role: 'radio',
        'aria-checked': selectedName === null,
        disabled: busy,
        onClick: () => onSelect(null),
      }, [
        h('span', { className: 'pl-row-main', key: 'm' }, [
          h('span', { className: 'pl-row-line', key: 'l' }, [
            h('span', { className: 'pl-row-port', key: 'p' }, t('row.none')),
          ]),
          h('span', { className: 'pl-row-meta', key: 'd' }, t('row.noneNetwork')),
        ]),
        selectedName === null ? h(CheckIcon, { key: 'c' }) : null,
      ]))
      for (const adapter of listed) {
        const selected = selectedName === adapter.name
        const meta = [adapter.description, adapter.ipv4, adapter.status]
          .filter((value) => typeof value === 'string' && value !== '')
          .join(' · ')
        const tags = []
        if (selected && (adapter.missing === true || resolved?.adapterPresent === false)) {
          tags.push(h(Tag, { kind: 'error', key: 'm' }, t('row.missing')))
        }
        rows.push(h('button', {
          key: adapter.name,
          type: 'button',
          className: selected ? 'pl-row is-selected' : 'pl-row',
          role: 'radio',
          'aria-checked': selected,
          disabled: busy,
          onClick: () => onSelect(adapter.name),
        }, [
          h('span', { className: 'pl-row-main', key: 'm' }, [
            h('span', { className: 'pl-row-line', key: 'l' }, [
              h('span', { className: 'pl-row-port', key: 'p' }, adapter.name),
            ]),
            meta === '' ? null : h('span', { className: 'pl-row-meta', key: 'd' }, meta),
          ]),
          tags.length === 0 ? null : h('span', { className: 'pl-row-tags', key: 'g' }, tags),
          selected ? h(CheckIcon, { key: 'c' }) : null,
        ]))
      }

      return h('div', { className: 'pl-section' }, [
        h(SectionTitle, { key: 'h', title: t('section.network'), count: adapters.length }),
        h('p', { className: 'pl-section-desc', key: 'd' }, t('section.networkDesc', { value: current })),
        // The "not pinned" row stays even when nothing was found: a pinned
        // adapter that is no longer present is exactly when it must be clearable.
        adapters.length === 0 && enumerateFailed !== true
          ? h('p', { className: 'pl-section-desc', key: 'e' }, t('section.networkEmpty'))
          : null,
        h('div', { key: 'r', role: 'radiogroup', 'aria-label': t('section.network') }, rows),
      ])
    }

    function Dialog(props) {
      const { t, state, busy, onClose, onRefresh, onChangePorts, onSelectAdapter } = props
      const snapshot = state.snapshot
      const refreshing = state.phase === 'refreshing' || state.phase === 'loading'
      const dialogRef = React.useRef(null)

      React.useEffect(() => {
        const node = dialogRef.current
        if (node !== null && typeof node.focus === 'function') node.focus()
      }, [])

      // aria-modal="true" is a promise: keep Tab inside the dialog until it closes.
      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Tab') return
          const node = dialogRef.current
          if (node === null) return
          const items = Array.from(node.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
            .filter((element) => !element.disabled && element.getClientRects().length > 0)
          if (items.length === 0) return
          const first = items[0]
          const last = items[items.length - 1]
          if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [])

      const body = []
      const enumerateFailed = typeof snapshot?.error === 'string' && snapshot.error !== ''
      // With no snapshot yet the empty state already carries the failure; a
      // banner above it would print the same message twice.
      if (state.error !== null && snapshot !== null) {
        body.push(h('p', { className: 'pl-error', key: 'error' }, localizeError(t, state.error)))
      }
      if (snapshot === null) {
        body.push(state.phase === 'error'
          ? h('div', { className: 'pl-state', key: 'loading' }, [
            h('span', { key: 't' }, localizeError(t, state.error)),
          ])
          : h('div', { className: 'pl-state', key: 'loading' }, [
            h('span', { className: 'pl-spinner', key: 's' }),
            h('span', { key: 't' }, t('state.loading')),
          ]))
      } else {
        if (enumerateFailed) {
          body.push(h('p', { className: 'pl-error', key: 'scan-error' }, t('state.enumError', { message: snapshot.error })))
        }
        body.push(h(PortRows, {
          key: 'ports',
          t,
          snapshot,
          busy,
          enumerateFailed,
          onChange: (ports) => onChangePorts(ports),
        }))
        body.push(h(AdapterRows, {
          key: 'adapters',
          t,
          snapshot,
          busy,
          enumerateFailed,
          onSelect: (adapter) => onSelectAdapter(adapter),
        }))
      }

      const content = h('div', {
        className: 'pl-overlay',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      }, h('div', {
        className: 'pl-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('dialog.title'),
        tabIndex: -1,
        ref: dialogRef,
      }, [
        h('div', { className: 'pl-header', key: 'header' }, [
          h('div', { className: 'pl-header-text', key: 'text' }, [
            h('span', { className: 'pl-title', key: 'title' }, t('dialog.title')),
            h('span', { className: 'pl-subtitle', key: 'subtitle' }, t('dialog.subtitle')),
          ]),
          h('button', {
            key: 'close',
            type: 'button',
            className: 'pl-icon-button',
            'aria-label': t('dialog.close'),
            title: t('dialog.close'),
            onClick: onClose,
          }, h(CloseIcon)),
        ]),
        h('div', { className: 'pl-body', key: 'body' }, body),
        h('div', { className: 'pl-footer', key: 'footer' }, [
          h('button', {
            key: 'refresh',
            type: 'button',
            className: 'pl-quiet',
            disabled: refreshing,
            onClick: onRefresh,
          }, [h(RefreshIcon, { key: 'i' }), h('span', { key: 't' }, refreshing ? t('dialog.refreshing') : t('dialog.refresh'))]),
          h('span', { className: 'pl-footer-hint', key: 'hint' }, t('dialog.hint')),
          h('button', {
            key: 'done',
            type: 'button',
            className: 'pl-button',
            onClick: onClose,
          }, t('dialog.done')),
        ]),
      ]))

      if (ReactDOM !== null && typeof ReactDOM.createPortal === 'function') {
        return ReactDOM.createPortal(content, document.body)
      }
      return content
    }

    /* ---------------------------------------------------------------- */
    /* composer control                                                  */
    /* ---------------------------------------------------------------- */

    function Root(props) {
      const t = props.t
      const { state, busy, load, mutate, usable } = usePortLock(props.sessionId)
      const [open, setOpen] = React.useState(false)
      const chipRef = React.useRef(null)

      React.useEffect(() => {
        setOpen(false)
      }, [props.sessionId])

      React.useEffect(() => {
        if (!open) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            setOpen(false)
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [open])

      if (!usable) return null

      const snapshot = state.snapshot
      const binding = snapshot?.binding ?? null
      const resolved = snapshot?.resolved ?? null
      const bindingPorts = Array.isArray(binding?.ports) ? binding.ports : []
      const resolvedPorts = Array.isArray(resolved?.ports) ? resolved.ports : []
      // resolveBinding() returns the stored order, so index i is the live view of
      // stored port i (its COM name can change when a dongle moves USB ports).
      const portNames = bindingPorts.map((entry, index) => resolvedPorts[index]?.port ?? entry.port)
      const adapterName = binding?.adapter?.name ?? null
      const locked = portNames.length > 0 || adapterName !== null
      const missing = resolvedPorts.some((entry) => entry.present === false)
      // Always name the control: an icon alone is not discoverable next to the
      // host's plus button and a neighbour plugin's meme button.
      const chipLabel = portNames.length === 0
        ? (adapterName !== null ? adapterName : t('chip.lock'))
        : portNames.length === 1 ? portNames[0] : `${portNames[0]} +${portNames.length - 1}`
      const lockedParts = []
      if (portNames.length > 0) lockedParts.push(t('chip.serialPart', { port: portNames.join('、') }))
      if (adapterName !== null) lockedParts.push(t('chip.networkPart', { name: adapterName }))
      const chipTitle = locked
        ? t('chip.tipLocked', { ports: lockedParts.join(t('common.joiner')) })
        : t('chip.tip')

      const openDialog = () => {
        setOpen(true)
        void load(true)
      }
      const closeDialog = () => {
        setOpen(false)
        const node = chipRef.current
        if (node !== null && typeof node.focus === 'function') node.focus()
      }

      return h('div', { className: 'pl-root' }, [
        h('button', {
          key: 'chip',
          type: 'button',
          ref: chipRef,
          className: [
            'pl-chip',
            locked ? 'is-locked' : '',
            open ? 'is-open' : '',
          ].filter((name) => name !== '').join(' '),
          title: chipTitle,
          'aria-label': chipTitle,
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: (event) => {
            event.preventDefault()
            event.stopPropagation()
            if (open) closeDialog()
            else openDialog()
          },
        }, [
          h(PortIcon, { key: 'icon', className: missing ? 'pl-chip-icon is-missing' : 'pl-chip-icon' }),
          h('span', { key: 'label', className: 'pl-chip-port' }, chipLabel),
          locked && adapterName !== null ? h('span', { key: 'dot', className: 'pl-chip-dot' }) : null,
        ]),
        open
          ? h(Dialog, {
            key: 'dialog',
            t,
            state,
            busy,
            onClose: closeDialog,
            onRefresh: () => void load(true),
            onSelectAdapter: (selected) => void mutate('set', { adapter: selected }),
            onChangePorts: (ports) => void mutate('set', { ports }),
          })
          : null,
      ])
    }

    /* ---------------------------------------------------------------- */
    /* plugin                                                            */
    /* ---------------------------------------------------------------- */

    const plugin = {
      name: 'dsh-port-lock-client',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'port-lock: dictionaries')
        const t = ctx.locale.bind(NS)
        const translate = (key, params) => interpolate(t(key, params), params)

        // Keep the Host's output (command menu, command replies, guard refusals,
        // prompt section) in the language the UI is actually showing.
        ctx.effect(() => {
          const read = () => {
            try {
              return ctx.locale.getLocale()?.active ?? 'zh'
            } catch {
              return 'zh'
            }
          }
          const sync = () => {
            const next = read()
            if (next === activeLocale) return
            activeLocale = next
            void api('locale', { locale: next }).catch(() => {})
          }
          activeLocale = read()
          void api('locale', { locale: activeLocale }).catch(() => {})
          return ctx.locale.subscribe(sync)
        }, 'port-lock: locale sync')

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = 'dsh-port-lock'
          tag.dataset.pluginCss = 'dsh-port-lock/client.css'
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => tag.remove()
        }, 'port-lock: styles')

        const slots = ctx.get('slots')
        if (slots === undefined || typeof slots.inject !== 'function') return

        slots.inject('conversation.input.left', () => slots.register(
          { name: 'conversation.input.left', id: 'port-lock', order: 20, label: () => translate('chip.lock') },
          (props) => h(Root, { sessionId: props.sessionId, t: translate }),
        ))
      },
    }

    return plugin
  },
})
