// Sensores BLE reales con @capacitor-community/bluetooth-le 8.4.0
// (peer @capacitor/core >= 8, compatible con Capacitor 8.6.2).
// - Escaneo REAL filtrado por el servicio de pulso 0x180D (auditor
//   N2): la lista solo muestra aparatos que anuncian pulso, no todos
//   los Bluetooth cercanos. Nada simulado: si no aparece nada, la
//   lista queda vacía y lo dice.
// - Pulso en vivo: servicio Heart Rate 0x180D, característica
//   0x2A37 (Heart Rate Measurement). Al conectar se revisan los
//   servicios del dispositivo: si no trae pulso, se desconecta y se
//   dice, no se inventa un número.
// - initialize con androidNeverForLocation: true (auditor N3): la
//   app ya pide ubicación fina aparte para el GPS y no deriva
//   ubicación del escaneo BLE. Requiere el atributo
//   neverForLocation en BLUETOOTH_SCAN del AndroidManifest (ya
//   puesto); el plugin lo soporta (InitializeOptions).
// - Formato de la medición (Bluetooth SIG): byte 0 son banderas;
//   bit 0 = 0 → pulso en 1 byte (byte 1); bit 0 = 1 → pulso en 2
//   bytes little-endian (bytes 1–2). Valores fuera de 20–230 lpm se
//   descartan (Menor 4).
// - Permisos Android 12+: BLUETOOTH_SCAN y BLUETOOTH_CONNECT en
//   AndroidManifest.xml (el plugin también los declara; el diálogo
//   del sistema lo dispara el propio plugin al escanear/conectar).
// - Solo funciona en la app nativa. En web, BleClient.initialize()
//   rechaza sin Web Bluetooth y el error se muestra en pantalla.
import { BleClient, numberToUUID } from '@capacitor-community/bluetooth-le'
import type { ScanResult } from '@capacitor-community/bluetooth-le'
import { isNative } from './native'
import { setLiveHeartRate } from './heartRate'

/** Servicio de pulso (Heart Rate) y su característica de medición. */
export const HEART_RATE_SERVICE = numberToUUID(0x180d)
export const HEART_RATE_MEASUREMENT = numberToUUID(0x2a37)

export interface BleFoundDevice {
  deviceId: string
  name: string
  rssi?: number
}

/** Pulso (lpm) de una medición Heart Rate Measurement, o null si el
 *  paquete no trae un valor legible. Valores fuera de 20–230 lpm se
 *  descartan (Menor 4): son ruido del sensor, no un pulso real. */
export function parseHeartRate(value: DataView): number | null {
  try {
    if (value.byteLength < 2) return null
    const flags = value.getUint8(0)
    const hr16 = (flags & 0x01) !== 0
    let hr: number
    if (hr16) {
      if (value.byteLength < 3) return null
      hr = value.getUint16(1, true)
    } else {
      hr = value.getUint8(1)
    }
    if (hr < 20 || hr > 230) return null
    return hr
  } catch {
    return null
  }
}

let initialized = false

/** Sensor de pulso conectado ahora mismo (vive a nivel de módulo:
 *  la conexión sigue aunque se cierre la pantalla de Sensores, para
 *  que el pulso siga llegando a Entrenar). */
let connected: { deviceId: string; name: string } | null = null

export function getConnectedHeartRateDevice(): { deviceId: string; name: string } | null {
  return connected
}

async function ensureInitialized(): Promise<void> {
  if (initialized) return
  // Auditor N3: la ubicación fina ya se pide aparte para el GPS;
  // el escaneo BLE no se usa para derivar ubicación.
  await BleClient.initialize({ androidNeverForLocation: true })
  initialized = true
}

/** Escanea dispositivos BLE reales. Llama a `onDevice` por cada
 *  aparato que aparece (sin duplicados por id). Devuelve una función
 *  para parar el escaneo. El llamador debe pararlo al desmontar. */
