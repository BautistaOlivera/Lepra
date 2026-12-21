import { useEffect, useState } from 'react'

const LG_MQ = '(min-width: 992px)'

function readIsLgUp(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia(LG_MQ).matches
}

function bindMediaQueryChange(mq: MediaQueryList, handler: () => void): () => void {
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }
  mq.addListener(handler)
  return () => mq.removeListener(handler)
}

/** True cuando el viewport alcanza el breakpoint `lg` de Bootstrap (992px). */
export function useIsLgUp(): boolean {
  const [isLgUp, setIsLgUp] = useState(readIsLgUp)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(LG_MQ)
    const sync = () => setIsLgUp(mq.matches)
    sync()
    return bindMediaQueryChange(mq, sync)
  }, [])

  return isLgUp
}
