// Mini-mapa de una ruta guardada: dibujo SVG (sin MapLibre, sin
// internet). Trazo rosa con borde blanco (estilo deportivo, como la
// ruta en el mapa), tramos penalizados en azul (1.0.41), inicio
// verde, fin rosa. Rutas viejas sin `penalized` salen todas rosa.
export default function RouteMini({ route, h = 110 }: { route: { lat: number; lng: number; penalized?: boolean }[]; h?: number }) {
  if (!route || route.length < 2) return null
  const lats = route.map((p) => p.lat), lngs = route.map((p) => p.lng)
  const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs)
  const w = 320
  const x = (lng: number) => 10 + ((lng - minLng) / Math.max(maxLng - minLng, 0.0001)) * (w - 20)
  const y = (lat: number) => h - 10 - ((lat - minLat) / Math.max(maxLat - minLat, 0.0001)) * (h - 20)
  const segments: { d: string; penalized: boolean }[] = []
  for (let i = 1; i < route.length; i++) {
    const penalized = !!route[i].penalized
    const last = segments[segments.length - 1]
    if (last && last.penalized === penalized) {
      last.d += ` L${x(route[i].lng).toFixed(1)},${y(route[i].lat).toFixed(1)}`
    } else {
      segments.push({
        d: `M${x(route[i - 1].lng).toFixed(1)},${y(route[i - 1].lat).toFixed(1)} L${x(route[i].lng).toFixed(1)},${y(route[i].lat).toFixed(1)}`,
        penalized,
      })
    }
  }
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 w-full rounded-xl bg-base-200">
      {segments.map((seg, i) => (
        <path key={`c${i}`} d={seg.d} fill="none" stroke="#FFFFFF" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {segments.map((seg, i) => (
        <path key={i} d={seg.d} fill="none" stroke={seg.penalized ? '#2F7DFF' : '#E56B8C'} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      ))}
      <circle cx={x(route[0].lng)} cy={y(route[0].lat)} r="5" fill="#22c55e" />
      <circle cx={x(route[route.length - 1].lng)} cy={y(route[route.length - 1].lat)} r="5" fill="#D14D72" />
    </svg>
  )
}
