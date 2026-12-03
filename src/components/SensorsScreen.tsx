// Sensores (pantalla completa): escaneo Bluetooth REAL y pulso en
// vivo, más la sección de relojes.
// - BLE: la lista muestra solo los dispositivos que de verdad
//   aparecen en el escaneo (nada simulado, nada de «Polar H10» fijo).
//   Al conectar, si el aparato trae servicio de pulso (0x180D) el
//   pulso en vivo se publica y se ve aquí y como 4ª estadística en
//   Entrenar; si no trae pulso, se desconecta y se dice.
//   La conexión sigue viva al cerrar esta pantalla, para que el
//   pulso siga llegando mientras grabas.
// - Relojes: el Galaxy Watch NO se conecta por Bluetooth a PULSO.
//   Sus entrenamientos llegan DESPUÉS, cuando Samsung Health los
//   sincroniza a Health Connect (ImportWatch, abajo). No hay pulso
//   en vivo del reloj: decirlo sería mentir.
import { useEffect, useRef, useState } from 'react'
import type { Profile, Workout } from '../lib/types'
import { useLiveHeartRate } from '../lib/heartRate'
import { connectHeartRate, disconnectHeartRate, getConnectedHeartRateDevice, scanBleDevices, type BleFoundDevice } from '../lib/bleHeartRate'
import ImportWatch from './ImportWatch'
import { PulsoBtn, PulsoCard, SectionTitle } from './ui'

