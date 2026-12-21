import { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button, Badge, Form, InputGroup, Card } from 'react-bootstrap'
import { LoadingCenter } from '@/components/LoadingOverlay'
import { Plus, Search, Calendar, CheckCircle2, ClipboardList } from 'lucide-react'
import { PedidoRowActions } from '@/components/PedidoRowActions'
import { createColumnHelper } from '@tanstack/react-table'
import { setOrderStatus } from '@/api/order'
import { getOrdersPaginatedOfflineFirst } from '@/repositories/ordersRepo'
import { Order } from '@/types'
import toast from 'react-hot-toast'
import { PedidoModal } from '@/components/modals/PedidoModal'
import { PedidoNotasModal } from '@/components/modals/PedidoNotasModal'
import { DataTable } from '@/components/DataTable'
import { Select } from '@/components/Select'
import { AdminFilterResetButton } from '@/components/AdminFilterResetButton'
import { isOnlineNow } from '@/offline/network'
import { enqueueCommand } from '@/offline/outbox'
import { lepraDb } from '@/offline/db'
import { useOutboxPending } from '@/offline/useOutboxPending'
import { formatDateFromApi } from '@/lib/formatDate'
import { formatMoneyWithSymbol } from '@/lib/formatMoney'
import { orderBalance, orderBalancePreview, orderCustomerLabel, orderLinesPreview, orderPatchForStatus } from '@/lib/orderDisplay'
import { DateInputAr } from '@/components/DateInputAr'
import { releaseBootstrapModalLock } from '@/lib/bootstrapModal'
import { AdminPageHero } from '@/components/AdminPageHero'
import { useConfirm } from '@/context/ConfirmContext'
import { hasPedidoDraft } from '@/lib/pedidoDraft'
import { isAdminUser } from '@/offline/admin'
import { getUsersPaginatedOfflineFirst } from '@/repositories/usersRepo'
import type { User } from '@/types'
import { useIsLgUp } from '@/hooks/useIsLgUp'
import { useAdminDataReload } from '@/offline/adminDataEvents'

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente',
  FULFILLED: 'Cumplido',
  CANCELED: 'Cancelado',
}
const STATUS_BG: Record<string, string> = {
  PENDING: 'warning',
  FULFILLED: 'success',
  CANCELED: 'secondary',
}
const PedidoPdfModal = lazy(() =>
  import('@/components/modals/PedidoPdfModal').then((m) => ({ default: m.PedidoPdfModal })),
)

const columnHelper = createColumnHelper<Order>()

function PedidoSyncBadge({ order, pending }: { order: Order; pending: boolean }) {
  if (order.id < 0 || pending) {
    return <Badge bg="warning">Pendiente</Badge>
  }
  return <CheckCircle2 size={18} className="text-success" aria-label="Sincronizado" />
}

