import type { Order, PaginatedRequest, PaginatedResponse } from '@/types'
import { getOrdersPaginated } from '@/api/order'
import { lepraDb } from '@/offline/db'
import { parseUtcFromApi } from '@/lib/dateApi'
import { endOfIsoDayMs, startOfIsoDayMs } from '@/lib/formatDate'
import { getStoredUser, isEmployeeUser, isStaffUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { loadPendingMutationIndex } from '@/offline/outbox'
import { clampLimit, pageLocalByIdDesc } from './pagination'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type OrdersPage = RepoResult<PaginatedResponse<Order>>

function orderMatches(o: Order, filters: Record<string, unknown> = {}): boolean {
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : ''
  if (search) {
    const hit = [o.user_name ?? '', o.customer_name ?? '', String(o.id_user ?? '')].some((x) =>
      String(x).toLowerCase().includes(search),
    )
    if (!hit) return false
  }
  const status = typeof filters.status === 'string' ? filters.status.trim().toUpperCase() : ''
  if (status && (o.status || '').toUpperCase() !== status) return false

  const dateFrom = typeof filters.date_from === 'string' ? filters.date_from : ''
  const dateTo = typeof filters.date_to === 'string' ? filters.date_to : ''
  if (dateFrom || dateTo) {
    const from = dateFrom ? startOfIsoDayMs(dateFrom) : -Infinity
    const to = dateTo ? endOfIsoDayMs(dateTo) : Infinity
    const t = o.created_at ? (parseUtcFromApi(o.created_at)?.getTime() ?? 0) : 0
    if (t < from || t > to) return false
  }

  if (isEmployeeUser()) {
    return o.created_by === getStoredUser()?.id
  }
  if (filters.created_by != null && String(filters.created_by).trim() !== '') {
    const token = String(filters.created_by).trim().toLowerCase()
    if (token === 'admin') {
      return o.created_by == null || (o.created_by_rol || '').toUpperCase() === 'ADMIN'
    }
    const id = Number(token)
    if (Number.isFinite(id)) return o.created_by === id
  }
  return true
}

async function fetchOrdersOnline(params: PaginatedRequest, limit: number): Promise<OrdersPage> {
  const res = await getOrdersPaginated({ ...params, limit })
  if (res.data?.items?.length) {
    const pending = await loadPendingMutationIndex()
    const mergedItems: Order[] = []
    const toPut: Order[] = []
    for (const item of res.data.items) {
      if (pending.orders.has(item.id)) {
        const local = await lepraDb.orders.get(item.id)
        mergedItems.push(local ?? item)
        continue
      }
      mergedItems.push(item)
      toPut.push(item)
    }
    if (toPut.length) await lepraDb.orders.bulkPut(toPut)
    return { data: { ...res.data, items: mergedItems } }
  }
  return res
}

async function readOrdersLocal(
  params: PaginatedRequest,
  limit: number,
  filters: Record<string, unknown>,
): Promise<OrdersPage> {
  if (!isStaffUser()) {
    return { error: { status: 0, message: 'Sin conexión' } }
  }
  const page = await pageLocalByIdDesc(lepraDb.orders, { ...params, limit }, (o) =>
    orderMatches(o, filters),
  )
  return { data: page }
}

export async function getOrdersPaginatedOfflineFirst(
  params: PaginatedRequest,
  opts?: OfflineFirstOptions<PaginatedResponse<Order>>,
): Promise<OrdersPage> {
  const limit = clampLimit(params.limit, 20)
  const filters = (params.filters ?? {}) as Record<string, unknown>

  if (isStaffUser() && (await hasUsableCache(lepraDb.orders, 'orders_lastSync'))) {
    const local = await readOrdersLocal(params, limit, filters)
    if (isOnlineNow()) refreshInBackground(fetchOrdersOnline(params, limit), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    return fetchOrdersOnline(params, limit)
  }

  return readOrdersLocal(params, limit, filters)
}
