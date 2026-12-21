import { getDashboardStats } from '@/api/stats'
import { aggregateDashboardFromLocal } from '@/lib/dashboardAggregate'
import { lepraDb } from '@/offline/db'
import { isAdminUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import type { DashboardStats } from '@/types/dashboard'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

async function readDashboardLocal(): Promise<RepoResult<DashboardStats>> {
  const [orders, products, users] = await Promise.all([
    lepraDb.orders.toArray(),
    lepraDb.products.toArray(),
    lepraDb.users.toArray(),
  ])
  return { data: aggregateDashboardFromLocal(orders, products, users) }
}

async function hasDashboardCache(): Promise<boolean> {
  const [orders, products, users] = await Promise.all([
    hasUsableCache(lepraDb.orders, 'orders_lastSync'),
    hasUsableCache(lepraDb.products, 'products_lastSync'),
    hasUsableCache(lepraDb.users, 'users_lastSync'),
  ])
  return orders || products || users
}

export async function getDashboardStatsHybrid(
  opts?: OfflineFirstOptions<DashboardStats>,
): Promise<RepoResult<DashboardStats>> {
  if (isAdminUser() && (await hasDashboardCache())) {
    const local = await readDashboardLocal()
    if (isOnlineNow()) refreshInBackground(getDashboardStats(), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    const res = await getDashboardStats()
    if (res.data) return res
    if (!isAdminUser()) return res
  }

  if (!isAdminUser()) {
    return { error: { status: 0, message: 'Sin datos sin conexión' } }
  }

  return readDashboardLocal()
}
