import type { PaginatedRequest, PaginatedResponse, Purchase } from '@/types'
import { getPurchasesPaginated } from '@/api/purchase'
import { lepraDb } from '@/offline/db'
import { isAdminUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { loadPendingMutationIndex } from '@/offline/outbox'
import { clampLimit, pageLocalByIdDesc } from './pagination'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type PurchasesPage = RepoResult<PaginatedResponse<Purchase>>

function purchaseMatches(p: Purchase, filters: Record<string, unknown> = {}): boolean {
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : ''
  if (search) {
    const hit = [p.supplier_name ?? '', p.note ?? ''].some((x) => x.toLowerCase().includes(search))
    if (!hit) return false
  }
  const supplierId = filters.id_supplier
  if (supplierId != null && supplierId !== '') {
    const id = Number(supplierId)
    if (Number.isFinite(id) && p.id_supplier !== id) return false
  }
  const dateFrom = typeof filters.date_from === 'string' ? filters.date_from : ''
  const dateTo = typeof filters.date_to === 'string' ? filters.date_to : ''
  if (dateFrom && (p.date || '') < dateFrom) return false
  if (dateTo && (p.date || '') > dateTo) return false
  if (typeof filters.active === 'boolean' && p.active !== filters.active) return false
  return true
}

async function fetchPurchasesOnline(params: PaginatedRequest, limit: number): Promise<PurchasesPage> {
  const res = await getPurchasesPaginated({ ...params, limit })
  if (res.data?.items?.length) {
    const pending = await loadPendingMutationIndex()
    const merged: Purchase[] = []
    const toPut: Purchase[] = []
    for (const item of res.data.items) {
      if (pending.purchases.has(item.id)) {
        const local = await lepraDb.purchases.get(item.id)
        merged.push(local ?? item)
        continue
      }
      merged.push(item)
      toPut.push(item)
    }
    if (toPut.length) await lepraDb.purchases.bulkPut(toPut)
    return { data: { ...res.data, items: merged } }
  }
  return res
}

async function readPurchasesLocal(
  params: PaginatedRequest,
  limit: number,
  filters: Record<string, unknown>,
): Promise<PurchasesPage> {
  if (!isAdminUser()) {
    return { error: { status: 0, message: 'Sin conexión' } }
  }
  const page = await pageLocalByIdDesc(lepraDb.purchases, { ...params, limit }, (p) =>
    purchaseMatches(p, filters),
  )
  return { data: page }
}

export async function getPurchasesPaginatedOfflineFirst(
  params: PaginatedRequest,
  opts?: OfflineFirstOptions<PaginatedResponse<Purchase>>,
): Promise<PurchasesPage> {
  const limit = clampLimit(params.limit, 20)
  const filters = (params.filters ?? {}) as Record<string, unknown>

  if (isAdminUser() && (await hasUsableCache(lepraDb.purchases, 'purchases_lastSync'))) {
    const local = await readPurchasesLocal(params, limit, filters)
    if (isOnlineNow()) refreshInBackground(fetchPurchasesOnline(params, limit), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    return fetchPurchasesOnline(params, limit)
  }

  return readPurchasesLocal(params, limit, filters)
}
