import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getImageUrl, getThumbUrl } from '@/api/product'
import { productPlaceholderImg } from '@/lib/brandingAssets'

type ProductImageVariant = 'card' | 'detail' | 'thumb'

type ProductImageProps = {
  src?: string | null
  alt: string
  /** Categoría del producto: define el placeholder (lácteos / embutidos). */
  category?: string | null
  variant?: ProductImageVariant
  className?: string
  linkTo?: string
}

type ImageStage = 'thumb' | 'full' | 'placeholder'

function initialStage(variant: ProductImageVariant, src?: string | null): ImageStage {
  if (!src) return 'placeholder'
  return variant === 'detail' ? 'full' : 'thumb'
}

export function ProductImage({
  src,
  alt,
  category,
  variant = 'card',
  className = '',
  linkTo,
}: ProductImageProps) {
  const placeholder = productPlaceholderImg(category)
  const full = getImageUrl(src)
  const thumb = getThumbUrl(src)
  const [stage, setStage] = useState<ImageStage>(() => initialStage(variant, src))

  useEffect(() => {
    setStage(initialStage(variant, src))
  }, [src, variant])

  const url =
    stage === 'placeholder' || (!full && !thumb)
      ? placeholder
      : stage === 'thumb'
        ? thumb || full || placeholder
        : full || placeholder

  const frame = (
    <div
      className={`product-image-frame product-image-frame--${variant} ${className}`.trim()}
    >
      <img
        src={url}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => {
          setStage((prev) => {
            if (prev === 'thumb' && full && full !== thumb) return 'full'
            return 'placeholder'
          })
        }}
      />
    </div>
  )

  if (linkTo) {
    return (
      <Link to={linkTo} className="product-image-link d-block text-decoration-none">
        {frame}
      </Link>
    )
  }

  return frame
}
