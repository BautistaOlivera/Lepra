import { lepraDb } from './db'
import { isAdminUser, isStaffUser } from './admin'
import { isOnlineNow } from './network'
import { syncOrders, syncProducts, syncPurchases, syncSalaries, syncSuppliers, syncUsers } from '@/api/sync'
import { mergeProductForCache } from '@/lib/productMerge'
import type { Product } from '@/types'
import { loadPendingMutationIndex } from './outbox'

const TTL_MS = 5 * 60 * 1000

export type AdminSyncResult = {
  usersUpserted: number
  productsUpserted: number
  ordersUpserted: number
  suppliersUpserted: number
  purchasesUpserted: number
  salariesUpserted: number
  serverTime: number
  ran: boolean
}

type SyncKey =
  | 'users_lastSync'
  | 'products_lastSync'
  | 'orders_lastSync'
  | 'suppliers_lastSync'
  | 'purchases_lastSync'
  | 'salaries_lastSync'

async function getLastSync(key: SyncKey): Promise<number> {
  const row = await lepraDb.meta.get(key)
  return row?.value ?? 0
}

async function setLastSync(key: SyncKey, value: number) {
  await lepraDb.meta.put({ key, value })
}

export async function getAdminLastSync(): Promise<{
  users: number
  products: number
  orders: number
  suppliers: number
  purchases: number
  salaries: number
}> {
  const [users, products, orders, suppliers, purchases, salaries] = await Promise.all([
    getLastSync('users_lastSync'),
    getLastSync('products_lastSync'),
    getLastSync('orders_lastSync'),
    getLastSync('suppliers_lastSync'),
    getLastSync('purchases_lastSync'),
    getLastSync('salaries_lastSync'),
  ])
  return { users, products, orders, suppliers, purchases, salaries }
}

const EMPTY_SYNC: AdminSyncResult = {
  usersUpserted: 0,
  productsUpserted: 0,
  ordersUpserted: 0,
  suppliersUpserted: 0,
  purchasesUpserted: 0,
  salariesUpserted: 0,
  serverTime: 0,
  ran: false,
}

export async function runAdminIncrementalSync(opts?: { force?: boolean }): Promise<AdminSyncResult> {
  if (!isStaffUser() || !isOnlineNow()) {
    return { ...EMPTY_SYNC, serverTime: Date.now() }
  }

  const admin = isAdminUser()
  const force = Boolean(opts?.force)

  const [lu, lp, lo, ls, lpu, lsal] = await Promise.all([
    getLastSync('users_lastSync'),
    getLastSync('products_lastSync'),
    getLastSync('orders_lastSync'),
    getLastSync('suppliers_lastSync'),
    getLastSync('purchases_lastSync'),
    getLastSync('salaries_lastSync'),
  ])

  const now = Date.now()
  const stamps = admin ? [lu, lp, lo, ls, lpu, lsal] : [lu, lp, lo]
  const oldest = Math.min(...stamps.map((v) => v || now))
  if (!force && now - oldest < TTL_MS) {
    return { ...EMPTY_SYNC, serverTime: now }
  }

  const [usersRes, productsRes, ordersRes, suppliersRes, purchasesRes, salariesRes] = await Promise.all([
    syncUsers(lu),
    syncProducts(lp),
    syncOrders(lo),
    admin ? syncSuppliers(ls) : Promise.resolve({ data: undefined }),
    admin ? syncPurchases(lpu) : Promise.resolve({ data: undefined }),
    admin ? syncSalaries(lsal) : Promise.resolve({ data: undefined }),
  ])

  let usersUpserted = 0
  let productsUpserted = 0
  let ordersUpserted = 0
  let suppliersUpserted = 0
  let purchasesUpserted = 0
  let salariesUpserted = 0
  let serverTime = Date.now()

  if (usersRes.data) {
    await lepraDb.users.bulkPut(usersRes.data.items)
    await setLastSync('users_lastSync', usersRes.data.serverTime)
    usersUpserted = usersRes.data.items.length
    serverTime = Math.max(serverTime, usersRes.data.serverTime)
  }
  const pending = await loadPendingMutationIndex()

  if (productsRes.data) {
    const incoming = productsRes.data.items as Product[]
    const existingRows = await lepraDb.products.bulkGet(incoming.map((item) => item.id))
    const merged = incoming.map((item, i) => mergeProductForCache(existingRows[i], item))
    if (merged.length) await lepraDb.products.bulkPut(merged)
    await setLastSync('products_lastSync', productsRes.data.serverTime)
    productsUpserted = productsRes.data.items.length
    serverTime = Math.max(serverTime, productsRes.data.serverTime)
  }
  if (ordersRes.data) {
    const writable = ordersRes.data.items.filter((item) => !pending.orders.has(item.id))
    const existingRows = writable.length
      ? await lepraDb.orders.bulkGet(writable.map((item) => item.id))
      : []
    const merged = writable.map((item, i) => {
      const existing = existingRows[i]
      return existing?.lines?.length && !item.lines?.length
        ? { ...item, lines: existing.lines, user_name: item.user_name ?? existing.user_name }
        : item
    })
    if (merged.length) await lepraDb.orders.bulkPut(merged)
    await setLastSync('orders_lastSync', ordersRes.data.serverTime)
    ordersUpserted = merged.length
    serverTime = Math.max(serverTime, ordersRes.data.serverTime)
  }
  if (suppliersRes.data) {
    const writable = suppliersRes.data.items.filter((item) => !pending.suppliers.has(item.id))
    if (writable.length) await lepraDb.suppliers.bulkPut(writable)
    await setLastSync('suppliers_lastSync', suppliersRes.data.serverTime)
    suppliersUpserted = writable.length
    serverTime = Math.max(serverTime, suppliersRes.data.serverTime)
  }
  if (purchasesRes.data) {
    const writable = purchasesRes.data.items.filter((item) => !pending.purchases.has(item.id))
    const existingRows = writable.length
      ? await lepraDb.purchases.bulkGet(writable.map((item) => item.id))
      : []
    const merged = writable.map((item, i) => {
      const existing = existingRows[i]
      return existing?.lines?.length && !item.lines?.length
        ? { ...item, lines: existing.lines, supplier_name: item.supplier_name ?? existing.supplier_name }
        : item
    })
    if (merged.length) await lepraDb.purchases.bulkPut(merged)
    await setLastSync('purchases_lastSync', purchasesRes.data.serverTime)
    purchasesUpserted = merged.length
    serverTime = Math.max(serverTime, purchasesRes.data.serverTime)
  }
  if (salariesRes.data) {
    const writable = salariesRes.data.items.filter(
      (item) => !pending.salaries.has(`${item.id_user}:${item.year}:${item.month}`),
    )
    if (writable.length) await lepraDb.salaryMonths.bulkPut(writable)
    await setLastSync('salaries_lastSync', salariesRes.data.serverTime)
    salariesUpserted = writable.length
    serverTime = Math.max(serverTime, salariesRes.data.serverTime)
  }

  return {
    usersUpserted,
    productsUpserted,
    ordersUpserted,
    suppliersUpserted,
    purchasesUpserted,
    salariesUpserted,
    serverTime,
    ran: true,
  }
}

