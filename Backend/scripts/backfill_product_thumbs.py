#!/usr/bin/env python3
"""Genera miniaturas `{uuid}_thumb.webp` para fotos de producto ya subidas."""
from __future__ import annotations

import os
import sys

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from services.product_image import UPLOAD_DIR, make_product_thumb, thumb_filename_for

SKIP_NAMES = {"lepra-logo-watermark.png"}


def main() -> int:
    if not os.path.isdir(UPLOAD_DIR):
        print(f"No existe {UPLOAD_DIR}")
        return 0

    created = 0
    skipped = 0
    failed = 0
    for name in sorted(os.listdir(UPLOAD_DIR)):
        if name in SKIP_NAMES:
            continue
        lower = name.lower()
        if not lower.endswith(".webp") or lower.endswith("_thumb.webp"):
            continue
        src = os.path.join(UPLOAD_DIR, name)
        if not os.path.isfile(src):
            continue
        dest = os.path.join(UPLOAD_DIR, thumb_filename_for(name))
        if os.path.isfile(dest):
            skipped += 1
            continue
        try:
            with open(src, "rb") as f:
                content = f.read()
            thumb = make_product_thumb(content)
            with open(dest, "wb") as f:
                f.write(thumb)
            created += 1
        except Exception as exc:
            failed += 1
            print(f"No se pudo crear thumb de {name}: {exc}", file=sys.stderr)

    print(f"Thumbs: {created} creados, {skipped} ya existían, {failed} fallaron")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
