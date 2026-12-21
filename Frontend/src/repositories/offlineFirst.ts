import { lepraDb, type MetaRow } from '@/offline/db'

export type RepoResult<T> = {
  data?: T
  error?: { status: number; message: string }
}

export type OfflineFirstOptions<T> = {
  onRefresh?: (result: RepoResult<T>) => void
}

type CacheTable = {
  count: () => Promise<number>
}

export async function hasUsableCache(
  table: CacheTable,
  lastSyncKey: MetaRow['key'],
): Promise<boolean> {
  const row = await lepraDb.meta.get(lastSyncKey)
  if ((row?.value ?? 0) > 0) return true
  return (await table.count()) > 0
}

export function refreshInBackground<T>(
  work: Promise<RepoResult<T>>,
  onRefresh?: (result: RepoResult<T>) => void,
): void {
  void work
    .then((result) => {
      onRefresh?.(result)
    })
    .catch(() => {})
}
