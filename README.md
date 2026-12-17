# Ultimate Spotify

Multimedia hub for the party setup: **one audio source, played synchronously
on every output** — wired speakers, HDMI/TV and Bluetooth devices together,
like wall-of-sound instead of echo. Built on PipeWire.

> Status: **Phase 1 – routing core (CLI).** TV panel UI follows in Phase 3.

## How it works

```
                ┌──────────────┐   pw-loopback   ┌─────────────────┐
                │              │ ──────────────▶ │ Wired output    │
  Source ─────▶ │ Ultimate-    │   pw-loopback   │ (delay = diff)  │
 (default sink) │ Master sink  │ ──────────────▶ │ HDMI / TV       │
                │ (virtual)    │   pw-loopback   │ Bluetooth       │
                └──────────────┘ ──────────────▶ │ (pace setter,   │
                                                 │  latency ~220ms)│
                                                 └─────────────────┘
```

- The source (Spotify / Soloist / any app) plays into the virtual sink
  `UltimateMaster`.
- For every enabled output, a `pw-loopback` copies the master monitor to that
  output.
- **Delay compensation:** the slowest output (usually Bluetooth) sets the
  pace. Every faster output is delayed by the difference
  (`compensation = maxLatency − ownLatency`), so all speakers play in sync.
- Device names and measured latencies live in the machine-local
  `hub.config.json` (gitignored) — the PC and the laptop intentionally
  carry different configs, the *code* is synced via this repo.

## Requirements

- Linux with PipeWire + WirePlumber and `pactl` (PulseAudio compat)
- Node.js ≥ 18
- `pw-loopback` (part of PipeWire)

## Usage

```bash
node src/cli.js doctor                    # inventory: sinks, sources, Bluetooth
node src/cli.js start                     # create master sink + start loopbacks
node src/cli.js status                    # running state + per-output delays
node src/cli.js enable <sink-name>        # enable an output
node src/cli.js disable <sink-name>       # disable an output
node src/cli.js delay <sink-name> <ms>    # set inherent latency (e.g. Bluetooth)
node src/cli.js default on                # route system default sink through the hub
node src/cli.js default off               # restore previous default sink
node src/cli.js stop                      # tear everything down
```

Route a source through the hub by setting `UltimateMaster` as its output
(or use `hub default on` for the system-wide default sink).

## Machine notes

- **PC (TV):** wired outputs only (USB audio, HDMI, onboard). Bluetooth host
  is not available here.
- **Laptop:** Bluetooth outputs (speakers/headphones). Clone this repo there,
  run `hub doctor`, let `hub start` auto-detect outputs, then calibrate
  Bluetooth latencies with `hub delay`.

## Roadmap

- [x] Phase 1: Routing core (CLI) — master sink, synced loopbacks, delay compensation
- [ ] Phase 2: Bluetooth pairing/management + latency calibration helpers
- [ ] Phase 3: TV panel UI (Electron) — output toggles, delays, master level
- [ ] Phase 4 (optional): Inputs (AUX/USB/Bluetooth source) as additional channels;
      distributed outputs across machines (network audio)

## Development

```bash
npm test        # node --test (pure logic: delays, parsing, config)
```

Machine-local files (never committed): `hub.config.json`, `.hub-state.json`.
