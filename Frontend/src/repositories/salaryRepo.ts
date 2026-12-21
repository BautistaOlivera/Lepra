import type { SalaryMonth } from '@/types'
import { getSalaryYear } from '@/api/salary'
import { lepraDb } from '@/offline/db'
import { isAdminUser } from '@/offline/admin'
import { isOnlineNow } from '@/offline/network'
import { hasUsableCache, refreshInBackground, type OfflineFirstOptions, type RepoResult } from './offlineFirst'

type SalaryYearResult = RepoResult<{ items: SalaryMonth[] }>

async function fetchSalaryYearOnline(idUser: number, year: number): Promise<SalaryYearResult> {
  const res = await getSalaryYear(idUser, year)
  if (res.data?.items?.length) {
    await lepraDb.salaryMonths.bulkPut(res.data.items)
  }
  return res
}

async function readSalaryYearLocal(idUser: number, year: number): Promise<SalaryYearResult> {
  if (!isAdminUser()) {
    return { error: { status: 0, message: 'Sin conexión' } }
  }
  const items = await lepraDb.salaryMonths
    .where('id_user')
    .equals(idUser)
    .filter((row) => row.year === year)
    .toArray()
  return { data: { items } }
}

export async function getSalaryYearOfflineFirst(
  idUser: number,
  year: number,
  opts?: OfflineFirstOptions<{ items: SalaryMonth[] }>,
): Promise<SalaryYearResult> {
  if (isAdminUser() && (await hasUsableCache(lepraDb.salaryMonths, 'salaries_lastSync'))) {
    const local = await readSalaryYearLocal(idUser, year)
    if (isOnlineNow()) refreshInBackground(fetchSalaryYearOnline(idUser, year), opts?.onRefresh)
    return local
  }
  if (isOnlineNow()) {
    return fetchSalaryYearOnline(idUser, year)
  }
  return readSalaryYearLocal(idUser, year)
}
