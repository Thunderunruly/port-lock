# DSH Port Lock

**English** | [简体中文](README.zh-CN.md)

Pin **one or more serial ports and one network adapter per Session** in DeepSeek Harness (DSH).

With several identical USB-serial boards attached to one machine, an agent tends to
"wander" to the other COM ports. With this plugin you click the plug button at the left
of the composer, tick the COM ports (and adapter) the current session may use — for
example a send port and a receive port for a side-by-side test:

- the system prompt states the pin set and tells the model not to enumerate or probe other ports;
- a tool guard refuses `bash` / `pwsh` / terminal commands that name a **port outside the
  set** or that scan for ports, and explains why to the model;
- pins are per session, so several sessions can each drive a different set of boards at once.

## Where it lives

A plug control sits in the composer tool row, next to `+`:

- unpinned: it reads “Serial/network”; pinned: it shows the pinned COM port (or `COM5 +1` for a set), with a dot when an adapter is pinned too;
- clicking it opens a native-looking dialog with the serial-port list (multi-select; click
  again to remove), the adapter list, refresh and done. Selecting applies immediately.

The same `+` menu's **commands** group also gets a `/port` command:

```
/port              show the current pin
/port list         list ports and adapters
/port COM5         replace the set with one serial port
/port COM5 COM6    pin a send port and a receive port
/port add COM7     add one serial port
/port rm COM6      remove one serial port
/port net 以太网    pin an adapter (name or IPv4; the adapter name is whatever the OS calls it)
/port net off      clear only the adapter
/port off          clear everything
```

Command keywords are English (`net` / `add` / `rm` / `list` / `off`); the Chinese forms (`网口` / `添加` / `删除` / `解除`) still work as aliases, but the documented syntax is English.

## What the agent sees

A pinned session's system prompt gains a section like this. The section follows the UI
language; the Chinese UI version is shown here, the English UI gets the English text.

```
## 本会话固定的硬件接口（用户锁定）
- 串口：COM5（USB-SERIAL CH340）
- 串口：COM6（USB-SERIAL CH340）
- 网口：以太网（Intel(R) Ethernet Connection I219-V，IPv4 192.168.1.20）
规则：
1. 本会话可以用且只能用这 2 个串口：COM5、COM6。不要枚举、扫描或试连其它 COM 口。
2. 按用户说明的收发分工使用对应的端口；用户没说时，先问清楚哪个口负责什么，不要猜。
3. 端口参数直接写具体口名（例如 `-p COM5`），不需要任何端口探测步骤。
```

A refused call reports, for example:

```
本会话已锁定串口 COM5、COM6，这次调用里出现了 COM9。请只用 COM5、COM6；如果确实需要换口
或加口，让用户点输入框左侧的「串口/网口」按钮或执行 /port 修改锁定，不要自行换口。
```

## How enumeration works

Only ports a program can actually open are listed (`.NET SerialPort.GetPortNames()`,
i.e. the driver's `SERIALCOMM` registration), so unplugged devices leave no ghost entries.
Friendly names and PnP instance ids come from the registry, which is what tells two
identical adapters apart (they show different instance-id tails).

- A pin records both the **port name** and the **device instance id**; if a device's COM
  number changes after moving USB ports, the plugin resolves its current port by instance id.
- If another device now answers on the pinned port, the dialog and prompt say so.
- A device that is disabled, or whose driver failed to start, registers no COM port at all;
  the dialog then lists such present-but-unregistered devices greyed out, tagged **Disabled**
  or **Driver error**, and points at Device Manager instead of only saying "no serial port found".

Network adapters come from `Get-NetAdapter` + `Get-NetIPAddress`. The adapter pin is a
declared constraint in the prompt — the tool guard only refuses other serial ports.

## Scope and data

- Per Session only; other sessions keep their own pins.
- Subagents inherit the root session's pin; their own command calls are guarded,
  while the instruction text passed to them is not.
- The pin is plugin-owned data, never a Session event; clearing it restores normal enumeration.

| Item | Location |
| --- | --- |
| Pins | `$DSH_HOME/storages/port-lock/bindings.json` |
| Enumeration cache | memory, 5 s; the dialog's refresh forces a new read |

No configuration fields, no network requests.

## Install

From npm:

```sh
dsh plugin --profile <profile> add dsh-port-lock
```

Or from this checkout (development):

```sh
dsh plugin --profile <profile> add file:/absolute/path/to/dsh-port-lock
```

Reload the DSH window once afterwards.

Compatibility: DSH `0.2.2-rc.5` through `0.3.x` (verified against `0.3.0-rc.1`).

## Limitations

- Enumeration uses Windows PowerShell; on other platforms it falls back to
  `/dev/ttyUSB*`, `/dev/ttyACM*` and the OS adapter list.
- The guard only sees serial ports written in the command text. A program that scans COM
  ports internally cannot be stopped.
- The guard is active only while a serial port is pinned.
- A local plugin, not an official DeepSeek product.

## Development

```powershell
node --check index.js
node --check client.js
node --test test/host.check.mjs
```

## Layout

```
index.js            # host half: enumeration, store, routes, prompt section, tool guard, /port
client.js           # client half: composer chip + picker dialog
cordis.patch.yml    # bundle patch
locale/             # plugin title/description (zh, en)
icon.svg            # artwork
test/host.check.mjs # offline checks
```

## License

[MIT](LICENSE) © Thunderunruly
