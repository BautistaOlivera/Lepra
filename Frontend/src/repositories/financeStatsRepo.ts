import { getFinanceStats } from '@/api/stats'
import { aggregateFinanceStatsFromLocal } from '@/lib/financeStatsAggregate'
import { lepraDb } from '@/offline/db'
import { isAdminUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import type { FinanceStats, FinanceStatsParams } from '@/types/financeStats'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

async function readFinanceLocal(params: FinanceStatsParams): Promise<RepoResult<FinanceStats>> {
  const [orders, purchases, salaries] = await Promise.all([
    lepraDb.orders.toArray(),
    lepraDb.purchases.toArray(),
    lepraDb.salaryMonths.toArray(),
  ])
  return { data: aggregateFinanceStatsFromLocal(orders, purchases, salaries, params) }
}

export async function getFinanceStatsHybrid(
  params: FinanceStatsParams = {},
  opts?: OfflineFirstOptions<FinanceStats>,
): Promise<RepoResult<FinanceStats>> {
  if (
    isAdminUser() &&
    ((await hasUsableCache(lepraDb.orders, 'orders_lastSync')) ||
      (await hasUsableCache(lepraDb.purchases, 'purchases_lastSync')) ||
      (await hasUsableCache(lepraDb.salaryMonths, 'salaries_lastSync')))
  ) {
    const local = await readFinanceLocal(params)
    if (isOnlineNow()) refreshInBackground(getFinanceStats(params), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    const res = await getFinanceStats(params)
    if (res.data) return res
    if (!isAdminUser()) return res
  }

  if (!isAdminUser()) {
    return { error: { status: 0, message: 'Sin datos sin conexión' } }
  }

  return readFinanceLocal(params)
}