export function Pedidos() {
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [nextCursor, setNextCursor] = useState<number | null>(null)
  const [addModalOpen, setAddModalOpen] = useState(false)
  const [editOrder, setEditOrder] = useState<Order | null>(null)
  const [pedidoDraftActive, setPedidoDraftActive] = useState(() => hasPedidoDraft())
  const [pdfOrder, setPdfOrder] = useState<Order | null>(null)
  const [notasOrder, setNotasOrder] = useState<Order | null>(null)
  const [search, setSearch] = useState('')
  const [searchDebounced, setSearchDebounced] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  // El filtro de estado puede venir preseteado por URL (?status=PENDING),
  // p. ej. desde el atajo "¡Revisar!" del dashboard.
  const [searchParams, setSearchParams] = useSearchParams()
  const statusParam = searchParams.get('status')
  const [statusFilter, setStatusFilter] = useState<string | null>(
    statusParam && statusParam in STATUS_LABELS ? statusParam : null,
  )
  const [creatorFilter, setCreatorFilter] = useState<string>('')
  const [creators, setCreators] = useState<User[]>([])
  const admin = isAdminUser()
  const isLgUp = useIsLgUp()

  function changeStatusFilter(v: string | null) {
    setStatusFilter(v)
    setSearchParams(v ? { status: v } : {}, { replace: true })
  }
  const { orders: pendingOrders, refresh: refreshPending } = useOutboxPending()
  const confirm = useConfirm()

  useEffect(() => {
    const t = setTimeout(() => setSearchDebounced(search), 300)
    return () => clearTimeout(t)
  }, [search])

  const ordersReq = useRef(0)
  const loadOrders = useCallback(async (lastId?: number) => {
    const seq = ++ordersReq.current
    setLoading(true)
    const filters: Record<string, unknown> = {}
    if (searchDebounced.trim()) filters.search = searchDebounced.trim()
    if (dateFrom) filters.date_from = dateFrom
    if (dateTo) filters.date_to = dateTo
    if (statusFilter) filters.status = statusFilter
    if (admin && creatorFilter) filters.created_by = Number(creatorFilter)
    const apply = (items: Order[], next: number | null) => {
      setOrders((prev) => (lastId ? [...prev, ...items] : items))
      setNextCursor(next)
    }
    const { data } = await getOrdersPaginatedOfflineFirst(
      {
        limit: 20,
        last_seen_id: lastId ?? null,
        filters,
      },
      lastId
        ? undefined
        : {
            onRefresh: (res) => {
              if (seq !== ordersReq.current || !res.data) return
              apply(res.data.items, res.data.next_cursor)
            },
          },
    )
    if (seq !== ordersReq.current) return
    if (data) apply(data.items, data.next_cursor)
    setLoading(false)
  }, [searchDebounced, dateFrom, dateTo, statusFilter, creatorFilter, admin])

  useEffect(() => {
    loadOrders()
  }, [loadOrders])

  useAdminDataReload(() => {
    loadOrders()
  })

  useEffect(() => {
    if (!admin) return
    Promise.all([
      getUsersPaginatedOfflineFirst(
        { limit: 20, filters: { rol: 'ADMIN', active: true } },
        {
          onRefresh: (admins) => {
            setCreators((prev) => [...(admins.data?.items ?? []), ...prev.filter((u) => u.rol !== 'ADMIN')])
          },
        },
      ),
      getUsersPaginatedOfflineFirst(
        { limit: 100, filters: { rol: 'EMPLOYEE', active: true } },
        {
          onRefresh: (employees) => {
            setCreators((prev) => [...prev.filter((u) => u.rol === 'ADMIN'), ...(employees.data?.items ?? [])])
          },
        },
      ),
    ])
      .then(([admins, employees]) => {
        setCreators([...(admins.data?.items ?? []), ...(employees.data?.items ?? [])])
      })
      .catch(() => {})
  }, [admin])

  async function handleStatusChange(order: Order, newStatus: Order['status']) {
    if (order.id < 0) {
      toast.error('Este pedido aún no está sincronizado')
      return
    }
    if (!isOnlineNow()) {
      await enqueueCommand('ORDER_STATUS_SET', { id: order.id, status: newStatus })
      await lepraDb.orders.update(order.id, orderPatchForStatus(order, newStatus))
      toast.success('Cambio guardado (pendiente de sincronizar)')
      refreshPending().catch(() => {})
      loadOrders()
      return
    }
    const { error } = await setOrderStatus(order.id, newStatus)
    if (error) toast.error(error.message)
    else {
      toast.success(newStatus === 'PENDING' ? 'Pedido revertido a pendiente' : 'Estado actualizado')
      loadOrders()
    }
  }

  async function requestFulfill(order: Order) {
    const customer = orderCustomerLabel(order)
    const ok = await confirm({
      title: 'Marcar como cumplido',
      message: `¿Confirmar que el pedido de ${customer} está cumplido?`,
      confirmLabel: 'Cumplir',
      cancelLabel: 'Volver',
      confirmVariant: 'primary',
    })
    if (!ok) return
    await handleStatusChange(order, 'FULFILLED')
  }

  async function requestRevert(order: Order) {
    const customer = orderCustomerLabel(order)
    const ok = await confirm({
      title: 'Revertir pedido cumplido',
      message: `¿Volver el pedido de ${customer} a pendiente? Se deshace el cobro que asumió cumplir y el historial de pagos queda igual.`,
      confirmLabel: 'Revertir',
      cancelLabel: 'Volver',
      confirmVariant: 'primary',
    })
    if (!ok) return
    await handleStatusChange(order, 'PENDING')
  }

  async function requestCancel(order: Order) {
    const customer = orderCustomerLabel(order)
    const fromFulfilled = order.status === 'FULFILLED'
    const ok = await confirm({
      title: fromFulfilled ? 'Cancelar pedido cumplido' : 'Cancelar pedido',
      message: fromFulfilled
        ? `¿Cancelar el pedido cumplido de ${customer}? Esta acción no se puede deshacer desde acá.`
        : `¿Cancelar el pedido de ${customer}? Esta acción no se puede deshacer desde acá.`,
      confirmLabel: 'Sí, cancelar',
      cancelLabel: 'Volver',
    })
    if (!ok) return
    await handleStatusChange(order, 'CANCELED')
  }

  function onAddModalClose(refresh?: boolean) {
    setAddModalOpen(false)
    setEditOrder(null)
    setPedidoDraftActive(hasPedidoDraft())
    releaseBootstrapModalLock()
    if (refresh) {
      refreshPending().catch(() => {})
      loadOrders()
    }
  }

  function openEdit(order: Order) {
    setAddModalOpen(false)
    setEditOrder(order)
  }

  function onPdfClose() {
    setPdfOrder(null)
    releaseBootstrapModalLock()
  }

  function onNotasClose() {
    setNotasOrder(null)
    releaseBootstrapModalLock()
  }

  function onNotasSaved(next: Order) {
    const merge = (o: Order): Order => ({
      ...o,
      ...next,
      id: o.id,
      payments: Array.isArray(next.payments) ? [...next.payments] : o.payments || [],
      amount_paid: next.amount_paid,
      balance: next.balance,
      payment: next.payment,
    })
    setOrders((prev) => prev.map((o) => (o.id === next.id ? merge(o) : o)))
    setPdfOrder((prev) => (prev?.id === next.id ? merge(prev) : prev))
    setNotasOrder((prev) => (prev?.id === next.id ? merge(prev) : prev))
    refreshPending().catch(() => {})
  }

  function clearFilters() {
    setSearch('')
    setDateFrom('')
    setDateTo('')
    changeStatusFilter(null)
    setCreatorFilter('')
  }

  const columns = [
    columnHelper.accessor('user_name', {
      header: 'Cliente',
      cell: ({ row }) => orderCustomerLabel(row.original),
    }),
    columnHelper.accessor('total', {
      header: 'Total',
      cell: (info) => formatMoneyWithSymbol(info.getValue()),
    }),
    columnHelper.display({
      id: 'balance',
      header: 'Saldo restante',
      cell: ({ row }) => {
        const balance = orderBalance(row.original)
        if (balance <= 0.009) {
          return <span className="text-success">Al día</span>
        }
        return (
          <span className="admin-list-pedido-balance">{formatMoneyWithSymbol(balance)}</span>
        )
      },
    }),
    columnHelper.accessor('created_at', {
      header: 'Fecha',
      cell: (info) => formatDateFromApi(info.row.original.created_at || info.row.original.date),
    }),
    ...(admin
      ? [
          columnHelper.accessor('created_by_name', {
            header: 'Creado por',
            cell: (info) => info.getValue() || 'Admin',
          }),
        ]
      : []),
    columnHelper.accessor('status', {
      header: 'Estado',
      cell: (info) => (
        <Badge bg={STATUS_BG[info.getValue()] || 'secondary'}>
          {STATUS_LABELS[info.getValue()] || info.getValue()}
        </Badge>
      ),
    }),
    columnHelper.display({
      id: 'sync',
      header: () => <span className="d-block text-center">Sincronización</span>,
      cell: ({ row }) => (
        <div className="text-center">
          <PedidoSyncBadge
            order={row.original}
            pending={pendingOrders.has(row.original.id)}
          />
        </div>
      ),
    }),
    columnHelper.display({
      id: 'actions',
      header: 'Acciones',
      size: 300,
      cell: ({ row }) => (
        <PedidoRowActions
          order={row.original}
          onEdit={() => openEdit(row.original)}
          onNotas={() => setNotasOrder(row.original)}
          onPdf={() => setPdfOrder(row.original)}
          onFulfill={() => requestFulfill(row.original)}
          onRevert={() => requestRevert(row.original)}
          onCancel={() => requestCancel(row.original)}
          layout="table"
        />
      ),
    }),
  ]

  return (
    <div className="admin-list-page">
      <AdminPageHero>
        <span className="d-inline-flex align-items-center gap-2">
          <ClipboardList size={28} aria-hidden />
          Pedidos
        </span>
      </AdminPageHero>

      <div className="admin-list-toolbar">
        <InputGroup className="admin-list-search">
          <InputGroup.Text>
            <Search size={18} aria-hidden />
          </InputGroup.Text>
          <Form.Control
            placeholder="Buscar por cliente..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Buscar pedidos"
          />
        </InputGroup>

        <div className="admin-list-dates-row">
          <InputGroup className="admin-list-date-field">
            <InputGroup.Text>
              <Calendar size={16} aria-hidden />
            </InputGroup.Text>
            <DateInputAr
              value={dateFrom}
              onChange={setDateFrom}
              aria-label="Fecha desde"
            />
          </InputGroup>
          <span className="admin-list-dates-sep" aria-hidden>–</span>
          <InputGroup className="admin-list-date-field">
            <InputGroup.Text>
              <Calendar size={16} aria-hidden />
            </InputGroup.Text>
            <DateInputAr
              value={dateTo}
              onChange={setDateTo}
              aria-label="Fecha hasta"
            />
          </InputGroup>
        </div>

        <div className="admin-list-filters-row">
          <div className="admin-list-filter admin-list-filter-wide">
            <Select<string>
              options={[
                { value: '', label: 'Todos los estados' },
                { value: 'PENDING', label: 'Pendiente' },
                { value: 'FULFILLED', label: 'Cumplido' },
                { value: 'CANCELED', label: 'Cancelado' },
              ]}
              value={statusFilter ?? ''}
              onChange={(v) => changeStatusFilter(v || null)}
              placeholder="Estado"
              isSearchable={false}
            />
          </div>
          <AdminFilterResetButton onClick={clearFilters} />
        </div>

        {admin ? (
          <div className="admin-list-filters-row">
            <div className="admin-list-filter admin-list-filter-wide">
              <Select<string>
                options={[
                  { value: '', label: 'Todos los creadores' },
                  ...creators.map((creator) => ({
                    value: String(creator.id),
                    label: creator.name || creator.email || `Usuario ${creator.id}`,
                  })),
                ]}
                value={creatorFilter}
                onChange={(v) => setCreatorFilter(v || '')}
                placeholder="Creado por"
                isSearchable={creators.length > 8}
              />
            </div>
          </div>
        ) : null}

        <Button className="btn-lepra admin-list-add-btn" onClick={() => setAddModalOpen(true)}>
          <Plus size={18} className="me-1" aria-hidden />{' '}
          {pedidoDraftActive ? 'Continuar pedido' : 'Nuevo pedido'}
        </Button>
      </div>

      {loading && orders.length === 0 ? (
        <LoadingCenter message="Cargando pedidos..." />
      ) : (
        <>
          {!isLgUp ? (
          <div className="admin-list-mobile">
            {orders.length === 0 ? (
              <p className="text-muted text-center py-4 mb-0">No hay pedidos con estos filtros.</p>
            ) : (
              <div className="admin-list-pedido-grid">
                {orders.map((o) => {
                  const lineCount = o.lines?.length ?? 0
                  const idLabel = o.id < 0 ? 'Nuevo' : `#${o.id}`
                  const itemsLabel =
                    lineCount === 1 ? '1 ítem' : lineCount > 0 ? `${lineCount} ítems` : 'Sin ítems'
                  const paymentPreview = orderBalancePreview(o)

                  return (
                    <Card key={o.id} className="card-lepra admin-list-pedido-tile">
                      <Card.Body>
                        <div className="admin-list-pedido-tile-header">
                          <div className="admin-list-pedido-tile-chips">
                            <Badge bg={STATUS_BG[o.status] || 'secondary'}>
                              {STATUS_LABELS[o.status] || o.status}
                            </Badge>
                            <PedidoSyncBadge order={o} pending={pendingOrders.has(o.id)} />
                          </div>
                          <div className="admin-list-pedido-tile-total">
                            {formatMoneyWithSymbol(o.total)}
                          </div>
                        </div>

                        <div className="admin-list-pedido-tile-customer">
                          {orderCustomerLabel(o)}
                        </div>
                        {admin ? (
                          <div className="small text-muted">Creado por {o.created_by_name || 'Admin'}</div>
                        ) : null}

                        <div className="admin-list-pedido-tile-meta">
                          <span>{idLabel}</span>
                          <span>{itemsLabel}</span>
                          <span>{formatDateFromApi(o.created_at || o.date)}</span>
                        </div>

                        <div className="admin-list-pedido-tile-products">
                          {orderLinesPreview(o)}
                        </div>

                        <div
                          className={
                            paymentPreview === 'Al día'
                              ? 'admin-list-pedido-tile-payment text-success'
                              : 'admin-list-pedido-tile-payment'
                          }
                          title={o.payment || undefined}
                        >
                          {paymentPreview}
                        </div>

                        <div className="admin-list-pedido-tile-actions">
                          <PedidoRowActions
                            order={o}
                            onEdit={() => openEdit(o)}
                            onNotas={() => setNotasOrder(o)}
                            onPdf={() => setPdfOrder(o)}
                            onFulfill={() => requestFulfill(o)}
                            onRevert={() => requestRevert(o)}
                            onCancel={() => requestCancel(o)}
                            layout="tile"
                          />
                        </div>
                      </Card.Body>
                    </Card>
                  )
                })}
              </div>
            )}
          </div>
          ) : (
          <div className="admin-list-desktop">
            <DataTable columns={columns} data={orders} getRowId={(row) => String(row.id)} />
          </div>
          )}
        </>
      )}

      {nextCursor && (
        <div className="text-center mt-3">
          <Button
            variant="outline-dark"
            className="admin-list-load-more"
            onClick={() => loadOrders(nextCursor)}
            disabled={loading}
          >
            {loading ? 'Cargando...' : 'Cargar más'}
          </Button>
        </div>
      )}

      {addModalOpen && !editOrder && (
        <PedidoModal show onClose={onAddModalClose} onDraftChange={setPedidoDraftActive} />
      )}
      {editOrder && (
        <PedidoModal show order={editOrder} onClose={onAddModalClose} />
      )}
      {notasOrder && (
        <PedidoNotasModal
          show
          order={notasOrder}
          onClose={onNotasClose}
          onSaved={onNotasSaved}
        />
      )}
      {pdfOrder && (
        <Suspense fallback={<LoadingCenter message="Cargando comprobante..." />}>
          <PedidoPdfModal order={pdfOrder} show onClose={onPdfClose} />
        </Suspense>
      )}
    </div>
  )
}
