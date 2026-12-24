import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import type { HubOutputInfo, HubStatus, SonosDeviceInfo, SonosStatus } from '@shared/types'
import { IconClose, IconDevices, IconPlay, IconPause } from './Icons'

type Props = {
  status: HubStatus | null
  onClose?: () => void
  /** Eingebettet im Host-Steuerfenster statt als Modal-Overlay anzeigen. */
  inline?: boolean
  onStart: () => void
  onStop: () => void
  onToggle: (sink: string, enabled: boolean) => void
  onDelay: (sink: string, ms: number) => void
  onDefault: (on: boolean) => void
  sonos: SonosStatus | null
  onSonosDiscover: () => void
  onSonosToggle: (uuid: string, enabled: boolean) => void
  onSonosVolume: (uuid: string, volume: number) => void
  onSonosPlayPause: (device: SonosDeviceInfo) => void
  onSonosGroup: () => void
  onSonosUngroup: (uuid: string) => void
  onSonosStreamStart: () => void
  onSonosStreamStop: () => void
  onSonosAdd: (address: string) => void
}

function prettyName(name: string): string {
  if (/bluez/i.test(name)) return 'Bluetooth-Ausgang'
  if (/hdmi/i.test(name)) return 'HDMI-Ausgang'
  if (/usb/i.test(name)) return 'USB-Audio'
  return 'Audio-Ausgang'
}

function OutputRow({
  output,
  onToggle,
  onDelay
}: {
  output: HubOutputInfo
  onToggle: (sink: string, enabled: boolean) => void
  onDelay: (sink: string, ms: number) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(output.latencyMs))

  useEffect(() => {
    setDraft(String(output.latencyMs))
  }, [output.name, output.latencyMs])

  const commit = (): void => {
    const value = Number(draft)
    if (Number.isFinite(value) && Math.round(value) !== output.latencyMs) {
      onDelay(output.name, Math.max(0, Math.min(5000, Math.round(value))))
    } else {
      setDraft(String(output.latencyMs))
    }
  }

  return (
    <li className={`sp-hub-output${output.enabled ? '' : ' is-off'}`}>
      <button
        type="button"
        role="switch"
        aria-checked={output.enabled}
        aria-label={`${prettyName(output.name)} ${output.enabled ? 'deaktivieren' : 'aktivieren'}`}
        className={`sp-hub-switch${output.enabled ? ' is-on' : ''}`}
        onClick={() => onToggle(output.name, !output.enabled)}
      >
        <span className="sp-hub-switch-knob" />
      </button>
      <div className="sp-hub-output-meta">
        <div className="sp-hub-output-name" title={output.name}>
          {prettyName(output.name)}
          {output.running ? <span className="sp-hub-running-dot" aria-label="läuft" /> : null}
        </div>
        <div className="sp-hub-output-sub" title={output.name}>
          {output.name}
        </div>
      </div>
      <label className="sp-hub-delay">
        <span>Latenz</span>
        <input
          type="number"
          min={0}
          max={5000}
          step={10}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          }}
          aria-label={`Latenz von ${prettyName(output.name)} in Millisekunden`}
        />
        <span>ms</span>
      </label>
      <span className="sp-hub-comp">
        {output.compensationMs != null
          ? output.compensationMs > 0
            ? `Ausgleich +${output.compensationMs} ms`
            : 'Tempo'
          : '—'}
      </span>
    </li>
  )
}

function SonosRow({
  device,
  onToggle,
  onVolume,
  onPlayPause,
  onUngroup
}: {
  device: SonosDeviceInfo
  onToggle: (uuid: string, enabled: boolean) => void
  onVolume: (uuid: string, volume: number) => void
  onPlayPause: (device: SonosDeviceInfo) => void
  onUngroup: (uuid: string) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(device.volume ?? 50))

  useEffect(() => {
    setDraft(String(device.volume ?? 50))
  }, [device.uuid, device.volume])

  const commit = (): void => {
    const value = Number(draft)
    if (Number.isFinite(value)) {
      onVolume(device.uuid, Math.max(0, Math.min(100, Math.round(value))))
    }
  }

  const playing = device.state === 'PLAYING'
  const groupLabel = device.isCoordinator
    ? 'Koordinator'
    : device.groupId
      ? 'Folgelautsprecher'
      : 'Einzelgerät'
  return (
    <li className={`sp-sonos-device${device.enabled ? '' : ' is-off'}`}>
      <button
        type="button"
        role="switch"
        aria-checked={device.enabled}
        aria-label={`${device.name} ${device.enabled ? 'deaktivieren' : 'aktivieren'}`}
        className={`sp-hub-switch${device.enabled ? ' is-on' : ''}`}
        onClick={() => onToggle(device.uuid, !device.enabled)}
      >
        <span className="sp-hub-switch-knob" />
      </button>
      <div className="sp-sonos-meta">
        <div className="sp-sonos-name" title={device.address}>
          {device.name}
        </div>
        <div className="sp-sonos-sub">
          {device.address} · {groupLabel}
          {device.state ? ` · ${device.state}` : ''}
        </div>
      </div>
      <label className="sp-sonos-volume">
        <span>Volume</span>
        <input
          type="range"
          min={0}
          max={100}
          value={draft}
          disabled={!device.enabled}
          onChange={(e) => setDraft(e.target.value)}
          onPointerUp={commit}
          onBlur={commit}
          aria-label={`Lautstärke ${device.name}`}
        />
        <span>{draft}%</span>
      </label>
      <button
        type="button"
        className="sp-btn sp-btn--ghost"
        disabled={!device.enabled}
        onClick={() => onPlayPause(device)}
        aria-label={`${device.name} ${playing ? 'pausieren' : 'abspielen'}`}
      >
        {playing ? <IconPause width={16} height={16} /> : <IconPlay width={16} height={16} />}
      </button>
      {device.groupId ? (
        <button
          type="button"
          className="sp-btn sp-btn--ghost"
          onClick={() => onUngroup(device.uuid)}
          title="Gerät aus der Gruppe lösen"
        >
          Lösen
        </button>
      ) : null}
    </li>
  )
}

