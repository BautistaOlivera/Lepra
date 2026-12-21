import type { PaginatedRequest, PaginatedResponse, User } from '@/types'
import { getUsersPaginated } from '@/api/user'
import { lepraDb } from '@/offline/db'
import { isEmployeeUser, isStaffUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { clampLimit, toOfflinePage } from './pagination'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type UsersPage = RepoResult<PaginatedResponse<User>>

function filterUsers(all: User[], filters: Record<string, unknown> = {}): User[] {
  let items = all
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : ''
  if (search) {
    items = items.filter((u) =>
      [u.email, u.name ?? ''].some((x) => String(x).toLowerCase().includes(search))
    )
  }
  const rol = typeof filters.rol === 'string' ? filters.rol.trim().toUpperCase() : ''
  if (rol) items = items.filter((u) => (u.rol || '').toUpperCase() === rol)

  if (typeof filters.active === 'boolean') {
    items = items.filter((u) => u.active === filters.active)
  }
  return items
}

async function fetchUsersOnline(
  params: PaginatedRequest,
  limit: number,
  filters: Record<string, unknown>,
): Promise<UsersPage> {
  const res = await getUsersPaginated({ ...params, limit, filters })
  if (res.data?.items?.length) {
    await lepraDb.users.bulkPut(res.data.items)
  }
  return res
}

async function readUsersLocal(
  params: PaginatedRequest,
  limit: number,
  filters: Record<string, unknown>,
): Promise<UsersPage> {
  if (!isStaffUser()) {
    return { error: { status: 0, message: 'Sin conexión' } }
  }
  const all = await lepraDb.users.toArray()
  const filtered = filterUsers(all, filters)
  const page = toOfflinePage(filtered, { ...params, limit }, (u) => u.id)
  return { data: page }
}

export async function getUsersPaginatedOfflineFirst(
  params: PaginatedRequest,
  opts?: OfflineFirstOptions<PaginatedResponse<User>>,
): Promise<UsersPage> {
  const limit = clampLimit(params.limit, 20)
  const filters = { ...((params.filters ?? {}) as Record<string, unknown>) }
  if (isEmployeeUser()) filters.rol = 'CLIENT'

  if (isStaffUser() && (await hasUsableCache(lepraDb.users, 'users_lastSync'))) {
    const local = await readUsersLocal(params, limit, filters)
    if (isOnlineNow()) refreshInBackground(fetchUsersOnline(params, limit, filters), opts?.onRefresh)
    return local
  }

  if (isOnlineNow()) {
    return fetchUsersOnline(params, limit, filters)
  }

  return readUsersLocal(params, limit, filters)
}
