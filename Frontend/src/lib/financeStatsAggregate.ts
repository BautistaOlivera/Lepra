import { parseUtcFromApi } from '@/lib/dateApi'
import { orderAmountPaid } from '@/lib/orderDisplay'
import { isCanceledStatus, normalizeOrderStatus } from '@/lib/orderStatus'
import { defaultSalesPeriod, periodStart } from '@/lib/salesPeriodRange'
import type { Order, Purchase, SalaryMonth } from '@/types'
import type { FinanceStats, FinanceStatsParams, FinanceTimePoint } from '@/types/financeStats'
import type { SalesGranularity } from '@/types/salesStats'

function money(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100
}

function parseIso(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1))
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function bucketKey(day: string, granularity: SalesGranularity): string {
  if (granularity === 'day') return day
  if (granularity === 'week') return periodStart(day, 'week')
  if (granularity === 'month') return day.slice(0, 7)
  return day.slice(0, 4)
}

function advance(day: string, granularity: SalesGranularity): string {
  const d = parseIso(day)
  if (granularity === 'day') {
    d.setUTCDate(d.getUTCDate() + 1)
    return isoDate(d)
  }
  if (granularity === 'week') {
    d.setUTCDate(d.getUTCDate() + 7)
    return isoDate(d)
  }
  if (granularity === 'month') {
    return isoDate(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)))
  }
  return isoDate(new Date(Date.UTC(d.getUTCFullYear() + 1, 0, 1)))
}

function periodKeys(from: string, to: string, granularity: SalesGranularity): string[] {
  if (!from || !to || from > to) return []
  const keys: string[] = []
  const seen = new Set<string>()
  let cur = from
  while (cur <= to) {
    const key = bucketKey(cur, granularity)
    if (!seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
    const next = advance(cur, granularity)
    if (next <= cur) break
    cur = next
  }
  return keys
}

function orderDay(order: Order): string | null {
  const raw = (order.date || '').trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10)
  const created = parseUtcFromApi(order.created_at)
  if (!created || Number.isNaN(created.getTime())) return null
  return created.toISOString().slice(0, 10)
}

/** Lo cobrado. Cancelado o inactivo = 0. Cumplido = total. Resto = total menos saldo. */
export function orderCollected(order: Order): number {
  if (!order.active || isCanceledStatus(order.status)) return 0
  const total = money(Number(order.total) || 0)
  if (normalizeOrderStatus(order.status) === 'FULFILLED') return total
  const paid = orderAmountPaid(order)
  const balance = money(Math.max(0, total - paid))
  return money(Math.max(0, total - balance))
}

function salaryDay(row: SalaryMonth): { day: string; amount: number } | null {
  if (!row.paid || row.amount == null || !Number.isFinite(Number(row.amount))) return null
  const paidAt = (row.paid_at || '').trim()
  const day = /^\d{4}-\d{2}-\d{2}/.test(paidAt)
    ? paidAt.slice(0, 10)
    : `${row.year}-${String(row.month).padStart(2, '0')}-01`
  return { day, amount: money(Number(row.amount)) }
}

type Movement = { day: string; suppliers: number; salaries: number; income: number }

export function aggregateFinanceStatsFromLocal(
  orders: Order[],
  purchases: Purchase[],
  salaries: SalaryMonth[],
  params: FinanceStatsParams = {},
  now: Date = new Date()
): FinanceStats {
  const defaults = defaultSalesPeriod(now)
  const dateFrom = params.date_from || defaults.from
  const dateTo = params.date_to || defaults.to
  const granularity = params.granularity ?? defaults.granularity

  const movements: Movement[] = []

  for (const order of orders) {
    const income = orderCollected(order)
    const day = orderDay(order)
    if (!day || income === 0) continue
    movements.push({ day, suppliers: 0, salaries: 0, income })
  }

  for (const purchase of purchases) {
    if (!purchase.active) continue
    const raw = (purchase.date || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) continue
    movements.push({
      day: raw.slice(0, 10),
      suppliers: money(Number(purchase.total) || 0),
      salaries: 0,
      income: 0,
    })
  }

  for (const row of salaries) {
    const salary = salaryDay(row)
    if (!salary) continue
    movements.push({ day: salary.day, suppliers: 0, salaries: salary.amount, income: 0 })
  }

  const inRange = movements.filter((m) => m.day >= dateFrom && m.day <= dateTo)
  const keys = periodKeys(dateFrom, dateTo, granularity)
  const buckets = new Map<string, { suppliers: number; salaries: number; income: number }>()
  for (const key of keys) buckets.set(key, { suppliers: 0, salaries: 0, income: 0 })

  for (const mov of inRange) {
    const key = bucketKey(mov.day, granularity)
    const bucket = buckets.get(key) ?? { suppliers: 0, salaries: 0, income: 0 }
    bucket.suppliers += mov.suppliers
    bucket.salaries += mov.salaries
    bucket.income += mov.income
    if (!buckets.has(key)) {
      buckets.set(key, bucket)
      keys.push(key)
    }
  }

  const time_series: FinanceTimePoint[] = keys.map((period) => {
    const raw = buckets.get(period) ?? { suppliers: 0, salaries: 0, income: 0 }
    const suppliers = money(raw.suppliers)
    const salariesTotal = money(raw.salaries)
    const income = money(raw.income)
    const expenses = money(suppliers + salariesTotal)
    return {
      period,
      suppliers,
      salaries: salariesTotal,
      expenses,
      income,
      result: money(income - expenses),
    }
  })

  const suppliers = money(inRange.reduce((s, m) => s + m.suppliers, 0))
  const salariesTotal = money(inRange.reduce((s, m) => s + m.salaries, 0))
  const income = money(inRange.reduce((s, m) => s + m.income, 0))
  const expenses = money(suppliers + salariesTotal)

  return {
    source: 'local',
    generated_at: now.toISOString(),
    filters: { date_from: dateFrom, date_to: dateTo, granularity },
    summary: {
      suppliers,
      salaries: salariesTotal,
      expenses,
      income,
      result: money(income - expenses),
    },
    time_series,
  }
}
