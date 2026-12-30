// SPDX-License-Identifier: Apache-2.0
import { boxOf, containsPoint, inBox, outlineAreaMm2, type Vec2, type WalkMapFloor } from '@permitzip/bim-kernel'

type Bounds = WalkMapFloor['bounds']
const span = (b: Bounds) => Math.max(b.maxX - b.minX, b.maxY - b.minY)
const TILE = 20000
const tile = (mm: number) => Math.floor(mm / TILE)

// A map follows the walker. Only test outlines near their feet, even on a campus.
function index(outlines: WalkMapFloor['rooms'], rooms: boolean) {
  type Entry = { bounds: Bounds; points: readonly Vec2[]; area: number }
  const tiles = new Map<string, Entry[]>()
  const large: Entry[] = []
  for (const points of outlines) {
    if (points.length < 3) continue
    const bounds = boxOf(points)
    const entry = { bounds, points, area: outlineAreaMm2(points) }
    // Don't allocate thousands of tiles for a site-wide slab.
    if (span(bounds) > 150000) {
      large.push(entry)
      continue
    }
    for (let i = tile(bounds.minX); i <= tile(bounds.maxX); i++) {
      for (let j = tile(bounds.minY); j <= tile(bounds.maxY); j++) {
        const key = i + ',' + j
        const list = tiles.get(key) ?? []
        list.push(entry)
        tiles.set(key, list)
      }
    }
  }
  // Pick the smallest room inside a zone, but the building slab over a small floor patch.
  const order = (a: Entry, b: Entry) => rooms ? a.area - b.area : b.area - a.area
  for (const list of tiles.values()) list.sort(order)
  large.sort(order)
  return (at: Vec2) => {
    const inside = (e: Entry) => inBox(at, e.bounds) && containsPoint(e.points, at)
    const local = tiles.get(tile(at.x) + ',' + tile(at.y))?.find(inside)
    // The two buckets are each sorted. The best match can be in either.
    if (!local) return large.find(inside)
    if (!large[0] || order(local, large[0]) <= 0) return local
    const other = large.find(inside)
    return other && order(other, local) < 0 ? other : local
  }
}

const NEARBY_MM = 22000

// On a compact site, separate buildings only across a gap wider than a
// nearby view. Keep adjoining floor panels and small slab seams together.
function siteBands(floors: WalkMapFloor['floors']) {
  const boxes = floors.filter(points => points.length >= 3).map(points => ({ points, bounds: boxOf(points), x: 0, y: 0 }))
  for (const [axis, min, max] of [['x', 'minX', 'maxX'], ['y', 'minY', 'maxY']] as const) {
    let band = 0, high = -Infinity
    for (const box of boxes.sort((a, b) => a.bounds[min] - b.bounds[min])) {
      if (box.bounds[min] - high > NEARBY_MM) band++
      box[axis] = band
      high = Math.max(high, box.bounds[max])
    }
  }
  // A longer neighbor can share one band. Only slabs sharing both
  // bands contribute to the occupied building's extent.
  const groups = new Map<string, typeof boxes>()
  for (const box of boxes) {
    const key = box.x + ',' + box.y
    const group = groups.get(key) ?? []
    group.push(box)
    groups.set(key, group)
  }
  if (groups.size < 2) return undefined
  const byFloor = new Map<typeof floors[number], Bounds>()
  for (const group of groups.values()) {
    const bounds = boxOf(group.flatMap(({ bounds: b }) => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }]))
    for (const box of group) byFloor.set(box.points, bounds)
  }
  return byFloor
}

export function mapIndex(plan: WalkMapFloor | null) {
  const room = index(plan?.rooms ?? [], true)
  const large = plan && span(plan.bounds) > 150000
  const band = !large && plan && plan.floors.length > 1 ? siteBands(plan.floors) : undefined
  const slab = index(plan && (large || band) ? plan.floors : [], false)
  return (at: Vec2) => {
    const here = slab(at)
    const building = here && band ? band.get(here.points) : here?.bounds
    return { room: room(at)?.points, building: building ?? plan?.bounds }
  }
}

export type MapZoom = 'nearby' | 'building' | 'floor' | number
const STEP = 1.6
const CLOSEST_MM = 3000

/** Fit the diagonal, not just the longest side, so corners stay inside the circle. */
function overview(bounds: Bounds | undefined, at: Vec2) {
  if (!bounds) return { center: at, diameter: 48000 }
  const x0 = Math.min(bounds.minX, at.x), x1 = Math.max(bounds.maxX, at.x)
  const y0 = Math.min(bounds.minY, at.y), y1 = Math.max(bounds.maxY, at.y)
  return {
    center: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
    diameter: Math.max(CLOSEST_MM, Math.hypot(x1 - x0, y1 - y0)),
  }
}

export function mapWindow(at: Vec2, building: Bounds | undefined, bounds: Bounds | undefined, zoom: MapZoom) {
  const local = overview(building, at)
  const all = overview(bounds, at)
  const nearby = Math.min(NEARBY_MM, Math.max(CLOSEST_MM, local.diameter / STEP))
  const fit = zoom === 'building' ? local : zoom === 'floor' ? all : null
  // A numeric zoom can carry over from a larger floor. At the limit the
  // diagonal only fits when centered on the floor, even near a corner.
  const requested = typeof zoom === 'number' ? zoom : nearby
  const overviewAtLimit = !fit && requested >= all.diameter
  const center = fit?.center ?? (overviewAtLimit ? all.center : at)
  const diameter = fit?.diameter ?? Math.min(requested, all.diameter)
  const scale = 180 / diameter
  const x = -center.x * scale, y = center.y * scale
  return {
    x, y, scale,
    project: (p: Vec2) => ({ x: x + p.x * scale, y: y - p.y * scale }),
    closer: diameter <= CLOSEST_MM ? null : Math.max(CLOSEST_MM, diameter / STEP),
    wider: diameter >= all.diameter ? null
      : diameter * STEP >= all.diameter ? 'floor' as const : diameter * STEP,
  }
}
