import type { PaginatedRequest, PaginatedResponse, Product } from '@/types'
import { getProductsPaginated } from '@/api/product'
import { lepraDb } from '@/offline/db'
import { isStaffUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { clampLimit, pageLocalByIdDesc } from './pagination'
import { mergeProductForCache } from '@/lib/productMerge'
import { isProductInCatalog, isProductInactive, productStatus } from '@/lib/productStatus'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type ProductsPage = RepoResult<PaginatedResponse<Product>>

function productMatches(p: Product, filters: Record<string, unknown> = {}): boolean {
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : ''
  if (search) {
    const hit = [p.name, p.brand ?? ''].some((x) => String(x).toLowerCase().includes(search))
    if (!hit) return false
  }
  const category = typeof filters.category === 'string' ? filters.category.trim().toLowerCase() : ''
  if (category && String(p.category ?? '').toLowerCase() !== category) return false

  const adminList = filters.admin_list === true
  const statusFilter = typeof filters.status === 'string' ? filters.status : null
  if (adminList) {
    if (statusFilter === 'inactive' || filters.active === false) return isProductInactive(p)
    if (statusFilter === 'sin_stock') return productStatus(p) === 'sin_stock'
    if (statusFilter === 'active' || filters.active === true) return isProductInCatalog(p)
    return !isProductInactive(p)
  }
  if (typeof filters.active === 'boolean') {
    if (p.active !== filters.active) return false
    if (filters.active) return isProductInCatalog(p)
    return true
  }
  return isProductInCatalog(p)
}

async function fetchProductsOnline(params: PaginatedRequest, limit: number): Promise<ProductsPage> {
  const res = await getProductsPaginated({ ...params, limit })
  if (res.data?.items?.length) {
    const existingRows = await lepraDb.products.bulkGet(res.data.items.map((item) => item.id))
    await lepraDb.products.bulkPut(
      res.data.items.map((item, i) => mergeProductForCache(existingRows[i], item)),
    )
  }
  return res
}

async function readProductsLocal(
  params: PaginatedRequest,
  limit: number,
  filters: Record<string, unknown>,
): Promise<ProductsPage> {
  if (!isStaffUser()) {
    return { error: { status: 0, message: 'Sin conexión' } }
  }
  const page = await pageLocalByIdDesc(lepraDb.products, { ...params, limit }, (p) =>
    productMatches(p, filters),
  )
  return { data: page }
}

export async function getProductsPaginatedOfflineFirst(
  params: PaginatedRequest,
  opts?: OfflineFirstOptions<PaginatedResponse<Product>>,
): Promise<ProductsPage> {
  const limit = clampLimit(params.limit, 20)
  const filters = (params.filters ?? {}) as Record<string, unknown>

  if (isStaffUser() && (await hasUsableCache(lepraDb.products, 'products_lastSync'))) {
    const local = await readProductsLocal(params, limit, filters)
    if (isOnlineNow()) refreshInBackground(fetchProductsOnline(params, limit), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    return fetchProductsOnline(params, limit)
  }

  return readProductsLocal(params, limit, filters)
}

/** Marcas únicas desde el cache local (para sugerencias al crear productos). */
export async function getExistingProductBrands(): Promise<string[]> {
  const all = await lepraDb.products.toArray()
  const set = new Map<string, string>()
  for (const p of all) {
    if (isProductInactive(p)) continue
    const brand = (p.brand || '').trim()
    if (!brand) continue
    const key = brand.toLowerCase()
    if (!set.has(key)) set.set(key, brand)
  }
  return Array.from(set.values()).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }))
}

export { productStatus, isProductInCatalog, isProductInactive }
