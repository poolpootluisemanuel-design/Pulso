// Pulso en vivo del sensor BLE conectado (banda de pecho, reloj con
// BLE...): un almacén pequeño compartido para que la pantalla
// Sensores (que conecta) y GpsTracker (que muestra la 4ª estadística)
// lean el mismo valor sin pasarse props por App. Sin sensor
// conectado el valor es null y la estadística muestra «—».
// - Solo BLE en vivo: el reloj Galaxy Watch NO entra aquí (sus datos
//   llegan después por Samsung Health → Health Connect, ver
//   SensorsScreen › Relojes); inventar un pulso en vivo del reloj
//   sería mentir.
import { useSyncExternalStore } from 'react'

let current: number | null = null
let device: string | null = null
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((fn) => fn())
}

/** Último pulso recibido (lpm) o null sin sensor. */
export function getLiveHeartRate(): number | null {
  return current
}

/** Nombre del sensor conectado, o null. */
export function getHeartRateDevice(): string | null {
  return device
}

/** Lo llama el BLE al recibir cada medición (o al desconectar). */
export function setLiveHeartRate(hr: number | null, deviceName?: string | null): void {
  current = hr
  if (deviceName !== undefined) device = deviceName
  emit()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function snapshot(): number | null {
  return current
}

function deviceSnapshot(): string | null {
  return device
}

/** Hook para la estadística de pulso en vivo (GpsTracker, Sensores). */
export function useLiveHeartRate(): { hr: number | null; device: string | null } {
  const hr = useSyncExternalStore(subscribe, snapshot, snapshot)
  const deviceName = useSyncExternalStore(subscribe, deviceSnapshot, deviceSnapshot)
  return { hr, device: deviceName }
}
