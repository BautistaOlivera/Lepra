from datetime import date, datetime, timedelta

from services.finance_stats import (
    build_finance_stats,
    order_movement,
    purchase_movement,
    salary_movement,
)


def test_pending_order_counts_only_collected():
    mov = order_movement(
        active=True,
        status="PENDING",
        total=100,
        amount_paid=40,
        order_date=date(2026, 5, 10),
        created_at=None,
    )
    assert mov is not None
    stats = build_finance_stats([mov], date(2026, 5, 1), date(2026, 5, 31), "month")
    assert stats["summary"]["income"] == 40.0
    assert stats["summary"]["result"] == 40.0


def test_fulfilled_order_counts_full_total_even_if_payments_are_short():
    mov = order_movement(
        active=True,
        status="FULFILLED",
        total=100,
        amount_paid=10,
        order_date=date(2026, 5, 10),
        created_at=None,
    )
    assert mov is not None and mov.income == 100.0
    stats = build_finance_stats([mov], date(2026, 5, 1), date(2026, 5, 31), "day")
    assert stats["summary"]["income"] == 100.0


def test_reverted_fulfilled_order_counts_only_collected_again():
    mov = order_movement(
        active=True,
        status="PENDING",
        total=100,
        amount_paid=10,
        order_date=date(2026, 5, 10),
        created_at=None,
    )
    assert mov is not None and mov.income == 10.0
    stats = build_finance_stats([mov], date(2026, 5, 1), date(2026, 5, 31), "day")
    assert stats["summary"]["income"] == 10.0


def test_canceled_order_is_excluded():
    assert (
        order_movement(
            active=True,
            status="CANCELED",
            total=100,
            amount_paid=100,
            order_date=date(2026, 5, 10),
            created_at=None,
        )
        is None
    )
    assert (
        order_movement(
            active=True,
            status="CANCELLED",
            total=80,
            amount_paid=80,
            order_date=date(2026, 5, 10),
            created_at=None,
        )
        is None
    )


def test_inactive_order_is_excluded():
    assert (
        order_movement(
            active=False,
            status="FULFILLED",
            total=50,
            amount_paid=50,
            order_date=date(2026, 5, 10),
            created_at=None,
        )
        is None
    )


def test_order_without_date_uses_created_at():
    mov = order_movement(
        active=True,
        status="FULFILLED",
        total=15,
        amount_paid=0,
        order_date=None,
        created_at=datetime(2026, 5, 8, 15, 30),
    )
    assert mov is not None and mov.day == date(2026, 5, 8)


def test_unpaid_salary_is_excluded():
    assert (
        salary_movement(
            paid=False,
            amount=50000,
            paid_at=date(2026, 5, 5),
            year=2026,
            month=5,
        )
        is None
    )
    assert (
        salary_movement(paid=True, amount=None, paid_at=date(2026, 5, 5), year=2026, month=5)
        is None
    )


def test_paid_salary_uses_paid_at():
    mov = salary_movement(
        paid=True,
        amount=80000,
        paid_at=date(2026, 6, 3),
        year=2026,
        month=5,
    )
    assert mov is not None and mov.day == date(2026, 6, 3)
    june = build_finance_stats([mov], date(2026, 6, 1), date(2026, 6, 30), "day")
    point = next(p for p in june["time_series"] if p["period"] == "2026-06-03")
    assert point["salaries"] == 80000.0
    assert point["expenses"] == 80000.0
    may = build_finance_stats([mov], date(2026, 5, 1), date(2026, 5, 31), "month")
    assert may["summary"]["salaries"] == 0.0


def test_paid_salary_without_date_uses_first_of_month():
    mov = salary_movement(paid=True, amount=1000, paid_at=None, year=2026, month=5)
    assert mov is not None and mov.day == date(2026, 5, 1)
    later = build_finance_stats([mov], date(2026, 5, 2), date(2026, 5, 31), "month")
    assert later["summary"]["salaries"] == 0.0


def test_active_purchase_counts_on_its_date_and_inactive_does_not():
    active = purchase_movement(active=True, total=250.5, day=date(2026, 5, 11))
    assert purchase_movement(active=False, total=999, day=date(2026, 5, 11)) is None
    assert active is not None
    stats = build_finance_stats([active], date(2026, 5, 10), date(2026, 5, 12), "day")
    assert stats["summary"]["suppliers"] == 250.5
    assert stats["summary"]["expenses"] == 250.5
    assert [p["period"] for p in stats["time_series"]] == ["2026-05-10", "2026-05-11", "2026-05-12"]
    assert stats["time_series"][0]["suppliers"] == 0.0
    assert stats["time_series"][1]["suppliers"] == 250.5
    assert stats["time_series"][2]["suppliers"] == 0.0


def test_result_is_income_minus_expenses():
    purchase = purchase_movement(active=True, total=30, day=date(2026, 5, 2))
    salary = salary_movement(paid=True, amount=20, paid_at=date(2026, 5, 2), year=2026, month=5)
    order = order_movement(
        active=True,
        status="PENDING",
        total=100,
        amount_paid=40,
        order_date=date(2026, 5, 4),
        created_at=None,
    )
    assert purchase is not None and salary is not None and order is not None
    stats = build_finance_stats(
        [purchase, salary, order],
        date(2026, 5, 1),
        date(2026, 5, 7),
        "week",
    )
    assert stats["summary"]["expenses"] == 50.0
    assert stats["summary"]["income"] == 40.0
    assert stats["summary"]["result"] == -10.0
    expense_week = (date(2026, 5, 2) - timedelta(days=date(2026, 5, 2).weekday())).isoformat()
    income_week = (date(2026, 5, 4) - timedelta(days=date(2026, 5, 4).weekday())).isoformat()
    by_period = {p["period"]: p for p in stats["time_series"]}
    assert by_period[expense_week]["expenses"] == 50.0
    assert by_period[income_week]["income"] == 40.0
