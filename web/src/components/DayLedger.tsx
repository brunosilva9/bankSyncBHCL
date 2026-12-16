import { Fragment, useState } from 'react';
import type { Category, Movement } from '../api';
import type { LedgerDay, LedgerRow } from '../balances';
import { svgToPng } from '../chartImage';
import { clp, dayMonth, shortDate } from '../format';
import { accountNote, balancesCardSvg, dayCardSvg, type DayCardOptions } from '../ledgerImage';
import { movementTitle } from '../reportDetail';
import { CategorySelect } from './CategorySelect';
import { CopyImageButton } from './CopyImageButton';
import { LabelInput } from './LabelInput';
import { MovedBadge } from './MovedBadge';

// El detalle día a día: los movimientos de cada día con el saldo que deja cada uno y el saldo final de cada cuenta.
// Es lo que muestran el Diario y el informe (la vista "día a día"), igual en los dos.

/** Categoría o comentario de uno o varios movimientos (una nómina), igual que en Movimientos. */
export type Edit = { categoryId?: number | null | 'auto'; label?: string | null };
/** La misma edición en uno o varios movimientos (una nómina, en todos sus pagos). */
export type OnEdit = (ids: number[], edit: Edit) => void;

/** Si el detalle muestra los traspasos con cuentas propias (al comienzo, sí): se recuerda en este navegador. */
const SHOW_INTERNAL_KEY = 'syncbanks.traspasos';

/** La preferencia, compartida por el Diario y el informe. */
export function useShowInternal(): [boolean, (show: boolean) => void] {
  const [showInternal, setShowInternal] = useState(() => {
    try {
      return localStorage.getItem(SHOW_INTERNAL_KEY) !== '0';
    } catch {
      return true;
    }
  });
  return [
    showInternal,
    (show: boolean) => {
      setShowInternal(show);
      try {
        localStorage.setItem(SHOW_INTERNAL_KEY, show ? '1' : '0');
      } catch {
        // Sin almacenamiento (ventana privada): vale para esta visita.
      }
    },
  ];
}

interface DayLedgerProps {
  /** Los días del período; null mientras no llegan. */
  days: LedgerDay[] | null;
  /** El consolidado (o el de la cuenta) al empezar el período. */
  opening: number;
  /** Para la foto de cada día: las cuentas, si son varias, las categorías y por qué fecha van. */
  copy: DayCardOptions;
  /** Con línea de crédito, girar o amortizar no cambia el disponible: esos movimientos no van. */
  hasCredit: boolean;
  /** El período trae más movimientos de los que entrega la API: al detalle le pueden faltar. */
  truncated?: boolean;
  showInternal: boolean;
  onShowInternal: (show: boolean) => void;
  onEdit: OnEdit;
}

/** El detalle día a día completo: título, la nota de qué es el saldo relativo y una tarjeta por día. */
export function DayLedger({ days, opening, copy, hasCredit, truncated, showInternal, onShowInternal, onEdit }: DayLedgerProps) {
  const total = copy.multi;
  return (
    <>
      <div className="ledger-head">
        <h2 className="ledger-title">Detalle día a día</h2>
        <label className="no-print">
          <input type="checkbox" checked={showInternal} onChange={(e) => onShowInternal(e.target.checked)} /> Mostrar traspasos internos
        </label>
      </div>
      <p className="muted small ledger-note">
        Saldo relativo: el {total ? 'consolidado' : 'saldo'} después de cada movimiento, en el orden de la cartola de cada cuenta. Dentro
        del día es aproximado, porque el banco no da la hora; el del final de cada día es el real.{' '}
        {showInternal
          ? 'Los traspasos con cuentas propias van atenuados y no suman ni restan: un abono en una cuenta y un cargo en otra se compensan.'
          : 'Sin los traspasos con cuentas propias: un abono en una cuenta y un cargo en otra se compensan, así que no suman ni restan.'}{' '}
        Si en un día no se compensan, lo que queda va en una línea.
        {hasCredit && ' Los giros y amortizaciones de la línea de crédito no van: no cambian el disponible.'}
      </p>
      {truncated && <p className="warning">El período tiene más de 5.000 movimientos: al detalle le pueden faltar algunos.</p>}
      {days ? days.length > 0 && <LedgerTable days={days} opening={opening} copy={copy} onEdit={onEdit} /> : <p className="muted">Cargando…</p>}
    </>
  );
}

