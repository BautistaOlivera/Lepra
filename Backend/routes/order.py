from datetime import date, datetime, timedelta, timezone
from typing import Optional
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select, or_
from sqlalchemy.orm import aliased, selectinload
from models.user import User
import traceback

from models import Order, OrderProduct, InputOrderUpdate, InputPaginatedRequestFilter
from models.order import (
    OrderCreateClient,
    OrderCreateAdmin,
    OrderProduct,
    OrderPayment,
    InputOrderPaymentCreate,
    PAYMENT_METHODS,
)
from models.product import Product
from config.db import AsyncSessionLocal
from auth.roles import require_roles
from services.pricing import line_total, unit_price_for_line, validate_line_weight
from utils.datetime_api import utc_naive_iso

order_router = APIRouter(prefix="/order", tags=["Order"])

_PAYMENT_EPS = 0.009


def _utcnow_naive():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _compute_total(lines, products: dict[int, Product]):
    total = 0.0
    for line in lines:
        product = products.get(line.id_product)
        weight = line.weight
        if weight is None:
            continue
        if product:
            total += line_total(product, float(weight), float(line.price_per_kg))
        else:
            total += round(float(weight) * float(line.price_per_kg), 2)
    return total


def _line_payload(op: OrderProduct, product: Product | None = None) -> dict:
    payload = {
        "id": op.id,
        "id_product": op.id_product,
        "weight": op.weight,
        "price_per_kg": op.price_per_kg,
    }
    if product is not None:
        payload["sold_by_piece"] = bool(product.fixed_weight)
        if product.name:
            payload["product_name"] = product.name
        brand = (product.brand or "").strip()
        if brand:
            payload["product_brand"] = brand
    return payload


def _order_display_name(order: Order) -> Optional[str]:
    if order.customer_name and str(order.customer_name).strip():
        return str(order.customer_name).strip()
    if order.user:
        return (order.user.name or order.user.email or "").strip() or order.user.email
    return None


def _order_extra_fields(order: Order) -> dict:
    amount = float(order.extra_amount or 0)
    note = (order.extra_note or "").strip() or None
    return {"extra_amount": amount, "extra_note": note}


def _payment_payload(p: OrderPayment) -> dict:
    return {
        "id": p.id,
        "id_order": p.id_order,
        "amount": float(p.amount or 0),
        "method": p.method,
        "paid_at": p.paid_at.isoformat() if p.paid_at else None,
        "note": (p.note or "").strip() or None,
        "created_at": utc_naive_iso(p.created_at),
    }


def _payments_summary(order: Order) -> dict:
    payments = list(order.payments or [])
    amount_paid = round(sum(float(p.amount or 0) for p in payments), 2)
    total = round(float(order.total or 0), 2)
    # Cumplido = cobrado: el saldo restante queda en 0.
    if (order.status or "").upper() == "FULFILLED":
        balance = 0.0
    else:
        balance = round(max(0.0, total - amount_paid), 2)
    return {
        "payments": [_payment_payload(p) for p in payments],
        "amount_paid": amount_paid,
        "balance": balance,
    }


def _is_panel(role: str) -> bool:
    return role in ("ADMIN", "EMPLOYEE")


def _creator_fields(o: Order) -> dict:
    creator = o.creator
    if creator is None or o.created_by is None:
        return {"created_by": o.created_by, "created_by_name": "Admin", "created_by_rol": None}
    name = (creator.name or "").strip() or (creator.email or "").strip() or "Admin"
    return {
        "created_by": o.created_by,
        "created_by_name": name,
        "created_by_rol": creator.rol,
    }


def _employee_denied(order: Order, role: str, user_id: int):
    if role == "EMPLOYEE" and order.created_by != user_id:
        return JSONResponse(status_code=403, content={"message": "Acceso denegado"})
    return None


def _order_payload(o: Order) -> dict:
    return {
        "id": o.id,
        "id_user": o.id_user,
        "customer_name": o.customer_name,
        "user_name": _order_display_name(o),
        **_creator_fields(o),
        "total": o.total,
        "date": o.date.isoformat() if o.date else None,
        "created_at": utc_naive_iso(o.created_at),
        "payment": o.payment,
        **_order_extra_fields(o),
        **_payments_summary(o),
        "status": o.status,
        "active": o.active,
        "lines": [_line_payload(op, op.product) for op in o.order_products],
    }


