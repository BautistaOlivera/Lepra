"""Gastos (compras y sueldos pagados) y ganancias cobradas de pedidos."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from typing import Sequence

from services.dashboard_stats import normalize_status, start_of_day
from services.sales_stats import Granularity, _bucket_key, _iter_period_keys


def _money(value: float) -> float:
    return round(float(value), 2)


def _as_date(value: date | datetime | None) -> date | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return start_of_day(value).date()
    return value


@dataclass(frozen=True)
class FinanceMovement:
    day: date
    suppliers: float = 0.0
    salaries: float = 0.0
    income: float = 0.0


def order_income(status: str | None, total: float, amount_paid: float) -> float:
    """Lo cobrado. Cancelado = 0. Cumplido = total. Resto = total menos saldo restante."""
    if normalize_status(status) == "CANCELED":
        return 0.0
    total_v = _money(total or 0)
    if normalize_status(status) == "FULFILLED":
        return total_v
    paid = _money(amount_paid or 0)
    balance = _money(max(0.0, total_v - paid))
    return _money(max(0.0, total_v - balance))


def order_movement(
    *,
    active: bool,
    status: str | None,
    total: float,
    amount_paid: float,
    order_date: date | datetime | None,
    created_at: datetime | None,
) -> FinanceMovement | None:
    if not active:
        return None
    amount = order_income(status, total, amount_paid)
    if amount == 0:
        return None
    day = _as_date(order_date) or _as_date(created_at)
    if day is None:
        return None
    return FinanceMovement(day=day, income=amount)


def salary_movement(
    *,
    paid: bool,
    amount: float | None,
    paid_at: date | datetime | None,
    year: int,
    month: int,
) -> FinanceMovement | None:
    if not paid or amount is None:
        return None
    day = _as_date(paid_at) or date(int(year), int(month), 1)
    return FinanceMovement(day=day, salaries=_money(amount))


def purchase_movement(
    *,
    active: bool,
    total: float,
    day: date | datetime | None,
) -> FinanceMovement | None:
    if not active:
        return None
    when = _as_date(day)
    if when is None:
        return None
    return FinanceMovement(day=when, suppliers=_money(total or 0))


def build_finance_stats(
    movements: Sequence[FinanceMovement],
    date_from: date,
    date_to: date,
    granularity: Granularity,
) -> dict[str, object]:
    in_range = [m for m in movements if date_from <= m.day <= date_to]
    keys = _iter_period_keys(date_from, date_to, granularity) if date_from <= date_to else []
    buckets: dict[str, dict[str, float]] = {key: {"suppliers": 0.0, "salaries": 0.0, "income": 0.0} for key in keys}

    for mov in in_range:
        key = _bucket_key(datetime(mov.day.year, mov.day.month, mov.day.day), granularity)
        bucket = buckets.get(key)
        if bucket is None:
            bucket = {"suppliers": 0.0, "salaries": 0.0, "income": 0.0}
            buckets[key] = bucket
            keys.append(key)
        bucket["suppliers"] += mov.suppliers
        bucket["salaries"] += mov.salaries
        bucket["income"] += mov.income

    series: list[dict[str, float | str]] = []
    for key in keys:
        raw = buckets[key]
        suppliers = _money(raw["suppliers"])
        salaries = _money(raw["salaries"])
        income = _money(raw["income"])
        expenses = _money(suppliers + salaries)
        series.append(
            {
                "period": key,
                "suppliers": suppliers,
                "salaries": salaries,
                "expenses": expenses,
                "income": income,
                "result": _money(income - expenses),
            }
        )

    suppliers_total = _money(sum(m.suppliers for m in in_range))
    salaries_total = _money(sum(m.salaries for m in in_range))
    income_total = _money(sum(m.income for m in in_range))
    expenses_total = _money(suppliers_total + salaries_total)

    return {
        "filters": {
            "date_from": date_from.isoformat(),
            "date_to": date_to.isoformat(),
            "granularity": granularity,
        },
        "summary": {
            "suppliers": suppliers_total,
            "salaries": salaries_total,
            "expenses": expenses_total,
            "income": income_total,
            "result": _money(income_total - expenses_total),
        },
        "time_series": series,
    }
