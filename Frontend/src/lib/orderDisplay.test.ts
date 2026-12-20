import { describe, expect, it } from 'vitest'
import {
  orderBalance,
  orderCustomerLabel,
  orderPatchForStatus,
  pendingBalanceFromPayments,
} from './orderDisplay'

describe('orderCustomerLabel', () => {
  it('prefers user_name then customer_name', () => {
    expect(orderCustomerLabel({ user_name: 'Ana', customer_name: 'Bob', id_user: 1 })).toBe('Ana')
    expect(orderCustomerLabel({ user_name: null, customer_name: '  Mostrador  ', id_user: null })).toBe('Mostrador')
  })

  it('falls back to id or sin cliente', () => {
    expect(orderCustomerLabel({ user_name: null, customer_name: null, id_user: 5 })).toBe('Cliente #5')
    expect(orderCustomerLabel({ user_name: null, customer_name: null, id_user: null })).toBe('Sin cliente')
  })
})

describe('orderPatchForStatus', () => {
  const partial = { total: 100, amount_paid: 40, payments: [] }

  it('cumplir deja el saldo en cero', () => {
    expect(orderPatchForStatus(partial, 'FULFILLED')).toEqual({ status: 'FULFILLED', balance: 0 })
    expect(orderBalance({ ...partial, status: 'FULFILLED', balance: 0 })).toBe(0)
  })

  it('revertir a pendiente recalcula el saldo con los pagos reales', () => {
    expect(pendingBalanceFromPayments(partial)).toBe(60)
    expect(orderPatchForStatus(partial, 'PENDING')).toEqual({ status: 'PENDING', balance: 60 })
    expect(orderBalance({ ...partial, status: 'PENDING', balance: 60 })).toBe(60)
  })
})
