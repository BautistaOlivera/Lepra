import { getSalesStats } from '@/api/stats'
import { aggregateSalesStatsFromLocal } from '@/lib/salesStatsAggregate'
import { lepraDb } from '@/offline/db'
import { isAdminUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import type { SalesStats, SalesStatsParams } from '@/types/salesStats'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

async function readSalesLocal(params: SalesStatsParams): Promise<RepoResult<SalesStats>> {
  const [orders, products] = await Promise.all([
    lepraDb.orders.toArray(),
    lepraDb.products.toArray(),
  ])
  return { data: aggregateSalesStatsFromLocal(orders, products, params) }
}

export async function getSalesStatsHybrid(
  params: SalesStatsParams = {},
  opts?: OfflineFirstOptions<SalesStats>,
): Promise<RepoResult<SalesStats>> {
  if (
    isAdminUser() &&
    ((await hasUsableCache(lepraDb.orders, 'orders_lastSync')) ||
      (await hasUsableCache(lepraDb.products, 'products_lastSync')))
  ) {
    const local = await readSalesLocal(params)
    if (isOnlineNow()) refreshInBackground(getSalesStats(params), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    const res = await getSalesStats(params)
    if (res.data) return res
    if (!isAdminUser()) return res
  }

  if (!isAdminUser()) {
    return { error: { status: 0, message: 'Sin datos sin conexión' } }
  }

  return readSalesLocal(params)
}
