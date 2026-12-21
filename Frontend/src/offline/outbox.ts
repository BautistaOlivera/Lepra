import { lepraDb, type OutboxCommandType, type OutboxRow } from './db'
import { isStaffUser } from './admin'
import { isOnlineNow } from './network'
import { createUser, updateUser, deactivateUser } from '@/api/user'
import { createProduct, updateProduct, deactivateProduct } from '@/api/product'
import { applyTierDiffOnline } from '@/lib/productTiers'
import { applyTierDiffToLocal } from '@/lib/productMerge'
import type { PriceTier } from '@/types'
import { createOrder, setOrderStatus, updateOrder, addOrderPayment, deleteOrderPayment } from '@/api/order'
import { createSupplier, updateSupplier, deactivateSupplier } from '@/api/supplier'
import { createPurchase, updatePurchase, deactivatePurchase } from '@/api/purchase'
import { upsertSalaryMonth } from '@/api/salary'

function uuid(): string {
  // Suficiente para cola local (no criptográfico)
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

class DependencyNotReadyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DependencyNotReadyError'
  }
}

/** Se dispara cuando la cola local cambia (offline u online). La navbar y badges escuchan esto. */
export const OUTBOX_CHANGED_EVENT = 'lepra-outbox-changed'

export function notifyOutboxChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OUTBOX_CHANGED_EVENT))
  }
}

export async function enqueueCommand(type: OutboxCommandType, payload: unknown): Promise<string> {
  const row: OutboxRow = {
    id: uuid(),
    type,
    payload,
    createdAt: Date.now(),
    status: 'pending',
    retries: 0,
    nextAttemptAt: Date.now(),
  }
  await lepraDb.outbox.put(row)
  notifyOutboxChanged()
  return row.id
}

function isActionableOutboxStatus(status: OutboxRow['status']): boolean {
  return status === 'pending' || status === 'failed'
}

/** Si el pedido temp ya se mapeó al servidor, devolver el id real; si no, el mismo. */
export async function resolveLocalOrderId(orderId: number): Promise<number> {
  if (orderId >= 0) return orderId
  const row = await lepraDb.idmap.get(['order', orderId])
  return row?.realId ?? orderId
}

async function findActionableOutbox(
  predicate: (row: OutboxRow) => boolean,
): Promise<OutboxRow | undefined> {
  const rows = await lepraDb.outbox.toArray()
  return rows.find((r) => isActionableOutboxStatus(r.status) && predicate(r))
}

/**
 * Guarda un pedido admin offline.
 * - Si aún hay un ORDER_CREATE_ADMIN pendiente del mismo tempId, lo actualiza (evita CREATE viejo + UPDATE).
 * - Si no, encola/reemplaza un ORDER_UPDATE (una sola edición pendiente por pedido).
 */
export async function enqueueOfflineOrderSave(opts: {
  orderId: number
  data: Record<string, unknown>
}): Promise<{ mode: 'create' | 'update'; localId: number }> {
  const localId = await resolveLocalOrderId(opts.orderId)

  if (localId < 0) {
    const createRow = await findActionableOutbox(
      (r) =>
        r.type === 'ORDER_CREATE_ADMIN' &&
        Number((r.payload as { tempId?: number })?.tempId) === localId,
    )
    if (createRow) {
      await lepraDb.outbox.update(createRow.id, {
        payload: { tempId: localId, data: opts.data },
        status: 'pending',
        nextAttemptAt: Date.now(),
        lastError: undefined,
      })
      notifyOutboxChanged()
      return { mode: 'create', localId }
    }
  }

  const updateRow = await findActionableOutbox((r) => {
    if (r.type !== 'ORDER_UPDATE') return false
    const pid = Number((r.payload as { id?: number })?.id)
    return pid === localId || pid === opts.orderId
  })

  const payload = { id: localId, data: { ...opts.data, id: localId } }
  if (updateRow) {
    await lepraDb.outbox.update(updateRow.id, {
      payload,
      status: 'pending',
      nextAttemptAt: Date.now(),
      lastError: undefined,
    })
    notifyOutboxChanged()
  } else {
    await enqueueCommand('ORDER_UPDATE', payload)
  }
  return { mode: 'update', localId }
}

