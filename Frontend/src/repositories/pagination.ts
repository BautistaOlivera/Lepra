import type { Table } from 'dexie'
import type { PaginatedRequest, PaginatedResponse } from '@/types'

export function clampLimit(limit: number | undefined, fallback = 20, max = 100): number {
  const n = typeof limit === 'number' && Number.isFinite(limit) ? limit : fallback
  return Math.max(1, Math.min(max, n))
}

export function toOfflinePage<T>(
  items: T[],
  params: PaginatedRequest,
  getId: (item: T) => number
): PaginatedResponse<T> {
  const limit = clampLimit(params.limit, 20)
  const last = params.last_seen_id ?? null
  const sorted = [...items].sort((a, b) => getId(b) - getId(a))
  const startIndex = last == null ? 0 : sorted.findIndex((x) => getId(x) === last) + 1
  const slice = sorted.slice(Math.max(0, startIndex), Math.max(0, startIndex) + limit)
  const next = slice.length === limit ? getId(slice[slice.length - 1]) : null
  return { items: slice, next_cursor: next }
}

type PageWalkResult<T> = PaginatedResponse<T> & { cursorFound: boolean }

/** Pagina una secuencia ya ordenada por id descendente, sin materializar el resto. */
export function pageMatchingIdDesc<T>(
  itemsIdDesc: Iterable<T>,
  params: PaginatedRequest,
  getId: (item: T) => number,
  predicate: (item: T) => boolean,
): PageWalkResult<T> {
  const limit = clampLimit(params.limit, 20)
  const last = params.last_seen_id ?? null
  let cursorFound = last == null
  const items: T[] = []

  for (const item of itemsIdDesc) {
    if (!predicate(item)) continue
    const id = getId(item)
    if (!cursorFound) {
      if (id === last) cursorFound = true
      continue
    }
    items.push(item)
    if (items.length >= limit) break
  }

  const next = items.length === limit ? getId(items[items.length - 1]) : null
  return { items, next_cursor: next, cursorFound }
}

async function walkTableIdDesc<T extends { id: number }>(
  table: Table<T, number>,
  params: PaginatedRequest,
  predicate: (item: T) => boolean,
): Promise<PageWalkResult<T>> {
  const limit = clampLimit(params.limit, 20)
  const last = params.last_seen_id ?? null
  let cursorFound = last == null
  const items: T[] = []
  let stop = false

  await table
    .orderBy('id')
    .reverse()
    .until(() => stop)
    .each((item) => {
      if (stop) return
      if (!predicate(item)) return
      if (!cursorFound) {
        if (item.id === last) cursorFound = true
        return
      }
      items.push(item)
      if (items.length >= limit) stop = true
    })

  const next = items.length === limit ? items[items.length - 1].id : null
  return { items, next_cursor: next, cursorFound }
}

/**
 * Recorre la tabla por id desc y corta al llenar la página.
 * Si `last_seen_id` no está en el conjunto filtrado, vuelve a la primera página
 * (mismo contrato que `toOfflinePage`).
 */
export async function pageLocalByIdDesc<T extends { id: number }>(
  table: Table<T, number>,
  params: PaginatedRequest,
  predicate: (item: T) => boolean,
): Promise<PaginatedResponse<T>> {
  const first = await walkTableIdDesc(table, params, predicate)
  if (params.last_seen_id != null && !first.cursorFound) {
    const restart = await walkTableIdDesc(table, { ...params, last_seen_id: null }, predicate)
    return { items: restart.items, next_cursor: restart.next_cursor }
  }
  return { items: first.items, next_cursor: first.next_cursor }
}