def _amount_paid(order: Order) -> float:
    return round(sum(float(p.amount or 0) for p in (order.payments or [])), 2)


def _parse_extra(body_amount: Optional[float], body_note: Optional[str]) -> tuple[float, Optional[str]] | JSONResponse:
    amount = float(body_amount or 0)
    note = (body_note or "").strip() or None
    if amount < 0:
        return JSONResponse(status_code=400, content={"message": "El saldo extra no puede ser negativo"})
    if amount > 0 and not note:
        return JSONResponse(
            status_code=400,
            content={"message": "Indicá qué productos incluye el saldo extra"},
        )
    if amount == 0:
        note = None
    return amount, note


def _resolve_unit_price(
    product: Product,
    weight_kg: Optional[float],
    override: Optional[float] = None,
) -> float:
    if override is not None:
        return float(override)
    if weight_kg is None:
        return float(product.price)
    return unit_price_for_line(product, weight_kg)


def _normalize_admin_weight(raw) -> float | None | JSONResponse:
    """None/ausente = sin pesar. 0 o negativo = error (no se confunde con vacío)."""
    if raw is None:
        return None
    try:
        weight_kg = float(raw)
    except (TypeError, ValueError):
        return JSONResponse(status_code=400, content={"message": "Peso inválido"})
    return weight_kg


def _build_admin_line(
    product: Product,
    weight_raw,
    price_override: Optional[float],
) -> tuple[OrderProduct, float] | JSONResponse:
    """Construye OrderProduct + aporte al total. weight None → subtotal 0."""
    weight_kg = _normalize_admin_weight(weight_raw)
    if isinstance(weight_kg, JSONResponse):
        return weight_kg
    err = validate_line_weight(product, weight_kg, allow_missing=True)
    if err:
        return JSONResponse(status_code=400, content={"message": err})
    price_per_kg = _resolve_unit_price(product, weight_kg, price_override)
    op = OrderProduct(
        id_product=product.id,
        weight=weight_kg,
        price_per_kg=price_per_kg,
    )
    contribution = line_total(product, weight_kg, price_per_kg)
    return op, contribution


