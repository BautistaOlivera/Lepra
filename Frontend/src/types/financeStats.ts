import type { SalesGranularity } from '@/types/salesStats'

export interface FinanceStatsParams {
  date_from?: string
  date_to?: string
  granularity?: SalesGranularity
}

export interface FinanceSummary {
  suppliers: number
  salaries: number
  expenses: number
  income: number
  result: number
}

export interface FinanceTimePoint {
  period: string
  suppliers: number
  salaries: number
  expenses: number
  income: number
  result: number
}

export interface FinanceStats {
  source: 'server' | 'local'
  generated_at: string
  filters: {
    date_from: string
    date_to: string
    granularity: SalesGranularity
  }
  summary: FinanceSummary
  time_series: FinanceTimePoint[]
}
