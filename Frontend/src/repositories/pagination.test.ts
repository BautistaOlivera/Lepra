import { describe, expect, it } from 'vitest'
import { pageMatchingIdDesc } from './pagination'

type Row = { id: number; active: boolean; name: string }

const rows: Row[] = [
  { id: 50, active: true, name: 'e' },
  { id: 40, active: false, name: 'd' },
  { id: 30, active: true, name: 'c' },
  { id: 20, active: true, name: 'b' },
  { id: 10, active: true, name: 'a' },
]

describe('pageMatchingIdDesc', () => {
  it('devuelve la primera página y cursor', () => {
    const page = pageMatchingIdDesc(rows, { limit: 2 }, (r) => r.id, () => true)
    expect(page.items.map((r) => r.id)).toEqual([50, 40])
    expect(page.next_cursor).toBe(40)
    expect(page.cursorFound).toBe(true)
  })

  it('sigue desde last_seen_id', () => {
    const page = pageMatchingIdDesc(rows, { limit: 2, last_seen_id: 40 }, (r) => r.id, () => true)
    expect(page.items.map((r) => r.id)).toEqual([30, 20])
    expect(page.next_cursor).toBe(20)
  })

  it('aplica el filtro antes de paginar', () => {
    const page = pageMatchingIdDesc(rows, { limit: 2 }, (r) => r.id, (r) => r.active)
    expect(page.items.map((r) => r.id)).toEqual([50, 30])
    expect(page.next_cursor).toBe(30)
  })

  it('marca cursor ausente si last_seen_id no está en el conjunto filtrado', () => {
    const page = pageMatchingIdDesc(
      rows,
      { limit: 2, last_seen_id: 40 },
      (r) => r.id,
      (r) => r.active,
    )
    expect(page.cursorFound).toBe(false)
    expect(page.items).toEqual([])
  })

  it('en la última página no hay cursor', () => {
    const page = pageMatchingIdDesc(rows, { limit: 2, last_seen_id: 20 }, (r) => r.id, () => true)
    expect(page.items.map((r) => r.id)).toEqual([10])
    expect(page.next_cursor).toBeNull()
  })
})