export default function SensorsScreen({ profile, workouts, onRefresh, onClose }: {
  profile: Profile
  workouts: Workout[]
  onRefresh: () => void
  onClose: () => void
}) {
  const { hr, device } = useLiveHeartRate()
  const [devices, setDevices] = useState<BleFoundDevice[]>([])
  const [scanning, setScanning] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [connected, setConnected] = useState<{ deviceId: string; name: string } | null>(() => getConnectedHeartRateDevice())
  const stopScanRef = useRef<(() => void) | null>(null)

  // Al salir, parar el escaneo (la conexión de pulso NO se corta:
  // sigue viva para Entrenar).
  useEffect(() => () => { stopScanRef.current?.() }, [])

  async function startScan() {
    setErr(''); setMsg(''); setDevices([]); setScanning(true)
    const stop = await scanBleDevices(
      (d) => setDevices((prev) => (prev.some((p) => p.deviceId === d.deviceId) ? prev : [...prev, d])),
      (m) => { setErr(m); setScanning(false) },
    )
    stopScanRef.current = stop
  }

  function stopScan() {
    stopScanRef.current?.()
    stopScanRef.current = null
    setScanning(false)
  }

  async function connect(d: BleFoundDevice) {
    setErr(''); setMsg(''); setConnectingId(d.deviceId)
    // Menor 3: al conectar se para el escaneo (también lo para
    // connectHeartRate; aquí además se actualiza el estado de la UI).
    stopScan()
    try {
      const { hasHeartRate } = await connectHeartRate(
        d.deviceId, d.name,
        () => undefined,
        () => setConnected(null),
      )
      if (!hasHeartRate) {
        setErr(`«${d.name}» se conectó pero no trae servicio de pulso. Prueba con una banda de pecho (p. ej. Polar H10).`)
        return
      }
      setConnected({ deviceId: d.deviceId, name: d.name })
      setMsg(`Conectado a «${d.name}»: el pulso en vivo ya se ve en Entrenar.`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo conectar.')
    } finally {
      setConnectingId(null)
    }
  }

  async function disconnect() {
    if (!connected) return
    await disconnectHeartRate(connected.deviceId)
    setConnected(null)
    setMsg('Sensor desconectado.')
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-base-100">
      <div className="mx-auto max-w-lg space-y-4 p-4 pb-24">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-2xl font-black text-base-content">Sensores</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar sensores"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-base-200 text-lg font-black text-base-content">✕</button>
        </div>

        {/* Pulso en vivo: número grande; sin sensor, «—» honesto. */}
        <PulsoCard>
          <p className="text-sm font-bold uppercase tracking-wider text-base-content/70">Pulso en vivo</p>
          <p className="font-sora text-6xl font-extrabold tabular-nums text-base-content">
            {hr !== null ? hr : '—'}
            <span className="ml-1 text-2xl font-bold">lpm</span>
          </p>
          <p className="text-sm text-base-content/70">
            {connected ? `Conectado a «${connected.name}»` : device ? `Conectado a «${device}»` : 'Sin sensor conectado.'}
          </p>
          {connected && (
            <PulsoBtn variant="ghost" className="mt-2 w-full" onClick={() => void disconnect()}>Desconectar sensor</PulsoBtn>
          )}
        </PulsoCard>

        {err && <p role="alert" className="alert alert-error py-2 text-sm">{err}</p>}
        {msg && <p role="status" className="alert alert-success py-2 text-sm">{msg}</p>}

        <PulsoCard>
          <SectionTitle className="mb-2">Buscar sensores Bluetooth</SectionTitle>
          <p className="mb-3 text-sm text-base-content/70">
            Busca sensores de pulso por Bluetooth. Solo aparecen los dispositivos que anuncian el servicio de pulso y están cerca y encendidos.
          </p>
          {scanning ? (
            <PulsoBtn variant="ghost" className="w-full" onClick={stopScan}>Parar búsqueda</PulsoBtn>
          ) : (
            <PulsoBtn variant="coral" className="w-full" onClick={() => void startScan()}>🔍 Buscar sensores</PulsoBtn>
          )}
          {scanning && devices.length === 0 && (
            <p className="mt-3 text-center text-sm font-semibold text-base-content/70">Buscando… enciende tu sensor y acércalo al teléfono.</p>
          )}
          {devices.length > 0 && (
            <ul className="mt-3 space-y-2">
              {devices.map((d) => {
                const isConnected = connected?.deviceId === d.deviceId
                const isConnecting = connectingId === d.deviceId
                return (
                  <li key={d.deviceId} className="flex items-center justify-between gap-2 rounded-2xl bg-base-200 p-3">
                    <div className="min-w-0">
                      <p className="truncate font-bold text-base-content">{d.name}</p>
                      <p className="text-xs text-base-content/60">{d.rssi !== undefined ? `Señal ${d.rssi} dBm` : 'Bluetooth LE'}</p>
                    </div>
                    {isConnected ? (
                      <span className="shrink-0 rounded-full bg-teal/15 px-3 py-1.5 text-xs font-black text-teal-dark">Conectado ✓</span>
                    ) : (
                      <button type="button" disabled={isConnecting || connectingId !== null}
                        onClick={() => void connect(d)}
                        className="shrink-0 rounded-full bg-pulso px-3 py-1.5 text-xs font-black text-night disabled:opacity-40">
                        {isConnecting ? 'Conectando…' : 'Conectar'}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {!scanning && devices.length === 0 && !err && (
            <p className="mt-3 text-center text-sm text-base-content/60">Aún no hay dispositivos. Toca «Buscar sensores» con tu banda encendida cerca.</p>
          )}
        </PulsoCard>

        {/* Relojes: sin Bluetooth directo, datos DESPUÉS por Health
            Connect. ImportWatch trae las sesiones del reloj. */}
        <div>
          <SectionTitle className="mb-2">⌚ Relojes</SectionTitle>
          <PulsoCard>
            <p className="text-sm text-base-content/70">
              Tu Galaxy Watch no se conecta en vivo a PULSO. Sus entrenamientos llegan <b>después</b>, cuando Samsung Health los sincroniza a Health Connect: activa en Samsung Health → Ajustes → «Sincronizar con Health Connect» y luego impórtalos aquí abajo. Sin ruta GPS ni pulso en vivo del reloj.
            </p>
            <div className="mt-3">
              <ImportWatch profile={profile} workouts={workouts} onRefresh={onRefresh} />
            </div>
          </PulsoCard>
        </div>
      </div>
    </div>
  )
}
