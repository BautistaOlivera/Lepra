import type { Order, PaginatedRequest, PaginatedResponse } from '@/types'
import { getOrdersPaginated } from '@/api/order'
import { lepraDb } from '@/offline/db'
import { parseUtcFromApi } from '@/lib/dateApi'
import { endOfIsoDayMs, startOfIsoDayMs } from '@/lib/formatDate'
import { getStoredUser, isEmployeeUser, isStaffUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { hasPendingOrderMutation } from '@/offline/outbox'
import { clampLimit, toOfflinePage } from './pagination'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type OrdersPage = RepoResult<PaginatedResponse<Order>>

function filterOrders(all: Order[], filters: Record<string, unknown> = {}): Order[] {
  let items = all
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : ''
  if (search) {
    items = items.filter((o) =>
      [o.user_name ?? '', o.customer_name ?? '', String(o.id_user ?? '')].some((x) =>
        String(x).toLowerCase().includes(search)
      )
    )
  }
  const status = typeof filters.status === 'string' ? filters.status.trim().toUpperCase() : ''
  if (status) items = items.filter((o) => (o.status || '').toUpperCase() === status)

  const dateFrom = typeof filters.date_from === 'string' ? filters.date_from : ''
  const dateTo = typeof filters.date_to === 'string' ? filters.date_to : ''
  if (dateFrom || dateTo) {
    const from = dateFrom ? startOfIsoDayMs(dateFrom) : -Infinity
    const to = dateTo ? endOfIsoDayMs(dateTo) : Infinity
    items = items.filter((o) => {
      const t = o.created_at ? (parseUtcFromApi(o.created_at)?.getTime() ?? 0) : 0
      return t >= from && t <= to
    })
  }

  if (isEmployeeUser()) {
    const me = getStoredUser()?.id
    items = items.filter((o) => o.created_by === me)
  } else if (filters.created_by != null && String(filters.created_by).trim() !== '') {
    const token = String(filters.created_by).trim().toLowerCase()
    if (token === 'admin') {
      items = items.filter(
        (o) => o.created_by == null || (o.created_by_rol || '').toUpperCase() === 'ADMIN',
      )
    } else {
      const id = Number(token)
      if (Number.isFinite(id)) items = items.filter((o) => o.created_by === id)
    }
  }

  return items
}

async function preferLocalIfPending(serverItem: Order): Promise<Order> {
  if (!(await hasPendingOrderMutation(serverItem.id))) return serverItem
  const local = await lepraDb.orders.get(serverItem.id)
  return local ?? serverItem
}

async function fetchOrdersOnline(params: PaginatedRequest, limit: number): Promise<OrdersPage> {
  const res = await getOrdersPaginated({ ...params, limit })
  if (res.data?.items?.length) {
    const mergedItems: Order[] = []
    for (const item of res.data.items) {
      const preferred = await preferLocalIfPending(item)
      mergedItems.push(preferred)
      if (preferred === item) {
        await lepraDb.orders.put(item)
      }
    }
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
  const all = await lepraDb.orders.toArray()
  const filtered = filterOrders(all, filters)
  const page = toOfflinePage(filtered, { ...params, limit }, (o) => o.id)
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
