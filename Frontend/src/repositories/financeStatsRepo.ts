import { getFinanceStats } from '@/api/stats'
import { aggregateFinanceStatsFromLocal } from '@/lib/financeStatsAggregate'
import { lepraDb } from '@/offline/db'
import { isAdminUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import type { FinanceStats, FinanceStatsParams } from '@/types/financeStats'

export async function getFinanceStatsHybrid(params: FinanceStatsParams = {}): Promise<{
  data?: FinanceStats
  error?: { status: number; message: string }
}> {
  if (isOnlineNow()) {
    const res = await getFinanceStats(params)
    if (res.data) return res
    if (!isAdminUser()) return res
  }

  if (!isAdminUser()) {
    return { error: { status: 0, message: 'Sin datos sin conexión' } }
  }

  const [orders, purchases, salaries] = await Promise.all([
    lepraDb.orders.toArray(),
    lepraDb.purchases.toArray(),
    lepraDb.salaryMonths.toArray(),
  ])

  return { data: aggregateFinanceStatsFromLocal(orders, purchases, salaries, params) }
}