export async function scanBleDevices(
  onDevice: (d: BleFoundDevice) => void,
  onError: (msg: string) => void,
): Promise<() => void> {
  if (!isNative()) {
    onError('El escaneo Bluetooth solo funciona en la app instalada en el teléfono, no en el navegador.')
    return () => undefined
  }
  const seen = new Set<string>()
  try {
    await ensureInitialized()
    // BleClient.isEnabled() devuelve boolean (la clase BleClient
    // resuelve boolean, no {value}).
    const enabled = await BleClient.isEnabled().catch(() => false)
    if (!enabled) {
      onError('El Bluetooth está apagado. Enciéndelo en Ajustes → Conexiones → Bluetooth y vuelve a intentar.')
      return () => undefined
    }
    // Auditor N2: el escaneo se filtra por el servicio de pulso
    // (0x180D) para no enumerar todos los Bluetooth cercanos.
    await BleClient.requestLEScan({ services: [HEART_RATE_SERVICE] }, (result: ScanResult) => {
      const id = result.device.deviceId
      if (seen.has(id)) return
      seen.add(id)
      onDevice({
        deviceId: id,
        name: result.device.name || result.localName || 'Dispositivo sin nombre',
        rssi: result.rssi,
      })
    })
  } catch (e) {
    onError(e instanceof Error ? e.message : 'No se pudo escanear. Revisa el permiso de Bluetooth en Ajustes → PULSO → Permisos.')
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    void BleClient.stopLEScan().catch(() => undefined)
  }
}

/** Conecta a un dispositivo y, si trae servicio de pulso, empieza a
 *  recibir el pulso en vivo (lo publica en el almacén compartido y
 *  en `onHr`). Devuelve si el dispositivo trae pulso: si no, se
 *  desconecta y el llamador lo dice en pantalla. */
export async function connectHeartRate(
  deviceId: string,
  deviceName: string,
  onHr: (hr: number) => void,
  onDisconnect: () => void,
): Promise<{ hasHeartRate: boolean }> {
  await ensureInitialized()
  // Menor 3: al conectar, para el escaneo y desconecta el sensor
  // anterior si lo hay (solo puede haber un sensor de pulso).
  await BleClient.stopLEScan().catch(() => undefined)
  if (connected && connected.deviceId !== deviceId) {
    await disconnectHeartRate(connected.deviceId).catch(() => undefined)
  }
  await BleClient.connect(deviceId, () => {
    connected = null
    setLiveHeartRate(null, null)
    onDisconnect()
  })
  try {
    const services = await BleClient.getServices(deviceId)
    const hasHr = services.some((s) => s.uuid.toLowerCase() === HEART_RATE_SERVICE.toLowerCase())
    if (!hasHr) {
      await BleClient.disconnect(deviceId).catch(() => undefined)
      return { hasHeartRate: false }
    }
    connected = { deviceId, name: deviceName }
    setLiveHeartRate(null, deviceName)
    await BleClient.startNotifications(deviceId, HEART_RATE_SERVICE, HEART_RATE_MEASUREMENT, (value) => {
      const hr = parseHeartRate(value)
      if (hr === null) return
      setLiveHeartRate(hr, deviceName)
      onHr(hr)
    })
    return { hasHeartRate: true }
  } catch (e) {
    await BleClient.disconnect(deviceId).catch(() => undefined)
    throw e
  }
}

/** Desconecta el sensor de pulso (y limpia el valor en vivo). */
export async function disconnectHeartRate(deviceId: string): Promise<void> {
  try {
    await BleClient.stopNotifications(deviceId, HEART_RATE_SERVICE, HEART_RATE_MEASUREMENT).catch(() => undefined)
  } catch {
    /* sin notificaciones activas */
  }
  await BleClient.disconnect(deviceId).catch(() => undefined)
  connected = null
  setLiveHeartRate(null, null)
}
