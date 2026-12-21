import type { PaginatedRequest, PaginatedResponse, Supplier } from '@/types'
import { getSuppliersPaginated } from '@/api/supplier'
import { lepraDb } from '@/offline/db'
import { isAdminUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { loadPendingMutationIndex } from '@/offline/outbox'
import { clampLimit, pageLocalByIdDesc } from './pagination'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type SuppliersPage = RepoResult<PaginatedResponse<Supplier>>

function supplierMatches(s: Supplier, filters: Record<string, unknown> = {}): boolean {
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : ''
  if (search && !s.name.toLowerCase().includes(search)) return false
  if (typeof filters.active === 'boolean' && s.active !== filters.active) return false
  return true
}

async function fetchSuppliersOnline(params: PaginatedRequest, limit: number): Promise<SuppliersPage> {
  const res = await getSuppliersPaginated({ ...params, limit })
  if (res.data?.items?.length) {
    const pending = await loadPendingMutationIndex()
    const merged: Supplier[] = []
    const toPut: Supplier[] = []
    for (const item of res.data.items) {
      if (pending.suppliers.has(item.id)) {
        const local = await lepraDb.suppliers.get(item.id)
        merged.push(local ?? item)
        continue
      }
      merged.push(item)
      toPut.push(item)
    }
    if (toPut.length) await lepraDb.suppliers.bulkPut(toPut)
    return { data: { ...res.data, items: merged } }
  }
  return res
}

async function readSuppliersLocal(
  params: PaginatedRequest,
  limit: number,
  filters: Record<string, unknown>,
): Promise<SuppliersPage> {
  if (!isAdminUser()) {
    return { error: { status: 0, message: 'Sin conexión' } }
  }
  const page = await pageLocalByIdDesc(lepraDb.suppliers, { ...params, limit }, (s) =>
    supplierMatches(s, filters),
  )
  return { data: page }
}

export async function getSuppliersPaginatedOfflineFirst(
  params: PaginatedRequest,
  opts?: OfflineFirstOptions<PaginatedResponse<Supplier>>,
): Promise<SuppliersPage> {
  const limit = clampLimit(params.limit, 20)
  const filters = (params.filters ?? {}) as Record<string, unknown>

  if (isAdminUser() && (await hasUsableCache(lepraDb.suppliers, 'suppliers_lastSync'))) {
    const local = await readSuppliersLocal(params, limit, filters)
    if (isOnlineNow()) refreshInBackground(fetchSuppliersOnline(params, limit), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    return fetchSuppliersOnline(params, limit)
  }

  return readSuppliersLocal(params, limit, filters)
}
