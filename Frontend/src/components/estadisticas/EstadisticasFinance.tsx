import { useMemo } from 'react'
import { Card, Col, Row } from 'react-bootstrap'
import { Bar, BarChart, CartesianGrid, Cell, Legend, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartFrame } from '@/components/ChartFrame'
import { CHART, formatMoney, formatMoneyAxis } from '@/components/dashboard/chartTheme'
import { isLegacyClient } from '@/lib/legacyBrowser'
import type { SalesGranularity } from '@/types/salesStats'
import type { FinanceStats } from '@/types/financeStats'

const GRANULARITY_LABELS: Record<SalesGranularity, string> = {
  day: 'Por día',
  week: 'Por semana',
  month: 'Por mes',
  year: 'Por año',
}

const EXPENSE_COLOR = '#c45c5c'
const LEGACY_SERIES_CAP = 45

function formatPeriodLabel(period: string, granularity: SalesGranularity): string {
  if (granularity === 'year') return period
  if (granularity === 'month') {
    const [y, m] = period.split('-')
    return `${m}/${y}`
  }
  if (granularity === 'week' || granularity === 'day') {
    const [, mo, d] = period.split('-')
    return `${d}/${mo}`
  }
  return period
}

type Props = {
  stats: FinanceStats
}

export function EstadisticasFinance({ stats }: Props) {
  const { summary } = stats
  const granularity = stats.filters.granularity
  const granLabel = GRANULARITY_LABELS[granularity]
  const legacy = isLegacyClient()
  const animate = !legacy

  const seriesData = useMemo(() => {
    const mapped = stats.time_series.map((point) => ({
      ...point,
      label: formatPeriodLabel(point.period, granularity),
    }))
    if (legacy && mapped.length > LEGACY_SERIES_CAP) return mapped.slice(-LEGACY_SERIES_CAP)
    return mapped
  }, [stats.time_series, granularity, legacy])

  const breakdown = useMemo(
    () => [
      { name: 'Proveedores', value: summary.suppliers, fill: CHART.black },
      { name: 'Sueldos', value: summary.salaries, fill: CHART.yellow },
      { name: 'Ganancias', value: summary.income, fill: CHART.fulfilled },
    ],
    [summary.suppliers, summary.salaries, summary.income]
  )

  const resultClass = summary.result < 0 ? 'text-danger' : summary.result > 0 ? 'text-success' : ''

  return (
    <div className="estadisticas-charts-page">
      <Row className="g-3 g-md-4 mb-4 estadisticas-kpis">
        <Col xs={12} md={4}>
          <Card className="card-lepra border-0 shadow-sm h-100">
            <Card.Body>
              <Card.Text className="text-muted small mb-1">Gastos</Card.Text>
              <Card.Title className="mb-0 estadisticas-kpi-value">{formatMoney(summary.expenses)}</Card.Title>
              <Card.Text className="text-muted small mb-0 mt-1">Proveedores y sueldos</Card.Text>
            </Card.Body>
          </Card>
        </Col>
        <Col xs={12} md={4}>
          <Card className="card-lepra border-0 shadow-sm h-100">
            <Card.Body>
              <Card.Text className="text-muted small mb-1">Ganancias</Card.Text>
              <Card.Title className="mb-0 estadisticas-kpi-value">{formatMoney(summary.income)}</Card.Title>
              <Card.Text className="text-muted small mb-0 mt-1">Cobrado de pedidos</Card.Text>
            </Card.Body>
          </Card>
        </Col>
        <Col xs={12} md={4}>
          <Card className="card-lepra border-0 shadow-sm h-100">
            <Card.Body>
              <Card.Text className="text-muted small mb-1">Resultado</Card.Text>
              <Card.Title className={`mb-0 estadisticas-kpi-value ${resultClass}`}>
                {formatMoney(summary.result)}
              </Card.Title>
              <Card.Text className="text-muted small mb-0 mt-1">Ganancias − gastos</Card.Text>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Row className="g-3 g-md-4 estadisticas-charts">
        <Col lg={8}>
          <Card className="card-lepra border-0 shadow-sm h-100">
            <Card.Body>
              <Card.Title className="h6 mb-3">Gastos y ganancias — {granLabel}</Card.Title>
              {seriesData.length === 0 ? (
                <p className="text-muted small mb-0">Sin datos en el período seleccionado</p>
              ) : (
                <ChartFrame height={300} className="estadisticas-chart-frame">
                  <BarChart data={seriesData} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" />
                    <XAxis dataKey="label" tick={{ fill: CHART.gray, fontSize: 11 }} interval="preserveStartEnd" />
                    <YAxis
                      tick={{ fill: CHART.gray, fontSize: 11 }}
                      tickFormatter={(value: number) => formatMoneyAxis(value)}
                      width={52}
                    />
                    <Tooltip formatter={(value) => formatMoney(Number(value))} />
                    <Legend />
                    <Bar
                      dataKey="expenses"
                      name="Gastos"
                      fill={EXPENSE_COLOR}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={animate}
                    />
                    <Bar
                      dataKey="income"
                      name="Ganancias"
                      fill={CHART.fulfilled}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={animate}
                    />
                  </BarChart>
                </ChartFrame>
              )}
            </Card.Body>
          </Card>
        </Col>
        <Col lg={4}>
          <Card className="card-lepra border-0 shadow-sm h-100">
            <Card.Body>
              <Card.Title className="h6 mb-3">Del período</Card.Title>
              <ChartFrame height={240} className="estadisticas-chart-frame">
                <BarChart
                  layout="vertical"
                  data={breakdown}
                  margin={{ top: 4, right: 12, left: 0, bottom: 4 }}
                >
                  <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fill: CHART.gray, fontSize: 11 }} tickFormatter={(value: number) => formatMoneyAxis(value)} />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={96}
                    tick={{ fill: CHART.gray, fontSize: 12 }}
                  />
                  <Tooltip formatter={(value) => formatMoney(Number(value))} />
                  <Bar dataKey="value" name="Monto" radius={[0, 4, 4, 0]} isAnimationActive={animate}>
                    {breakdown.map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartFrame>
            </Card.Body>
          </Card>
        </Col>
      </Row>
    </div>
  )
}