@order_router.post("/paginated")
async def get_orders_paginated(req: Request, body: InputPaginatedRequestFilter):
    """Lista paginada de pedidos. CLIENT: los suyos como cliente. EMPLOYEE: los que creó. ADMIN: todos."""
    payload = require_roles(req.headers, ["CLIENT", "ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    user_id = int(payload["sub"])
    role = payload.get("role", "").upper()
    limit = body.limit or 20
    last_seen_id = body.last_seen_id
    filters = body.filters or {}
    search = (filters.get("search") or "").strip()
    date_from = filters.get("date_from")
    date_to = filters.get("date_to")
    status_filter = filters.get("status")
    active_filter = filters.get("active")

    async with AsyncSessionLocal() as session:
        stmt = select(Order).options(
            selectinload(Order.order_products).selectinload(OrderProduct.product),
            selectinload(Order.user),
            selectinload(Order.creator),
            selectinload(Order.payments),
        )
        if role == "CLIENT":
            stmt = stmt.where(Order.id_user == user_id)
        elif role == "EMPLOYEE":
            stmt = stmt.where(Order.created_by == user_id)
        else:
            created_by = filters.get("created_by")
            if created_by is not None and str(created_by).strip() != "":
                token = str(created_by).strip().lower()
                if token == "admin":
                    creator_alias = aliased(User)
                    stmt = stmt.outerjoin(creator_alias, Order.created_by == creator_alias.id)
                    stmt = stmt.where(
                        or_(Order.created_by.is_(None), creator_alias.rol == "ADMIN")
                    )
                else:
                    try:
                        stmt = stmt.where(Order.created_by == int(token))
                    except (TypeError, ValueError):
                        pass
        if search:
            stmt = stmt.outerjoin(Order.user)
            stmt = stmt.where(
                or_(
                    User.email.ilike(f"%{search}%"),
                    User.name.ilike(f"%{search}%"),
                    Order.customer_name.ilike(f"%{search}%"),
                )
            )
        if date_from:
            try:
                d = datetime.strptime(str(date_from)[:10], "%Y-%m-%d")
                stmt = stmt.where(Order.created_at >= d)
            except ValueError:
                pass
        if date_to:
            try:
                d = datetime.strptime(str(date_to)[:10], "%Y-%m-%d")
                d_end = d + timedelta(days=1)
                stmt = stmt.where(Order.created_at < d_end)
            except ValueError:
                pass
        if status_filter:
            stmt = stmt.where(Order.status == str(status_filter).upper())
        if active_filter is not None:
            stmt = stmt.where(Order.active.is_(bool(active_filter)))
        else:
            stmt = stmt.where(Order.active.is_(True))

        stmt = stmt.order_by(Order.id.desc())
        if last_seen_id is not None:
            stmt = stmt.where(Order.id < last_seen_id)
        stmt = stmt.limit(limit)

        result = await session.execute(stmt)
        orders = result.scalars().unique().all()

        items = [_order_payload(o) for o in orders]

        return JSONResponse(
            status_code=200,
            content={
                "items": items,
                "next_cursor": orders[-1].id if len(orders) == limit else None,
            },
        )


@order_router.get("/{order_id}")
async def get_order(req: Request, order_id: int):
    """Obtener pedido por id. CLIENT: el suyo. EMPLOYEE: si lo creó. ADMIN: cualquiera."""
    payload = require_roles(req.headers, ["CLIENT", "ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    user_id = int(payload["sub"])
    role = payload.get("role", "").upper()

    async with AsyncSessionLocal() as session:
        stmt = select(Order).where(Order.id == order_id).options(
            selectinload(Order.order_products).selectinload(OrderProduct.product),
            selectinload(Order.user),
            selectinload(Order.creator),
            selectinload(Order.payments),
        )
        result = await session.execute(stmt)
        o = result.scalar_one_or_none()
        if not o:
            return JSONResponse(status_code=404, content={"message": "Pedido no encontrado"})
        if role == "CLIENT" and o.id_user != user_id:
            return JSONResponse(status_code=403, content={"message": "Acceso denegado"})
        denied = _employee_denied(o, role, user_id)
        if denied:
            return denied

        return JSONResponse(status_code=200, content=_order_payload(o))


@order_router.post("/create-client")
async def create_order_client(req: Request, body: OrderCreateClient):
    """Crear pedido como CLIENTE. Solo CLIENT. unit_price se calcula por producto/volúmenes."""
    payload = require_roles(req.headers, ["CLIENT"])
    if isinstance(payload, JSONResponse):
        return payload

    user_id = int(payload["sub"])

    try:
        async with AsyncSessionLocal() as session:
            product_ids = [line.id_product for line in body.lines]
            stmt = select(Product).where(Product.id.in_(product_ids)).options(
                selectinload(Product.price_tiers)
            )
            result = await session.execute(stmt)
            products = { p.id: p for p in result.scalars().unique().all() }

            order_date = body.date or date.today()
            order = Order(
                id_user=user_id,
                date=order_date,
                payment=body.payment,
                status="PENDING",
                total=0,
            )
            session.add(order)
            await session.flush()

            total = 0.0
            for line in body.lines:
                product = products.get(line.id_product)
                if not product:
                    return JSONResponse(
                        status_code=400,
                        content={"message": f"Producto id {line.id_product} no encontrado"},
                    )
                weight_kg = float(line.weight)
                err = validate_line_weight(product, weight_kg)
                if err:
                    return JSONResponse(status_code=400, content={"message": err})
                price_per_kg = unit_price_for_line(product, weight_kg)
                op = OrderProduct(
                    id_order=order.id,
                    id_product=line.id_product,
                    weight=weight_kg,
                    price_per_kg=price_per_kg,
                )
                session.add(op)
                total += line_total(product, weight_kg, price_per_kg)

            order.total = total
            await session.commit()
            await session.refresh(order)

            return JSONResponse(
                status_code=201,
                content={
                    "message": "Pedido creado",
                    "id": order.id,
                    "total": order.total,
                },
            )
    except Exception as e:
        traceback.print_exc()
        return JSONResponse(status_code=500, content={"message": "Error al crear pedido"})


@order_router.post("/create-admin")
async def create_order_admin(req: Request, body: OrderCreateAdmin):
    """Crear pedido desde el panel. ADMIN o EMPLOYEE. El creador sale del token."""
    payload = require_roles(req.headers, ["ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    id_user = body.id_user
    guest_name = (body.customer_name or "").strip() or None
    if id_user is None and not guest_name:
        return JSONResponse(
            status_code=400,
            content={"message": "Indicá un cliente registrado o un nombre para el pedido"},
        )
    if id_user is not None and guest_name:
        return JSONResponse(
            status_code=400,
            content={"message": "Usá cliente registrado o nombre libre, no ambos"},
        )

    parsed_extra = _parse_extra(body.extra_amount, body.extra_note)
    if isinstance(parsed_extra, JSONResponse):
        return parsed_extra
    extra_amount, extra_note = parsed_extra

    if not body.lines:
        return JSONResponse(
            status_code=400,
            content={"message": "El pedido debe tener al menos un producto"},
        )

    try:
        async with AsyncSessionLocal() as session:
            if id_user is not None:
                user_row = await session.get(User, id_user)
                if not user_row:
                    return JSONResponse(status_code=400, content={"message": "Cliente no encontrado"})

            product_ids = [line.id_product for line in body.lines]
            stmt = select(Product).where(Product.id.in_(product_ids)).options(
                selectinload(Product.price_tiers)
            )
            result = await session.execute(stmt)
            products = { p.id: p for p in result.scalars().unique().all() }

            order_date = body.date or date.today()
            order = Order(
                id_user=id_user,
                customer_name=guest_name,
                created_by=int(payload["sub"]),
                date=order_date,
                payment=body.payment,
                extra_amount=extra_amount,
                extra_note=extra_note,
                status="PENDING",
                total=0,
            )
            session.add(order)
            await session.flush()

            total = 0.0
            for line in body.lines:
                product = products.get(line.id_product)
                if not product:
                    return JSONResponse(
                        status_code=400,
                        content={"message": f"Producto id {line.id_product} no encontrado"},
                    )
                built = _build_admin_line(product, line.weight, line.price_per_kg)
                if isinstance(built, JSONResponse):
                    return built
                op, contribution = built
                op.id_order = order.id
                session.add(op)
                total += contribution

            order.total = round(total + extra_amount, 2)
            await session.commit()
            await session.refresh(order)

            return JSONResponse(
                status_code=201,
                content={
                    "message": "Pedido creado",
                    "id": order.id,
                    "total": order.total,
                },
            )
    except Exception as e:
        traceback.print_exc()
        return JSONResponse(status_code=500, content={"message": "Error al crear pedido"})


@order_router.put("/update")
async def update_order(req: Request, body: InputOrderUpdate):
    """Actualizar pedido (datos y/o líneas). Si hay lines, se reemplazan y se recalcula total.
    Edición de líneas / cliente / extras: ADMIN o EMPLOYEE (este, solo los que creó).
    CLIENT puede actualizar payment de los propios."""
    payload = require_roles(req.headers, ["CLIENT", "ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    user_id = int(payload["sub"])
    role = payload.get("role", "").upper()

    touches_admin_fields = (
        body.lines is not None
        or body.id_user is not None
        or body.customer_name is not None
        or body.extra_amount is not None
        or body.extra_note is not None
        or body.status is not None
        or body.active is not None
        or body.date is not None
    )
    if touches_admin_fields and not _is_panel(role):
        # CLIENT solo puede tocar payment de su pedido
        if body.lines is not None or body.id_user is not None or body.customer_name is not None:
            return JSONResponse(status_code=403, content={"message": "Solo el administrador puede editar líneas del pedido"})
        if body.extra_amount is not None or body.extra_note is not None:
            return JSONResponse(status_code=403, content={"message": "Acceso denegado"})
        if body.status is not None or body.active is not None or body.date is not None:
            return JSONResponse(status_code=403, content={"message": "Acceso denegado"})

    try:
        async with AsyncSessionLocal() as session:
            stmt = select(Order).where(Order.id == body.id).options(
                selectinload(Order.order_products),
                selectinload(Order.payments),
            )
            result = await session.execute(stmt)
            order = result.scalar_one_or_none()
            if not order:
                return JSONResponse(status_code=404, content={"message": "Pedido no encontrado"})
            if role == "CLIENT" and order.id_user != user_id:
                return JSONResponse(status_code=403, content={"message": "Acceso denegado"})
            denied = _employee_denied(order, role, user_id)
            if denied:
                return denied

            if _is_panel(role):
                changing_client = body.id_user is not None or body.customer_name is not None
                if changing_client:
                    new_id_user = body.id_user if body.id_user is not None else order.id_user
                    new_guest = (
                        (body.customer_name or "").strip() or None
                        if body.customer_name is not None
                        else (order.customer_name or "").strip() or None
                    )
                    # Preferencia explícita: si mandan id_user válido, gana el registrado;
                    # si mandan customer_name no vacío, gana el nombre libre.
                    if body.id_user is not None and body.id_user:
                        new_guest = None
                    elif body.customer_name is not None and (body.customer_name or "").strip():
                        new_id_user = None

                    if new_id_user is None and not new_guest:
                        return JSONResponse(
                            status_code=400,
                            content={"message": "Indicá un cliente registrado o un nombre para el pedido"},
                        )
                    if new_id_user is not None and new_guest:
                        return JSONResponse(
                            status_code=400,
                            content={"message": "Usá cliente registrado o nombre libre, no ambos"},
                        )
                    if new_id_user is not None:
                        user_row = await session.get(User, new_id_user)
                        if not user_row:
                            return JSONResponse(status_code=400, content={"message": "Cliente no encontrado"})
                    order.id_user = new_id_user
                    order.customer_name = new_guest

                if body.extra_amount is not None or body.extra_note is not None:
                    amount_in = body.extra_amount if body.extra_amount is not None else float(order.extra_amount or 0)
                    note_in = body.extra_note if body.extra_note is not None else order.extra_note
                    parsed_extra = _parse_extra(amount_in, note_in)
                    if isinstance(parsed_extra, JSONResponse):
                        return parsed_extra
                    extra_amount, extra_note = parsed_extra
                    order.extra_amount = extra_amount
                    order.extra_note = extra_note

                if body.date is not None:
                    order.date = body.date
                if body.status is not None:
                    order.status = body.status.upper()
                if body.active is not None:
                    order.active = body.active

            if body.payment is not None:
                order.payment = body.payment

            if body.lines is not None:
                if not _is_panel(role):
                    return JSONResponse(
                        status_code=403,
                        content={"message": "Solo el administrador puede editar líneas del pedido"},
                    )
                if len(body.lines) == 0:
                    return JSONResponse(
                        status_code=400,
                        content={"message": "El pedido debe tener al menos un producto"},
                    )
                for op in order.order_products:
                    await session.delete(op)
                await session.flush()
                product_ids = [line.id_product for line in body.lines]
                stmt = select(Product).where(Product.id.in_(product_ids)).options(
                    selectinload(Product.price_tiers)
                )
                result = await session.execute(stmt)
                products = {p.id: p for p in result.scalars().unique().all()}
                total = 0.0
                for line in body.lines:
                    product = products.get(line.id_product)
                    if not product:
                        return JSONResponse(
                            status_code=400,
                            content={"message": f"Producto id {line.id_product} no encontrado"},
                        )
                    built = _build_admin_line(product, line.weight, line.price_per_kg)
                    if isinstance(built, JSONResponse):
                        return built
                    op, contribution = built
                    op.id_order = order.id
                    session.add(op)
                    total += contribution
                order.total = round(total + float(order.extra_amount or 0), 2)
            elif _is_panel(role) and (body.extra_amount is not None or body.extra_note is not None):
                # Recalcular total si solo cambió el extra (sin tocar líneas)
                lines_total = 0.0
                product_ids = [op.id_product for op in order.order_products]
                if product_ids:
                    stmt = select(Product).where(Product.id.in_(product_ids))
                    result = await session.execute(stmt)
                    products = {p.id: p for p in result.scalars().all()}
                    for op in order.order_products:
                        product = products.get(op.id_product)
                        if product:
                            lines_total += line_total(product, op.weight, float(op.price_per_kg))
                        elif op.weight is not None:
                            lines_total += round(float(op.weight) * float(op.price_per_kg), 2)
                order.total = round(lines_total + float(order.extra_amount or 0), 2)

            paid = _amount_paid(order)
            if float(order.total or 0) + _PAYMENT_EPS < paid:
                return JSONResponse(
                    status_code=400,
                    content={
                        "message": (
                            f"El total del pedido (${float(order.total or 0):.2f}) "
                            f"no puede ser menor a lo ya pagado (${paid:.2f})"
                        )
                    },
                )

            await session.commit()
            return JSONResponse(status_code=200, content={"message": "Pedido actualizado", "total": order.total})
    except Exception as e:
        traceback.print_exc()
        return JSONResponse(status_code=500, content={"message": "Error al actualizar pedido"})


@order_router.post("/{order_id}/payments")
async def add_order_payment(req: Request, order_id: int, body: InputOrderPaymentCreate):
    """Registrar un pago parcial. ADMIN, o EMPLOYEE si creó el pedido."""
    payload = require_roles(req.headers, ["ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    try:
        amount = float(body.amount)
    except (TypeError, ValueError):
        return JSONResponse(status_code=400, content={"message": "Monto inválido"})
    if amount <= 0:
        return JSONResponse(status_code=400, content={"message": "El monto debe ser mayor a 0"})

    method = (body.method or "").strip().lower()
    if method not in PAYMENT_METHODS:
        return JSONResponse(
            status_code=400,
            content={"message": "Medio de pago inválido. Use efectivo, transferencia, cheque u otro."},
        )

    note = (body.note or "").strip() or None
    paid_at = body.paid_at or date.today()

    async with AsyncSessionLocal() as session:
        stmt = (
            select(Order)
            .where(Order.id == order_id)
            .options(
                selectinload(Order.payments),
                selectinload(Order.order_products).selectinload(OrderProduct.product),
                selectinload(Order.user),
            )
        )
        result = await session.execute(stmt)
        order = result.scalar_one_or_none()
        if not order:
            return JSONResponse(status_code=404, content={"message": "Pedido no encontrado"})
        denied = _employee_denied(order, payload.get("role", "").upper(), int(payload["sub"]))
        if denied:
            return denied
        if not order.active:
            return JSONResponse(status_code=400, content={"message": "El pedido está desactivado"})

        paid = _amount_paid(order)
        total = round(float(order.total or 0), 2)
        if paid + amount > total + _PAYMENT_EPS:
            balance = round(max(0.0, total - paid), 2)
            return JSONResponse(
                status_code=400,
                content={
                    "message": (
                        f"El pago supera el saldo restante (${balance:.2f}). "
                        f"Total ${total:.2f}, ya pagado ${paid:.2f}."
                    )
                },
            )

        payment = OrderPayment(
            id_order=order.id,
            amount=round(amount, 2),
            method=method,
            paid_at=paid_at,
            note=note,
        )
        session.add(payment)
        order.updated_at = _utcnow_naive()
        await session.commit()
        await session.refresh(payment)

        pay_rows = (
            await session.execute(
                select(OrderPayment)
                .where(OrderPayment.id_order == order_id)
                .order_by(OrderPayment.paid_at.desc(), OrderPayment.id.desc())
            )
        ).scalars().all()
        amount_paid = round(sum(float(p.amount or 0) for p in pay_rows), 2)
        total = round(float(order.total or 0), 2)
        balance = (
            0.0
            if (order.status or "").upper() == "FULFILLED"
            else round(max(0.0, total - amount_paid), 2)
        )
        return JSONResponse(
            status_code=201,
            content={
                "message": "Pago registrado",
                "payment": _payment_payload(payment),
                "payments": [_payment_payload(p) for p in pay_rows],
                "amount_paid": amount_paid,
                "balance": balance,
                "total": total,
            },
        )


@order_router.delete("/{order_id}/payments/{payment_id}")
async def delete_order_payment(req: Request, order_id: int, payment_id: int):
    """Eliminar un pago del historial. ADMIN, o EMPLOYEE si creó el pedido."""
    payload = require_roles(req.headers, ["ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    async with AsyncSessionLocal() as session:
        stmt = (
            select(Order)
            .where(Order.id == order_id)
            .options(
                selectinload(Order.payments),
                selectinload(Order.order_products).selectinload(OrderProduct.product),
                selectinload(Order.user),
            )
        )
        result = await session.execute(stmt)
        order = result.scalar_one_or_none()
        if not order:
            return JSONResponse(status_code=404, content={"message": "Pedido no encontrado"})
        denied = _employee_denied(order, payload.get("role", "").upper(), int(payload["sub"]))
        if denied:
            return denied

        payment = next((p for p in order.payments if p.id == payment_id), None)
        if not payment:
            return JSONResponse(status_code=404, content={"message": "Pago no encontrado"})

        await session.delete(payment)
        order.updated_at = _utcnow_naive()
        await session.commit()

        pay_rows = (
            await session.execute(
                select(OrderPayment)
                .where(OrderPayment.id_order == order_id)
                .order_by(OrderPayment.paid_at.desc(), OrderPayment.id.desc())
            )
        ).scalars().all()
        amount_paid = round(sum(float(p.amount or 0) for p in pay_rows), 2)
        total = round(float(order.total or 0), 2)
        balance = (
            0.0
            if (order.status or "").upper() == "FULFILLED"
            else round(max(0.0, total - amount_paid), 2)
        )
        return JSONResponse(
            status_code=200,
            content={
                "message": "Pago eliminado",
                "payments": [_payment_payload(p) for p in pay_rows],
                "amount_paid": amount_paid,
                "balance": balance,
                "total": total,
            },
        )


@order_router.put("/{order_id}/deactivate")
async def deactivate_order(req: Request, order_id: int):
    """Baja lógica de pedido (active=False). ADMIN, o EMPLOYEE si lo creó."""
    payload = require_roles(req.headers, ["ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    async with AsyncSessionLocal() as session:
        stmt = select(Order).where(Order.id == order_id)
        result = await session.execute(stmt)
        order = result.scalar_one_or_none()
        if not order:
            return JSONResponse(status_code=404, content={"message": "Pedido no encontrado"})
        denied = _employee_denied(order, payload.get("role", "").upper(), int(payload["sub"]))
        if denied:
            return denied
        order.active = False
        await session.commit()
        return JSONResponse(status_code=200, content={"message": "Pedido desactivado"})


@order_router.put("/{order_id}/status")
async def set_order_status(req: Request, order_id: int, status: str = ""):
    """Cambiar estado del pedido. ADMIN, o EMPLOYEE si lo creó. Query: ?status=FULFILLED.
    PENDING desde FULFILLED revierte cumplir: el saldo vuelve a calcularse con los pagos."""
    payload = require_roles(req.headers, ["ADMIN", "EMPLOYEE"])
    if isinstance(payload, JSONResponse):
        return payload

    status = (status or "").strip().upper()
    if status not in ("PENDING", "FULFILLED", "CANCELED"):
        return JSONResponse(status_code=400, content={"message": "Estado no válido"})

    async with AsyncSessionLocal() as session:
        stmt = select(Order).where(Order.id == order_id)
        result = await session.execute(stmt)
        order = result.scalar_one_or_none()
        if not order:
            return JSONResponse(status_code=404, content={"message": "Pedido no encontrado"})
        denied = _employee_denied(order, payload.get("role", "").upper(), int(payload["sub"]))
        if denied:
            return denied
        order.status = status
        await session.commit()
        return JSONResponse(status_code=200, content={"message": f"Estado actualizado a {status}"})