function SonosSection(props: Pick<Props, 'sonos' | 'onSonosDiscover' | 'onSonosToggle' | 'onSonosVolume' | 'onSonosPlayPause' | 'onSonosGroup' | 'onSonosUngroup' | 'onSonosStreamStart' | 'onSonosStreamStop' | 'onSonosAdd'>): React.JSX.Element {
  const { sonos } = props
  const [addressDraft, setAddressDraft] = useState('')
  const enabledCount = sonos?.devices.filter((d) => d.enabled).length ?? 0
  return (
    <div className="sp-sonos">
      <div className="sp-sonos-head">
        <h3>Sonos-Lautsprecher (gruppiert)</h3>
        <button type="button" className="sp-btn sp-btn--ghost" onClick={props.onSonosDiscover} disabled={!sonos}>
          Geräte suchen
        </button>
        <button
          type="button"
          className="sp-btn sp-btn--ghost"
          onClick={props.onSonosGroup}
          disabled={!sonos || enabledCount === 0}
          title="Alle aktivierten Geräte zu einer Gruppe verbinden"
        >
          Gruppe linken
        </button>
        {sonos?.streamRunning ? (
          <button type="button" className="sp-btn sp-btn--ghost" onClick={props.onSonosStreamStop}>
            Stream stoppen
          </button>
        ) : (
          <button
            type="button"
            className="sp-btn sp-hub-start"
            onClick={props.onSonosStreamStart}
            disabled={!sonos || enabledCount === 0 || !sonos.streamingSupported}
            title={
              sonos && !sonos.streamingSupported
                ? 'Der Audio-Stream braucht die PipeWire-Hub-Quelle (nur Linux)'
                : 'Hub-Master-Musik auf der Sonos-Gruppe abspielen'
            }
          >
            <IconPlay width={16} height={16} /> Stream starten
          </button>
        )}
      </div>
      {sonos?.lastError ? <p className="sp-sonos-error">{sonos.lastError}</p> : null}
      {sonos && !sonos.streamingSupported ? (
        <p className="sp-hub-hint">
          Sonos-Steuerung (Play, Volume, Gruppen) geht auf jeder Plattform – der Audio-Stream vom Hub-Master braucht
          PipeWire und ist nur unter Linux verfügbar.
        </p>
      ) : null}
      {sonos?.streamRunning ? (
        <p className="sp-hub-hint">Stream läuft – die Musik vom Hub-Master wird auf der Sonos-Gruppe gespielt.</p>
      ) : null}
      {!sonos ? (
        <p className="sp-hub-empty">Sonos-Geräte werden geladen …</p>
      ) : sonos.devices.length === 0 ? (
        <p className="sp-hub-empty">
          Keine Sonos-Geräte gefunden. Gleiche Subnetz wie der Speaker? UPnP in der Sonos-App aktiviert (Account →
          Privacy &amp; Security)? Alternativ unten die IP-Adresse eintragen.
        </p>
      ) : (
        <ul className="sp-hub-outputs">
          {sonos.devices.map((device) => (
            <SonosRow
              key={device.uuid}
              device={device}
              onToggle={props.onSonosToggle}
              onVolume={props.onSonosVolume}
              onPlayPause={props.onSonosPlayPause}
              onUngroup={props.onSonosUngroup}
            />
          ))}
        </ul>
      )}
      <div className="sp-sonos-add">
        <input
          type="text"
          value={addressDraft}
          placeholder="IP-Adresse eines Sonos-Geräts, z. B. 192.168.1.50"
          onChange={(e) => setAddressDraft(e.target.value)}
          aria-label="Sonos-IP-Adresse"
        />
        <button
          type="button"
          className="sp-btn sp-btn--ghost"
          disabled={!sonos || !addressDraft.trim()}
          onClick={() => {
            props.onSonosAdd(addressDraft.trim())
            setAddressDraft('')
          }}
        >
          Hinzufügen
        </button>
      </div>
    </div>
  )
}

