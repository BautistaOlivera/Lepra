import { describe, expect, it } from 'vitest'
import { aggregateFinanceStatsFromLocal, orderCollected } from './financeStatsAggregate'
import type { Order, Purchase, SalaryMonth } from '@/types'

function order(partial: Partial<Order> & Pick<Order, 'id' | 'status' | 'total'>): Order {
  return {
    id_user: 1,
    active: true,
    ...partial,
  }
}

describe('orderCollected', () => {
  it('pedido pendiente suma solo lo cobrado', () => {
    expect(orderCollected(order({ id: 1, status: 'PENDING', total: 100, amount_paid: 40 }))).toBe(40)
  })

  it('pedido cumplido suma el total aunque los pagos no lo cubran', () => {
    expect(orderCollected(order({ id: 1, status: 'FULFILLED', total: 100, amount_paid: 10 }))).toBe(100)
  })

  it('al revertir un cumplido vuelve a contar solo lo cobrado', () => {
    expect(orderCollected(order({ id: 1, status: 'PENDING', total: 100, amount_paid: 10 }))).toBe(10)
  })

  it('pedido cancelado no suma', () => {
    expect(orderCollected(order({ id: 1, status: 'CANCELED', total: 100, amount_paid: 100 }))).toBe(0)
  })
})

describe('aggregateFinanceStatsFromLocal', () => {
  const range = { date_from: '2026-05-01', date_to: '2026-05-31', granularity: 'month' as const }

  it('deja afuera sueldo impago, cancelado y compra inactiva', () => {
    const stats = aggregateFinanceStatsFromLocal(
      [
        order({ id: 1, status: 'PENDING', total: 100, amount_paid: 40, date: '2026-05-10' }),
        order({ id: 2, status: 'CANCELED', total: 80, amount_paid: 80, date: '2026-05-11' }),
        order({ id: 3, status: 'FULFILLED', total: 50, amount_paid: 0, date: '2026-05-12', active: false }),
      ],
      [
        { id: 1, id_supplier: 1, date: '2026-05-11', unitemized_amount: 0, total: 250.5, active: true },
        { id: 2, id_supplier: 1, date: '2026-05-11', unitemized_amount: 0, total: 999, active: false },
      ] satisfies Purchase[],
      [
        { id: 1, id_user: 1, year: 2026, month: 5, paid: false, amount: 50000, paid_at: '2026-05-05' },
        { id: 2, id_user: 1, year: 2026, month: 6, paid: true, amount: 80000, paid_at: '2026-06-03' },
        { id: 3, id_user: 2, year: 2026, month: 5, paid: true, amount: 1000, paid_at: null },
      ] satisfies SalaryMonth[],
      range
    )

    expect(stats.summary.suppliers).toBe(250.5)
    expect(stats.summary.salaries).toBe(1000)
    expect(stats.summary.expenses).toBe(1250.5)
    expect(stats.summary.income).toBe(40)
    expect(stats.summary.result).toBe(-1210.5)
    expect(stats.time_series).toHaveLength(1)
    expect(stats.time_series[0]?.period).toBe('2026-05')
  })

  it('llena los días vacíos del rango', () => {
    const stats = aggregateFinanceStatsFromLocal(
      [],
      [{ id: 1, id_supplier: 1, date: '2026-05-11', unitemized_amount: 0, total: 10, active: true }],
      [],
      { date_from: '2026-05-10', date_to: '2026-05-12', granularity: 'day' }
    )
    expect(stats.time_series.map((point) => point.period)).toEqual(['2026-05-10', '2026-05-11', '2026-05-12'])
    expect(stats.time_series[1]?.suppliers).toBe(10)
    expect(stats.time_series[0]?.suppliers).toBe(0)
  })

  it('sin fecha de pedido usa created_at', () => {
    const stats = aggregateFinanceStatsFromLocal(
      [order({ id: 1, status: 'FULFILLED', total: 15, amount_paid: 0, created_at: '2026-05-08T15:30:00' })],
      [],
      [],
      { date_from: '2026-05-08', date_to: '2026-05-08', granularity: 'day' }
    )
    expect(stats.summary.income).toBe(15)
  })
})
