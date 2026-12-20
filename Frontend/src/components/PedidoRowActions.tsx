import { Button } from 'react-bootstrap'
import { Check, FileText, NotebookPen, Pencil, Undo2, X } from 'lucide-react'
import type { Order } from '@/types'

type PedidoRowActionsProps = {
  order: Order
  onEdit: () => void
  onNotas: () => void
  onPdf: () => void
  onFulfill: () => void
  onRevert: () => void
  onCancel: () => void
  layout?: 'table' | 'card' | 'tile'
}

export function PedidoRowActions({
  order,
  onEdit,
  onNotas,
  onPdf,
  onFulfill,
  onRevert,
  onCancel,
  layout = 'table',
}: PedidoRowActionsProps) {
  const isPending = order.status === 'PENDING'
  const isFulfilled = order.status === 'FULFILLED'
  const canCancel = isPending || isFulfilled
  const syncDisabled = order.id < 0
  const hasNotas = Boolean(order.payment?.trim()) || (order.payments?.length ?? 0) > 0 || (order.amount_paid ?? 0) > 0
  const editLabel = 'Editar pedido'
  const notasLabel = hasNotas ? 'Ver o editar pagos' : 'Registrar pagos'
  const pdfLabel = 'Ver o imprimir pedido'
  const fulfillTitle = syncDisabled ? 'Sincronizá el pedido antes de cumplir' : 'Marcar como cumplido'
  const revertTitle = syncDisabled
    ? 'Sincronizá el pedido antes de revertir'
    : 'Volver el pedido a pendiente'
  const cancelTitle = syncDisabled
    ? 'Sincronizá el pedido antes de cancelar'
    : isFulfilled
      ? 'Pasar de cumplido a cancelado'
      : 'Cancelar pedido'
  const isTile = layout === 'tile'
  const isCard = layout === 'card'
  const iconSize = isTile ? 18 : isCard ? 18 : 16
  const textBtnClass = isCard || isTile ? 'admin-list-action-btn' : 'admin-list-table-action-btn'
  const iconBtnClass = `${textBtnClass} admin-list-pedido-action-icon-btn`

  return (
    <div
      className={
        isTile
          ? 'admin-list-pedido-actions admin-list-pedido-actions--tile'
          : isCard
            ? 'admin-list-pedido-actions admin-list-pedido-actions--card'
            : 'admin-list-pedido-actions'
      }
    >
      <Button
        variant="outline-dark"
        size={isCard || isTile ? undefined : 'sm'}
        className={iconBtnClass}
        onClick={onEdit}
        aria-label={editLabel}
        title={editLabel}
      >
        <Pencil size={iconSize} aria-hidden />
      </Button>
      <Button
        variant={hasNotas ? 'dark' : 'outline-dark'}
        size={isCard || isTile ? undefined : 'sm'}
        className={iconBtnClass}
        onClick={onNotas}
        aria-label={notasLabel}
        title={notasLabel}
      >
        <NotebookPen size={iconSize} aria-hidden />
      </Button>
      <Button
        variant="outline-dark"
        size={isCard || isTile ? undefined : 'sm'}
        className={iconBtnClass}
        onClick={onPdf}
        aria-label={pdfLabel}
        title={pdfLabel}
      >
        <FileText size={iconSize} aria-hidden />
      </Button>
      {isPending &&
        (isTile ? (
          <Button
            variant="outline-success"
            className={iconBtnClass}
            onClick={onFulfill}
            disabled={syncDisabled}
            aria-label="Marcar como cumplido"
            title={fulfillTitle}
          >
            <Check size={iconSize} aria-hidden />
          </Button>
        ) : (
          <Button
            variant="outline-success"
            size={isCard ? undefined : 'sm'}
            className={textBtnClass}
            onClick={onFulfill}
            disabled={syncDisabled}
            title={fulfillTitle}
          >
            Cumplir
          </Button>
        ))}
      {isFulfilled &&
        (isTile ? (
          <Button
            variant="outline-warning"
            className={iconBtnClass}
            onClick={onRevert}
            disabled={syncDisabled}
            aria-label="Revertir pedido cumplido"
            title={revertTitle}
          >
            <Undo2 size={iconSize} aria-hidden />
          </Button>
        ) : (
          <Button
            variant="outline-warning"
            size={isCard ? undefined : 'sm'}
            className={textBtnClass}
            onClick={onRevert}
            disabled={syncDisabled}
            title={revertTitle}
          >
            Revertir
          </Button>
        ))}
      {canCancel &&
        (isTile ? (
          <Button
            variant="outline-danger"
            className={iconBtnClass}
            onClick={onCancel}
            disabled={syncDisabled}
            aria-label={cancelTitle}
            title={cancelTitle}
          >
            <X size={iconSize} aria-hidden />
          </Button>
        ) : (
          <Button
            variant="outline-danger"
            size={isCard ? undefined : 'sm'}
            className={textBtnClass}
            onClick={onCancel}
            disabled={syncDisabled}
            title={cancelTitle}
          >
            Cancelar
          </Button>
        ))}
    </div>
  )
}