export type PendingMutationIndex = {
  orders: Set<number>
  suppliers: Set<number>
  purchases: Set<number>
  salaries: Set<string>
}

function payloadId(payload: unknown): number {
  const p = payload as { id?: number; tempId?: number } | null
  const id = Number(p?.id ?? p?.tempId)
  return Number.isFinite(id) ? id : NaN
}

function addMappedId(
  target: Set<number>,
  storedId: number,
  maps: Map<string, number>,
  entity: 'order' | 'supplier' | 'purchase',
) {
  if (!Number.isFinite(storedId)) return
  target.add(storedId)
  if (storedId < 0) {
    const realId = maps.get(`${entity}:${storedId}`)
    if (realId != null) target.add(realId)
  }
}

/** Una sola lectura de outbox + idmap para no pisar mutaciones locales pendientes. */
export async function loadPendingMutationIndex(): Promise<PendingMutationIndex> {
  const [rows, maps] = await Promise.all([lepraDb.outbox.toArray(), lepraDb.idmap.toArray()])
  const mapped = new Map<string, number>()
  for (const row of maps) {
    mapped.set(`${row.entity}:${row.tempId}`, row.realId)
  }

  const index: PendingMutationIndex = {
    orders: new Set(),
    suppliers: new Set(),
    purchases: new Set(),
    salaries: new Set(),
  }

  for (const r of rows) {
    if (r.status === 'done') continue
    const p = r.payload as { id?: number; tempId?: number; order_id?: number } | null
    if (r.type === 'ORDER_CREATE_ADMIN') {
      addMappedId(index.orders, Number(p?.tempId), mapped, 'order')
      continue
    }
    if (
      r.type === 'ORDER_UPDATE' ||
      r.type === 'ORDER_PAYMENT_UPDATE' ||
      r.type === 'ORDER_STATUS_SET'
    ) {
      addMappedId(index.orders, Number(p?.id), mapped, 'order')
      continue
    }
    if (r.type === 'ORDER_PAYMENT_ADD' || r.type === 'ORDER_PAYMENT_DELETE') {
      addMappedId(index.orders, Number(p?.order_id), mapped, 'order')
      continue
    }
    if (r.type === 'SUPPLIER_CREATE' || r.type === 'SUPPLIER_UPDATE' || r.type === 'SUPPLIER_DEACTIVATE') {
      const id = payloadId(r.type === 'SUPPLIER_CREATE' ? { tempId: p?.tempId } : r.payload)
      addMappedId(index.suppliers, id, mapped, 'supplier')
      continue
    }
    if (r.type === 'PURCHASE_CREATE' || r.type === 'PURCHASE_UPDATE' || r.type === 'PURCHASE_DEACTIVATE') {
      const id = payloadId(r.type === 'PURCHASE_CREATE' ? { tempId: p?.tempId } : r.payload)
      addMappedId(index.purchases, id, mapped, 'purchase')
      continue
    }
    if (r.type === 'SALARY_UPSERT') {
      const data = (r.payload as { data?: { id_user?: number; year?: number; month?: number } } | null)?.data
      if (data?.id_user != null) index.salaries.add(`${data.id_user}:${data.year}:${data.month}`)
    }
  }

  return index
}

/** True si hay mutación de pedido pendiente que no debe pisarse con sync del servidor. */
export async function hasPendingOrderMutation(orderId: number): Promise<boolean> {
  const index = await loadPendingMutationIndex()
  return index.orders.has(orderId)
}

export async function hasPendingSupplierMutation(supplierId: number): Promise<boolean> {
  const index = await loadPendingMutationIndex()
  return index.suppliers.has(supplierId)
}

