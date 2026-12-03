// ¿Está activado el ahorro de energía de Android? Se lee con el
// plugin nativo mínimo PulsoPower (PowerManager.isPowerSaveMode),
// registrado en MainActivity. Sin él no hay forma limpia de saberlo.
// - true/false en la app nativa (dato real).
// - null cuando no se puede saber (web o error): ahí el banner es
//   solo informativo, sin afirmar detección.
import { registerPlugin } from '@capacitor/core'
import { isNative } from './native'

interface PulsoPowerPlugin {
  isPowerSaveMode(): Promise<{ powerSave: boolean }>
}

const PulsoPower = registerPlugin<PulsoPowerPlugin>('PulsoPower')

export async function isPowerSaveMode(): Promise<boolean | null> {
  if (!isNative()) return null
  try {
    const r = await PulsoPower.isPowerSaveMode()
    return r.powerSave === true
  } catch {
    return null
  }
}
