import { describe, expect, it } from 'vitest'
import { getThumbUrl } from './client'

describe('getThumbUrl', () => {
  it('derives the thumb path from a relative upload', () => {
    expect(getThumbUrl('/uploads/abc123.webp')).toContain('/uploads/abc123_thumb.webp')
  })

  it('keeps non-upload urls unchanged', () => {
    expect(getThumbUrl('https://cdn.example/foto.jpg')).toBe('https://cdn.example/foto.jpg')
  })
})