export async function hasPendingPurchaseMutation(purchaseId: number): Promise<boolean> {
  const index = await loadPendingMutationIndex()
  return index.purchases.has(purchaseId)
}

export async function getPendingCount(): Promise<number> {
  return lepraDb.outbox.where('status').equals('pending').count()
}

export type OutboxStats = {
  pending: number
  failed: number
  total: number
  /** Pendientes + fallidos (lo que suele requerir revisión). */
  actionable: number
}

export async function getOutboxStats(): Promise<OutboxStats> {
  const [pending, failed, total] = await Promise.all([
    lepraDb.outbox.where('status').equals('pending').count(),
    lepraDb.outbox.where('status').equals('failed').count(),
    lepraDb.outbox.count(),
  ])
  return { pending, failed, total, actionable: pending + failed }
}

export async function listOutbox(): Promise<OutboxRow[]> {
  return lepraDb.outbox.orderBy('createdAt').reverse().toArray()
}

export async function retryFailed(): Promise<void> {
  const failed = await lepraDb.outbox.where('status').equals('failed').toArray()
  await Promise.all(
    failed.map((r) => lepraDb.outbox.update(r.id, { status: 'pending', nextAttemptAt: Date.now(), lastError: undefined }))
  )
  notifyOutboxChanged()
}

export async function retryOne(id: string): Promise<void> {
  await lepraDb.outbox.update(id, { status: 'pending', nextAttemptAt: Date.now(), lastError: undefined })
  notifyOutboxChanged()
}

export async function clearDone(): Promise<void> {
  const done = await lepraDb.outbox.where('status').equals('done').toArray()
  await Promise.all(done.map((r) => lepraDb.outbox.delete(r.id)))
  notifyOutboxChanged()
}

export async function deleteOne(id: string): Promise<void> {
  await lepraDb.outbox.delete(id)
  notifyOutboxChanged()
}

type ProcessResult = {
  processed: number
  succeeded: number
  failed: number
}

async function mapTempId(
  entity: 'user' | 'product' | 'order' | 'supplier' | 'purchase',
  tempId: number,
  realId: number,
) {
  await lepraDb.idmap.put({ entity, tempId, realId, createdAt: Date.now() })
}

async function resolveId(
  entity: 'user' | 'product' | 'order' | 'supplier' | 'purchase',
  id: number,
): Promise<number> {
  if (id >= 0) return id
  const row = await lepraDb.idmap.get([entity, id])
  const entityLabel = {
    user: 'cliente',
    product: 'producto',
    order: 'pedido',
    supplier: 'proveedor',
    purchase: 'abastecimiento',
  }[entity]
  if (!row?.realId) throw new DependencyNotReadyError(`Esperando sincronización de ${entityLabel} (${id})`)
  return row.realId
}

async function replaceRowId<T extends { id: number }>(
  table: {
    get: (id: number) => Promise<T | undefined>
    delete: (id: number) => Promise<void>
    put: (obj: T) => Promise<any>
  },
  tempId: number,
  newId: number,
  patch?: Partial<T>
) {
  const existing = await table.get(tempId)
  if (!existing) return
  await table.delete(tempId)
  await table.put({ ...existing, ...patch, id: newId } as T)
}

type CommandResult = { ok: boolean; status?: number; message?: string }

function backoffMs(retries: number): number {
  const base = 5_000
  const ms = base * Math.pow(2, Math.min(6, Math.max(0, retries)))
  return Math.min(ms, 5 * 60_000)
}