export function HubOverlay(props: Props): React.JSX.Element {
  const { status, onClose, inline = false, onStart, onStop, onToggle, onDelay, onDefault } = props
  const running = Boolean(status?.running)
  const isDefault = Boolean(status && status.defaultSink === status.masterSink)
  const unsupported = status?.supported === false

  const panel = (
      <motion.div
        className={`sp-hub-panel${inline ? ' sp-hub-panel--inline' : ''}`}
        initial={inline ? false : { y: 16, scale: 0.98, opacity: 0 }}
        animate={inline ? undefined : { y: 0, scale: 1, opacity: 1 }}
        exit={inline ? undefined : { y: 12, scale: 0.985, opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="sp-hub-head">
          <div className="sp-hub-title">
            <IconDevices className="sp-ico" />
            <div>
              <h2>Audio-Hub</h2>
              <p>Eine Quelle — synchron auf alle Ausgänge</p>
            </div>
          </div>
          {!inline && onClose ? (
            <button type="button" className="sp-icon-btn" onClick={onClose} aria-label="Hub schließen">
              <IconClose width={22} height={22} />
            </button>
          ) : null}
        </div>

        <div className="sp-hub-master">
          <span className={`sp-karaoke-playstate${running ? '' : ' is-paused'}`}>
            <span className="sp-karaoke-dot" />
            {status == null ? 'Lade…' : unsupported ? 'Nicht unterstützt' : running ? 'Läuft' : 'Gestoppt'}
          </span>
          {running ? (
            <button type="button" className="sp-btn sp-btn--ghost" onClick={onStop}>
              <IconPause width={16} height={16} /> Hub stoppen
            </button>
          ) : (
            <button
              type="button"
              className="sp-btn sp-hub-start"
              onClick={onStart}
              disabled={!status || unsupported}
            >
              <IconPlay width={16} height={16} /> Hub starten
            </button>
          )}
          <button
            type="button"
            className="sp-btn sp-btn--ghost"
            onClick={() => onDefault(!isDefault)}
            disabled={!status || unsupported}
            title="Leitet den System-Standardausgang (Soloist/Spotify) durch den Hub-Master"
          >
            {isDefault ? 'Standard-Ausgang: Hub-Master (an)' : 'Als Standard-Ausgang nutzen'}
          </button>
        </div>

        {unsupported ? (
          <p className="sp-hub-hint">
            {status?.unsupportedReason ??
              'Der Audio-Hub braucht PipeWire/PulseAudio und ist nur unter Linux verfügbar.'}
          </p>
        ) : (
          <p className="sp-hub-hint">
            Der langsamste Ausgang (meist Bluetooth) gibt das Tempo vor – alle anderen werden automatisch um die
            Differenz verzögert. Stelle die Latenz pro Gerät ein (Bluetooth typisch 150–300 ms).
          </p>
        )}

        {!status ? (
          <p className="sp-hub-empty">Ausgänge werden geladen …</p>
        ) : unsupported ? (
          <p className="sp-hub-empty">Kein Audio-Hub auf dieser Plattform – Soloist/Spotify spielt direkt über das Standard-Ausgabegerät.</p>
        ) : status.outputs.length === 0 ? (
          <p className="sp-hub-empty">Keine Audio-Ausgänge gefunden.</p>
        ) : (
          <ul className="sp-hub-outputs">
            {status.outputs.map((output) => (
              <OutputRow key={output.name} output={output} onToggle={onToggle} onDelay={onDelay} />
            ))}
          </ul>
        )}

        <SonosSection
          sonos={props.sonos}
          onSonosDiscover={props.onSonosDiscover}
          onSonosToggle={props.onSonosToggle}
          onSonosVolume={props.onSonosVolume}
          onSonosPlayPause={props.onSonosPlayPause}
          onSonosGroup={props.onSonosGroup}
          onSonosUngroup={props.onSonosUngroup}
          onSonosStreamStart={props.onSonosStreamStart}
          onSonosStreamStop={props.onSonosStreamStop}
          onSonosAdd={props.onSonosAdd}
        />

        <div className="sp-settings-shortcuts sp-hub-foot">
          <span>
            <kbd>H</kbd> Audio-Hub
          </span>
          <span>
            <kbd>Esc</kbd> Schließen
          </span>
        </div>
      </motion.div>
  )

  if (inline) return panel

  return (
    <motion.div
      className="sp-hub-backdrop"
      role="dialog"
      aria-label="Audio-Hub"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.()
      }}
    >
      {panel}
    </motion.div>
  )
}