/** Movimientos de cada día con el saldo relativo que deja cada uno, y el saldo con que terminó el día. */
function LedgerTable({ days, opening, copy, onEdit }: { days: LedgerDay[]; opening: number; copy: DayCardOptions; onEdit: OnEdit }) {
  const { multi, categories } = copy;
  const cols = multi ? 7 : 6;
  const commentCell = (items: Movement[]) => (
    <td className="small" data-label="Comentario">
      <CommentField items={items} onEdit={onEdit} />
    </td>
  );
  const categoryCell = (items: Movement[]) => (
    <td data-label="Categoría">
      <CategoryField items={items} categories={categories} onEdit={onEdit} />
    </td>
  );
  const amounts = (amount: number, balance: number) => (
    <>
      <td className="num pos" data-label="Entró">
        {amount > 0 ? clp(amount) : ''}
      </td>
      <td className="num neg" data-label="Salió">
        {amount < 0 ? clp(-amount) : ''}
      </td>
      <td className="num" data-label="Saldo relativo">
        {clp(balance)}
      </td>
    </>
  );
  const account = (m: Movement) =>
    multi && (
      <td className="nowrap small" data-label="Cuenta">
        {m.account_name}
      </td>
    );
  const row = (r: LedgerRow) => {
    if (r.type === 'gap') {
      return (
        <tr key="gap" className="ledger-gap">
          <td colSpan={cols - 3} className="detail-cell">
            No cuadra con el día anterior: falta o sobra algún movimiento por cargar
          </td>
          {amounts(r.amount, r.balance)}
        </tr>
      );
    }
    if (r.type === 'internal') {
      return (
        <tr key="internal" className="internal">
          <td colSpan={cols - 3} className="detail-cell">
            Traspasos con cuentas propias que no se compensan en el día
          </td>
          {amounts(r.amount, r.balance)}
        </tr>
      );
    }
    if (r.type === 'movement') {
      return (
        <tr key={r.m.id} className={r.m.system_key === 'internal' ? 'internal' : undefined}>
          {account(r.m)}
          <td className="detail-cell">
            {movementTitle(r.m)}
            {r.m.provisional === 1 && <small className="badge">provisorio</small>}
            <MovedBadge items={[r.m]} />
          </td>
          {commentCell([r.m])}
          {categoryCell([r.m])}
          {amounts(r.amount, r.balance)}
        </tr>
      );
    }
    return (
      <tr key={r.key}>
        {account(r.items[0])}
        <td className="detail-cell">
          Nómina Pago Fácil · {r.items.length} pagos
          {r.batchesInDay > 1 && ` · nómina ${r.batch} de ${r.batchesInDay}`}
          <MovedBadge items={r.items} />
        </td>
        {commentCell(r.items)}
        {categoryCell(r.items)}
        {amounts(r.amount, r.balance)}
      </tr>
    );
  };

  // Cada día es una tarjeta, como las categorías en Gastos: entre una y otra, un respiro.
  const gap = (
    <tbody className="group-gap-body" aria-hidden="true">
      <tr className="group-gap">
        <td colSpan={cols} />
      </tr>
    </tbody>
  );

  return (
    <table className="detail grouped ledger">
      <thead>
        <tr>
          {multi && <th>Cuenta</th>}
          <th>Detalle</th>
          <th>Comentario</th>
          <th>Categoría</th>
          <th className="num">Entró</th>
          <th className="num">Salió</th>
          <th className="num">Saldo relativo</th>
        </tr>
      </thead>
      <tbody className="category-group group-end ledger-single">
        <tr className="group-header">
          <th colSpan={cols - 1}>Saldo inicial · al empezar el {dayMonth(days[0].day)}</th>
          <th className="num">{clp(opening)}</th>
        </tr>
      </tbody>
      {days.map((d) => (
        <Fragment key={d.day}>
          {gap}
          {d.rows.length === 0 ? (
            <tbody className="category-group group-end ledger-single quiet">
              <tr className="group-header">
                <th colSpan={cols - 1}>
                  {shortDate(d.day, true)} <small>· {d.hiddenInternal ? 'solo traspasos con cuentas propias' : 'sin movimientos'}</small>
                </th>
                <th className="num">{clp(d.closing)}</th>
              </tr>
            </tbody>
          ) : (
            <tbody className="category-group group-end">
              <tr className="group-header">
                <th colSpan={cols - 1}>{shortDate(d.day, true)}</th>
                <th className="num">
                  {/* La foto de la tarjeta del día, para pegarla en un chat o un correo. */}
                  <CopyImageButton
                    filename={`Saldo ${d.day.split('-').reverse().join('-')} - ${copy.scope}.png`.replace(/[\/:*?"<>|]/g, '')}
                    image={() => {
                      const { svg, width, height } = dayCardSvg(d, copy);
                      return svgToPng(svg, width, height);
                    }}
                  />
                </th>
              </tr>
              {d.rows.map(row)}
              <tr className="group-subtotal">
                <td colSpan={cols - 3}>Saldo al final del {dayMonth(d.day)}</td>
                <td className="num pos">{d.income ? clp(d.income) : ''}</td>
                <td className="num neg">{d.expenses ? clp(d.expenses) : ''}</td>
                <td className="num">{clp(d.closing)}</td>
              </tr>
            </tbody>
          )}
          {/* Otra tarjeta, que se copia aparte: el saldo final de cada cuenta y de qué cartola sale; suman el del día. */}
          {(d.rows.length > 0 || d.accounts.some((a) => a.cartolas > 0)) && (
            <>
              {gap}
              <tbody className="category-group group-end ledger-balances">
                <tr className="group-header">
                  <th colSpan={cols - 1}>Saldo final por cuenta · {dayMonth(d.day)}</th>
                  <th className="num">
                    <CopyImageButton
                      filename={`Saldos ${d.day.split('-').reverse().join('-')} - ${copy.scope}.png`.replace(/[\/:*?"<>|]/g, '')}
                      image={() => {
                        const { svg, width, height } = balancesCardSvg(d, copy);
                        return svgToPng(svg, width, height);
                      }}
                    />
                  </th>
                </tr>
                {d.accounts.map((a) => (
                  <tr key={a.accountId} className="ledger-account">
                    <td colSpan={cols - 1} className="detail-cell">
                      {a.name} <small className="muted">· {accountNote(a)}</small>
                    </td>
                    <td className="num" data-label="Saldo final">
                      {clp(a.available)}
                    </td>
                  </tr>
                ))}
                <tr className="group-subtotal">
                  <td colSpan={cols - 1}>{multi ? 'Total de las cuentas' : 'Saldo final'}</td>
                  <td className="num">{clp(d.closing)}</td>
                </tr>
              </tbody>
            </>
          )}
        </Fragment>
      ))}
    </table>
  );
}

// Comentario y categoría de uno o varios movimientos (una nómina, en todos sus pagos), editables en pantalla como en
// los gastos del informe. Al imprimir queda el texto: de una nómina, todos sus comentarios distintos.

export function CommentField({ items, onEdit }: { items: Movement[]; onEdit: OnEdit }) {
  const same = new Set(items.map((m) => m.label ?? '')).size === 1;
  return (
    <>
      <span className="no-print">
        <LabelInput
          value={same ? (items[0].label ?? '') : ''}
          placeholder={same ? '' : '(varias)'}
          fromRule={same && items[0].label_source === 'rule'}
          onCommit={(label) => onEdit(items.map((m) => m.id), { label })}
        />
      </span>
      <span className="print-only">{[...new Set(items.map((m) => m.label).filter(Boolean))].join(' · ')}</span>
    </>
  );
}

export function CategoryField({ items, categories, onEdit }: { items: Movement[]; categories: Category[]; onEdit: OnEdit }) {
  const same = new Set(items.map((m) => m.category_id)).size === 1;
  const c = same ? categories.find((x) => x.id === items[0].category_id) : undefined;
  return (
    <>
      <span className="no-print">
        <CategorySelect
          value={same ? items[0].category_id : null}
          source={items.length === 1 ? items[0].category_source : undefined}
          placeholder={same ? undefined : '(varias)'}
          onChange={(categoryId) => onEdit(items.map((m) => m.id), { categoryId })}
        />
      </span>
      <span className="print-only">
        {c ? (
          <>
            <span className="dot" style={{ background: c.color }} />
            {c.name}
          </>
        ) : (
          <span className="muted">{same ? 'Sin categoría' : '(varias)'}</span>
        )}
      </span>
    </>
  );
}