async function runCommand(row: OutboxRow): Promise<CommandResult> {
  switch (row.type) {
    case 'USER_CREATE': {
      const payload = row.payload as any
      const tempId = Number(payload?.tempId)
      const data = payload?.data
      const res = await createUser(data)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const serverUser = res.data?.user
      if (serverUser?.id && Number.isFinite(tempId)) {
        await replaceRowId(lepraDb.users as any, tempId, serverUser.id, serverUser)
        await mapTempId('user', tempId, serverUser.id)
      }
      return { ok: true }
    }
    case 'USER_UPDATE': {
      const p = row.payload as any
      const id = await resolveId('user', Number(p?.id))
      const res = await updateUser({ ...p, id })
      return res.error ? { ok: false, status: res.error.status, message: res.error.message } : { ok: true }
    }
    case 'USER_DEACTIVATE': {
      const { id } = row.payload as any
      const realId = await resolveId('user', Number(id))
      const res = await deactivateUser(realId)
      return res.error ? { ok: false, status: res.error.status, message: res.error.message } : { ok: true }
    }
    case 'PRODUCT_CREATE': {
      const payload = row.payload as any
      const tempId = Number(payload?.tempId)
      const data = payload?.data
      const tiers = Array.isArray(payload?.tiers) ? payload.tiers : []
      const res = await createProduct(data)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const newId = Number(res.data?.id)
      if (Number.isFinite(newId) && Number.isFinite(tempId)) {
        let price_tiers: PriceTier[] | undefined
        if (tiers.length > 0) {
          const { createProductPriceTier } = await import('@/api/productPriceTier')
          const created: PriceTier[] = []
          for (const row of tiers) {
            const tierRes = await createProductPriceTier({
              id_product: newId,
              min_kg: Number(row.min_kg),
              price_per_kg: Number(row.price_per_kg),
            })
            if (tierRes.error) {
              return { ok: false, status: tierRes.error.status, message: tierRes.error.message }
            }
            const tierId = Number(tierRes.data?.id)
            created.push({
              id: tierId,
              min_kg: Number(row.min_kg),
              price_per_kg: Number(row.price_per_kg),
            })
          }
          price_tiers = created
        }
        await replaceRowId(lepraDb.products as any, tempId, newId, {
          ...data,
          id: newId,
          price_tiers,
        } as any)
        await mapTempId('product', tempId, newId)
      }
      return { ok: true }
    }
    case 'PRODUCT_TIERS_SYNC': {
      const p = row.payload as any
      const localProductId = Number(p?.id)
      const productId = await resolveId('product', localProductId)
      const diff = {
        create: Array.isArray(p?.create) ? p.create : [],
        update: Array.isArray(p?.update) ? p.update : [],
        delete: Array.isArray(p?.delete) ? p.delete : [],
      }
      const err = await applyTierDiffOnline(productId, diff)
      if (err) return { ok: false, message: err }

      const localKey = Number.isFinite(localProductId) ? localProductId : productId
      const existing = await lepraDb.products.get(localKey)
      if (existing) {
        const price_tiers = applyTierDiffToLocal(existing.price_tiers, diff)
        await lepraDb.products.put({ ...existing, price_tiers })
      }
      if (p?.has_tiered_pricing === false) {
        const row = await lepraDb.products.get(localKey)
        if (row) {
          await lepraDb.products.put({ ...row, has_tiered_pricing: false, price_tiers: [] })
        }
      }
      return { ok: true }
    }
    case 'PRODUCT_UPDATE': {
      const p = row.payload as any
      const id = await resolveId('product', Number(p?.id))
      const res = await updateProduct({ ...p, id })
      return res.error ? { ok: false, status: res.error.status, message: res.error.message } : { ok: true }
    }
    case 'PRODUCT_DEACTIVATE': {
      const { id } = row.payload as any
      const realId = await resolveId('product', Number(id))
      const res = await deactivateProduct(realId)
      return res.error ? { ok: false, status: res.error.status, message: res.error.message } : { ok: true }
    }
    case 'ORDER_STATUS_SET': {
      const { id, status } = row.payload as any
      const realId = await resolveId('order', Number(id))
      const res = await setOrderStatus(realId, String(status))
      return res.error ? { ok: false, status: res.error.status, message: res.error.message } : { ok: true }
    }
    case 'ORDER_PAYMENT_UPDATE': {
      const { id, payment } = row.payload as any
      const realId = await resolveId('order', Number(id))
      const res = await updateOrder({ id: realId, payment: payment ?? '' })
      return res.error ? { ok: false, status: res.error.status, message: res.error.message } : { ok: true }
    }
    case 'ORDER_PAYMENT_ADD': {
      const payload = row.payload as any
      const realOrderId = await resolveId('order', Number(payload?.order_id))
      const res = await addOrderPayment(realOrderId, {
        amount: Number(payload?.amount),
        method: String(payload?.method || 'otro'),
        paid_at: payload?.paid_at ?? null,
        note: payload?.note ?? null,
      })
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const existing = await lepraDb.orders.get(realOrderId)
      if (existing && res.data) {
        await lepraDb.orders.put({
          ...existing,
          payments: res.data.payments,
          amount_paid: res.data.amount_paid,
          balance: res.data.balance,
        })
      }
      return { ok: true }
    }
    case 'ORDER_PAYMENT_DELETE': {
      const payload = row.payload as any
      const realOrderId = await resolveId('order', Number(payload?.order_id))
      const paymentId = Number(payload?.payment_id)
      if (!Number.isFinite(paymentId) || paymentId < 0) {
        // Pago solo local: ya se eliminó del cache; nada que sincronizar.
        return { ok: true }
      }
      const res = await deleteOrderPayment(realOrderId, paymentId)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const existing = await lepraDb.orders.get(realOrderId)
      if (existing && res.data) {
        await lepraDb.orders.put({
          ...existing,
          payments: res.data.payments,
          amount_paid: res.data.amount_paid,
          balance: res.data.balance,
        })
      }
      return { ok: true }
    }
    case 'ORDER_CREATE_ADMIN': {
      const payload = row.payload as any
      const tempId = Number(payload?.tempId)
      const data = payload?.data
      // resolver dependencias si vienen IDs temporales
      const rawUserId = data?.id_user
      const hasRegisteredUser =
        rawUserId != null && rawUserId !== '' && Number(rawUserId) !== 0
      const resolved = {
        ...data,
        id_user: hasRegisteredUser ? await resolveId('user', Number(rawUserId)) : null,
        customer_name: (data?.customer_name && String(data.customer_name).trim()) || null,
        lines: Array.isArray(data?.lines)
          ? await Promise.all(
              data.lines.map(async (l: any) => ({
                id_product: await resolveId('product', Number(l?.id_product)),
                weight: l?.weight == null || l?.weight === '' ? null : Number(l.weight),
                price_per_kg: l?.price_per_kg != null ? Number(l.price_per_kg) : undefined,
              }))
            )
          : [],
      }
      const res = await createOrder(resolved as any)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const newId = Number(res.data?.id)
      if (Number.isFinite(newId) && Number.isFinite(tempId)) {
        await replaceRowId(lepraDb.orders as any, tempId, newId, {
          id: newId,
          total: Number(res.data?.total) || (data?.total ?? 0),
          lines: resolved.lines,
        } as any)
        await mapTempId('order', tempId, newId)
      }
      return { ok: true }
    }
    case 'ORDER_UPDATE': {
      const payload = row.payload as any
      const localId = Number(payload?.id)
      const data = payload?.data ?? payload
      const realId = await resolveId('order', localId)
      const rawUserId = data?.id_user
      const hasRegisteredUser =
        rawUserId != null && rawUserId !== '' && Number(rawUserId) !== 0
      const resolvedLines = Array.isArray(data?.lines)
        ? await Promise.all(
            data.lines.map(async (l: any) => ({
              id_product: await resolveId('product', Number(l?.id_product)),
              weight: l?.weight == null || l?.weight === '' ? null : Number(l.weight),
              price_per_kg: l?.price_per_kg != null ? Number(l.price_per_kg) : undefined,
            }))
          )
        : undefined
      const resolved = {
        id: realId,
        id_user: hasRegisteredUser ? await resolveId('user', Number(rawUserId)) : data?.id_user ?? null,
        customer_name:
          data?.customer_name === null
            ? null
            : (data?.customer_name && String(data.customer_name).trim()) || undefined,
        payment: data?.payment,
        extra_amount: data?.extra_amount,
        extra_note: data?.extra_note,
        lines: resolvedLines,
      }
      const res = await updateOrder(resolved as any)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const existing =
        (await lepraDb.orders.get(realId)) ??
        (localId !== realId ? await lepraDb.orders.get(localId) : undefined)
      if (existing) {
        const patch: Partial<typeof existing> = {}
        if (res.data?.total != null) patch.total = Number(res.data.total)
        if (resolvedLines) patch.lines = resolvedLines as any
        if (resolved.id_user !== undefined) patch.id_user = resolved.id_user as any
        if (resolved.extra_amount !== undefined) patch.extra_amount = resolved.extra_amount as any
        if (resolved.extra_note !== undefined) patch.extra_note = resolved.extra_note as any
        await lepraDb.orders.put({ ...existing, ...patch, id: realId })
        if (localId !== realId && localId < 0) {
          await lepraDb.orders.delete(localId).catch(() => {})
        }
      }
      return { ok: true }
    }
    case 'SUPPLIER_CREATE': {
      const payload = row.payload as any
      const tempId = Number(payload?.tempId)
      const res = await createSupplier({ name: String(payload?.data?.name || '') })
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const server = res.data?.supplier
      if (server?.id && Number.isFinite(tempId)) {
        await replaceRowId(lepraDb.suppliers as any, tempId, server.id, server)
        await mapTempId('supplier', tempId, server.id)
      }
      return { ok: true }
    }
    case 'SUPPLIER_UPDATE': {
      const p = row.payload as any
      const id = await resolveId('supplier', Number(p?.id))
      const res = await updateSupplier({ id, name: p?.name })
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      if (res.data?.supplier) await lepraDb.suppliers.put(res.data.supplier)
      return { ok: true }
    }
    case 'SUPPLIER_DEACTIVATE': {
      const { id } = row.payload as any
      const realId = await resolveId('supplier', Number(id))
      const res = await deactivateSupplier(realId)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      if (res.data?.supplier) await lepraDb.suppliers.put(res.data.supplier)
      return { ok: true }
    }
    case 'PURCHASE_CREATE': {
      const payload = row.payload as any
      const tempId = Number(payload?.tempId)
      const data = payload?.data
      const resolved = {
        ...data,
        id_supplier: await resolveId('supplier', Number(data?.id_supplier)),
        lines: Array.isArray(data?.lines)
          ? await Promise.all(
              data.lines.map(async (l: any) => ({
                id_product: await resolveId('product', Number(l?.id_product)),
                weight: Number(l?.weight),
                price_per_kg: Number(l?.price_per_kg),
              })),
            )
          : [],
      }
      const res = await createPurchase(resolved)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const server = res.data?.purchase
      const newId = Number(server?.id ?? res.data?.id)
      if (Number.isFinite(newId) && Number.isFinite(tempId)) {
        await replaceRowId(lepraDb.purchases as any, tempId, newId, server ?? { id: newId })
        await mapTempId('purchase', tempId, newId)
      }
      return { ok: true }
    }
    case 'PURCHASE_UPDATE': {
      const payload = row.payload as any
      const localId = Number(payload?.id)
      const data = payload?.data ?? payload
      const realId = await resolveId('purchase', localId)
      const resolvedLines = Array.isArray(data?.lines)
        ? await Promise.all(
            data.lines.map(async (l: any) => ({
              id_product: await resolveId('product', Number(l?.id_product)),
              weight: Number(l?.weight),
              price_per_kg: Number(l?.price_per_kg),
            })),
          )
        : []
      const resolved = {
        id: realId,
        id_supplier: await resolveId('supplier', Number(data?.id_supplier)),
        date: data?.date,
        unitemized_amount: data?.unitemized_amount,
        note: data?.note,
        lines: resolvedLines,
      }
      const res = await updatePurchase(resolved)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      if (res.data?.purchase) {
        await lepraDb.purchases.put(res.data.purchase)
        if (localId !== realId && localId < 0) {
          await lepraDb.purchases.delete(localId).catch(() => {})
        }
      }
      return { ok: true }
    }
    case 'PURCHASE_DEACTIVATE': {
      const { id } = row.payload as any
      const realId = await resolveId('purchase', Number(id))
      const res = await deactivatePurchase(realId)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      if (res.data?.purchase) await lepraDb.purchases.put(res.data.purchase)
      return { ok: true }
    }
    case 'SALARY_UPSERT': {
      const payload = row.payload as { localId?: number; data?: Record<string, unknown> }
      const localId = Number(payload?.localId)
      const res = await upsertSalaryMonth(payload.data as any)
      if (res.error) return { ok: false, status: res.error.status, message: res.error.message }
      const saved = res.data?.month
      if (saved) {
        if (Number.isFinite(localId) && localId !== saved.id) {
          await lepraDb.salaryMonths.delete(localId).catch(() => {})
        }
        await lepraDb.salaryMonths.put(saved)
      }
      return { ok: true }
    }
    default:
      return { ok: false, message: 'Unknown command' }
  }
}

