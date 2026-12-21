import { useEffect } from 'react'

/** Se dispara cuando el sync del panel terminó de escribir IndexedDB. */
export const ADMIN_DATA_CHANGED_EVENT = 'lepra-admin-data-changed'

export function notifyAdminDataChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(ADMIN_DATA_CHANGED_EVENT))
  }
}

export function useAdminDataReload(reload: () => void): void {
  useEffect(() => {
    const handler = () => reload()
    window.addEventListener(ADMIN_DATA_CHANGED_EVENT, handler)
    return () => window.removeEventListener(ADMIN_DATA_CHANGED_EVENT, handler)
  }, [reload])
}
