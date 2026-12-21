import type { PaginatedRequest, PaginatedResponse, User } from '@/types'
import { getUsersPaginated } from '@/api/user'
import { lepraDb } from '@/offline/db'
import { isEmployeeUser, isStaffUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { clampLimit, pageLocalByIdDesc } from './pagination'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type UsersPage = RepoResult<PaginatedResponse<User>>

function userMatches(u: User, filters: Record<string, unknown> = {}): boolean {
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : ''
  if (search) {
    const hit = [u.email, u.name ?? ''].some((x) => String(x).toLowerCase().includes(search))
    if (!hit) return false
  }
  const rol = typeof filters.rol === 'string' ? filters.rol.trim().toUpperCase() : ''
  if (rol && (u.rol || '').toUpperCase() !== rol) return false
  if (typeof filters.active === 'boolean' && u.active !== filters.active) return false
  return true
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
  const page = await pageLocalByIdDesc(lepraDb.users, { ...params, limit }, (u) =>
    userMatches(u, filters),
  )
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