export async function processOutbox(opts?: { max?: number }): Promise<ProcessResult> {
  if (!isStaffUser() || !isOnlineNow()) {
    return { processed: 0, succeeded: 0, failed: 0 }
  }

  const max = opts?.max ?? 50
  const now = Date.now()
  const pendingAll = await lepraDb.outbox.where('status').equals('pending').sortBy('createdAt')
  const pending = pendingAll.filter((r) => (r.nextAttemptAt ?? 0) <= now)

  const batch = pending.slice(0, max)
  let processed = 0
  let succeeded = 0
  let failed = 0

  for (const row of batch) {
    processed++
    await lepraDb.outbox.update(row.id, { status: 'running' })
    let res: CommandResult
    try {
      res = await runCommand(row)
    } catch (e: any) {
      if (e?.name === 'DependencyNotReadyError') {
        // Dependencia aún no sincronizada: no es un fallo real, lo dejamos pendiente.
        await lepraDb.outbox.update(row.id, { status: 'pending', lastError: e.message, nextAttemptAt: Date.now() + 2000 })
        processed--
        continue
      }
      res = { ok: false, message: e?.message || 'Error' }
    }
    if (res.ok) {
      succeeded++
      await lepraDb.outbox.update(row.id, { status: 'done', lastError: undefined })
    } else {
      if (res.status === 401 || res.status === 403) {
        // Sesión expirada: no es un fallo del ítem, queda pendiente para que
        // se reenvíe solo tras el re-login (el flag authRequired frena la cola
        // mientras tanto). Marcarlo 'failed' lo congelaba para siempre y, si
        // era una creación con ID temporal, trababa a todos sus dependientes.
        await lepraDb.outbox.update(row.id, {
          status: 'pending',
          lastError: 'Sesión expirada (vuelve a iniciar sesión)',
          nextAttemptAt: Date.now() + 5000,
        })
        processed--
        break
      }
      failed++
      await lepraDb.outbox.update(row.id, {
        status: 'failed',
        retries: row.retries + 1,
        lastError: res.message || 'Error',
        nextAttemptAt: Date.now() + backoffMs(row.retries + 1),
      })
    }
  }

  if (processed > 0) notifyOutboxChanged()
  return { processed, succeeded, failed }
}

