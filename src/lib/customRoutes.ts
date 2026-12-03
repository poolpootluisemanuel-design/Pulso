// Mis rutas: rutas dibujadas por el usuario en Explorar, guardadas
// solo en su teléfono (localStorage, sin migración de base de datos).
// Empiezan vacías: las rutas Populares/Comunidad de la maqueta son
// el catálogo inicial de ejemplo, no datos del usuario.
import type { RecommendedRoute, RoutePoint } from './routes'

export interface CustomRoute extends RecommendedRoute {
  source: 'mia'
  createdAt: string
  /** Id de la ruta de origen (catálogo o comunidad) cuando esta
   *  copia se guardó desde «Guardar»; ausente en rutas dibujadas
   *  por el usuario. Sirve para la clave de guardado (ver
   *  routeSaveKey en RoutesTab): sin él, la copia no se podría
   *  reconocer como la misma ruta que su original. */
  originId?: string
}

function key(profileId: string): string {
  return `pulso_mis_rutas_${profileId}`
}

export function loadCustomRoutes(profileId: string): CustomRoute[] {
  try {
    const raw = localStorage.getItem(key(profileId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as CustomRoute[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveAll(profileId: string, routes: CustomRoute[]): void {
  try {
    localStorage.setItem(key(profileId), JSON.stringify(routes))
  } catch {
    // Sin espacio: la ruta solo no se guarda.
  }
}

export function saveCustomRoute(
  profileId: string,
  route: { name: string; zone: string; points: RoutePoint[]; difficulty: 'Fácil' | 'Media' | 'Exigente'; surface: string; blurb: string; originId?: string },
): CustomRoute {
  const all = loadCustomRoutes(profileId)
  const created: CustomRoute = {
    id: `mia-${Date.now().toString(36)}`,
    name: route.name,
    zone: route.zone,
    points: route.points,
    difficulty: route.difficulty,
    surface: route.surface,
    elevationGainM: 0,
    blurb: route.blurb,
    source: 'mia',
    elevationUnknown: true,
    createdAt: new Date().toISOString(),
    ...(route.originId ? { originId: route.originId } : {}),
  }
  saveAll(profileId, [created, ...all])
  return created
}

export function deleteCustomRoute(profileId: string, id: string): void {
  saveAll(profileId, loadCustomRoutes(profileId).filter((r) => r.id !== id))
}
