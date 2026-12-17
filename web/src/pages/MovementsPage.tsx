import { useEffect, useMemo, useState } from 'react';
import { api, fechaParam, qs, type Movement } from '../api';
import { svgToPng } from '../chartImage';
import { CategorySelect } from '../components/CategorySelect';
import { CopyImageButton } from '../components/CopyImageButton';
import { DatesSelect } from '../components/DatesSelect';
import { LabelInput } from '../components/LabelInput';
import { RangePicker } from '../components/RangePicker';
import { useFetch, useShared } from '../data';
import { clp, presetRange, shortDate, type DateRange } from '../format';
import { MovedBadge } from '../components/MovedBadge';
import { RealDateSelect } from '../components/RealDateSelect';
import { movementsCardSvg, movementsCardText } from '../movementsImage';
import { groupPayroll } from '../payroll';
import { navigate } from '../router';
import { dayOf } from '../seen';

/** Edición de un movimiento: categoría, comentario o fecha real (uno de los días en que pudo pasar). */
type Edit = { categoryId?: number | null | 'auto'; label?: string | null; realDate?: string };

/** Sugerencia que aparece tras editar un movimiento: convertir la edición en regla. */
interface Suggestion {
  movement: Movement;
  edit: Edit;
  matches: number;
}

const counterpartyName = (m: Movement) => m.payee_name ?? m.counterparty;

/** Si la tabla muestra el saldo que deja cada movimiento (al comienzo, sí): se recuerda en este navegador. */
const SHOW_BALANCE_KEY = 'syncbanks.saldo';

/**
 * El saldo que deja cada movimiento solo se entiende con la lista completa: filtrada (por ejemplo, todo lo de una
 * persona) salta de un movimiento a otro sin lo que pasó entremedio, así que se puede esconder.
 */
function useShowBalance(): [boolean, (show: boolean) => void] {
  const [showBalance, setShowBalance] = useState(() => {
    try {
      return localStorage.getItem(SHOW_BALANCE_KEY) !== '0';
    } catch {
      return true;
    }
  });
  return [
    showBalance,
    (show: boolean) => {
      setShowBalance(show);
      try {
        localStorage.setItem(SHOW_BALANCE_KEY, show ? '1' : '0');
      } catch {
        // Sin almacenamiento (ventana privada): vale para esta visita.
      }
    },
  ];
}

export function MovementsPage({ params }: { params: Record<string, string> }) {
  const { accounts, categories, reload: reloadShared, dates } = useShared();
  const range: DateRange = params.from && params.to ? { from: params.from, to: params.to } : presetRange('last30');
  const filters = { ...params, ...range };
  const setFilter = (patch: Record<string, string | number | undefined>) => navigate('/movimientos', { ...filters, ...patch }, true);

  const { data, error, loading, refresh, setData } = useFetch<Movement[]>(`/api/movements${qs({ ...filters, fecha: fechaParam(dates) })}`);
  const [groupBatches, setGroupBatches] = useState(true);
  const [showBalance, setShowBalance] = useShowBalance();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);

  const movements = data ?? [];
  const rows = useMemo(() => (groupBatches ? groupPayroll(movements, dates) : movements.map((m) => ({ type: 'single' as const, m }))), [movements, groupBatches, dates]);
  const totals = useMemo(
    () => ({
      out: movements.filter((m) => m.direction === 'C').reduce((s, m) => s + m.amount, 0),
      in: movements.filter((m) => m.direction === 'A').reduce((s, m) => s + m.amount, 0),
    }),
    [movements],
  );

  // La foto de la lista: los mismos filtros y las mismas columnas que la tabla (la cuenta, solo si hay más de una).
  const photo = useMemo(
    () => ({
      ...movementsCardText({ params, range, accounts, categories, dates }),
      multi: new Set(movements.map((m) => m.account_id)).size > 1,
      categories,
      dates,
      showBalance,
    }),
    [params, range.from, range.to, accounts, categories, dates, movements, showBalance],
  );

  const patchLocal = (ids: number[], edit: Edit) =>
    setData((prev) =>
      (prev ?? []).map((m) =>
        ids.includes(m.id)
          ? {
              ...m,
              ...(edit.categoryId !== undefined && edit.categoryId !== 'auto' ? { category_id: edit.categoryId, category_source: 'manual' as const } : {}),
              ...(edit.label !== undefined ? { label: edit.label, label_source: edit.label ? ('manual' as const) : null } : {}),
              ...(edit.realDate !== undefined ? { real_date: edit.realDate, real_date_source: 'manual' as const } : {}),
            }
          : m,
      ),
    );

  const editOne = async (m: Movement, edit: Edit) => {
    patchLocal([m.id], edit);
    await api.patch(`/api/movements/${m.id}`, edit);
    if (edit.categoryId === 'auto' || edit.label === null) refresh();
    if (edit.label) reloadShared();
    const name = counterpartyName(m);
    if (name && m.kind !== 'payroll' && edit.categoryId !== 'auto' && (edit.categoryId !== undefined || edit.label)) {
      const matches = movements.filter((o) => o.counterparty === m.counterparty).length;
      setSuggestion({ movement: m, edit, matches });
    }
  };

  const editMany = async (ids: number[], edit: Edit) => {
    patchLocal(ids, edit);
    await api.post('/api/movements/bulk', { ids, ...edit });
    if (edit.label) reloadShared();
    refresh();
  };

  const createRule = async (s: Suggestion) => {
    await api.post('/api/rules', {
      matchType: 'counterparty',
      pattern: s.movement.counterparty,
      direction: s.movement.direction,
      categoryId: typeof s.edit.categoryId === 'number' ? s.edit.categoryId : undefined,
      label: s.edit.label ?? undefined,
      // La edición recién hecha a mano pasa a ser parte de la regla.
      overrideManual: true,
      movementIds: [s.movement.id],
    });
    setSuggestion(null);
    refresh();
  };

  const toggleSelect = (ids: number[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  return (
    <div className="page">
      <div className="toolbar">
        <RangePicker value={range} onChange={(r) => setFilter({ ...r })} />
        <DatesSelect />
      </div>
      <div className="toolbar filters">
        <select value={params.accountId ?? ''} onChange={(e) => setFilter({ accountId: e.target.value || undefined })}>
          <option value="">Todas las cuentas</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select value={params.direction ?? ''} onChange={(e) => setFilter({ direction: e.target.value || undefined })}>
          <option value="">Cargos y abonos</option>
          <option value="C">Solo cargos (salidas)</option>
          <option value="A">Solo abonos (entradas)</option>
        </select>
        <select value={params.categoryId ?? ''} onChange={(e) => setFilter({ categoryId: e.target.value || undefined, categoryKey: undefined })}>
          <option value="">Todas las categorías</option>
          <option value="none">Sin categoría</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <SearchBox value={params.q ?? ''} onSearch={(q) => setFilter({ q })} />
        <label className="check">
          <input type="checkbox" checked={params.excludeInternal === '1'} onChange={(e) => setFilter({ excludeInternal: e.target.checked ? 1 : undefined })} />
          Ocultar traspasos internos y de línea
        </label>
        <label className="check">
          <input type="checkbox" checked={groupBatches} onChange={(e) => setGroupBatches(e.target.checked)} />
          Agrupar nómina
        </label>
        <label className="check" title="El saldo que dejó cada movimiento. Con la lista filtrada no se explica con lo que se ve: entremedio hay movimientos que no están en la lista">
          <input type="checkbox" checked={showBalance} onChange={(e) => setShowBalance(e.target.checked)} />
          Mostrar saldo
        </label>
        <label
          className="check"
          title="Los que ya aparecían en la cartola de un día anterior a su fecha: el banco pasa al día hábil siguiente lo que se hace de noche, en fin de semana o en feriado"
        >
          <input type="checkbox" checked={params.postdated === '1'} onChange={(e) => setFilter({ postdated: e.target.checked ? 1 : undefined })} />
          Solo los que el banco fechó después
        </label>
        {(params.label || params.kind || params.categoryKey) && (
          <button className="chip active" onClick={() => setFilter({ label: undefined, kind: undefined, batch: undefined, categoryKey: undefined })}>
            {params.label
              ? `Comentario: ${params.label}`
              : params.kind === 'payroll'
                ? 'Solo nómina'
                : params.kind === 'credit_line'
                  ? 'Solo línea de crédito'
                  : 'Solo traspasos internos'}{' '}
            ✕
          </button>
        )}
      </div>

      <div className="summary-line">
        <p className="muted">
          {movements.length} movimientos · Salió <span className="neg">{clp(totals.out)}</span> · Entró <span className="pos">{clp(totals.in)}</span>
          {loading && ' · cargando…'}
        </p>
        {/* La foto de la lista como quedó filtrada, para pegarla en un chat o un correo. */}
        {movements.length > 0 && (
          <CopyImageButton
            filename={`${photo.title} ${range.from.split('-').reverse().join('-')} a ${range.to.split('-').reverse().join('-')}.png`.replace(/[\/:*?"<>|]/g, '')}
            image={() => {
              const { svg, width, height } = movementsCardSvg(rows, photo);
              // Una lista larga da una imagen alta: al doble de resolución el navegador no la dibuja.
              return svgToPng(svg, width, height, height > 1600 ? 1 : 2);
            }}
          />
        )}
      </div>
      {error && <p className="error">{error}</p>}

      {selected.size > 0 && (
        <div className="bulkbar">
          <strong>{selected.size} seleccionados</strong>
          <LabelInput value="" placeholder="Asignar comentario…" onCommit={(label) => label && editMany([...selected], { label })} />
          <CategorySelect value={null} placeholder="Asignar categoría…" onChange={(categoryId) => editMany([...selected], { categoryId })} />
          <button onClick={() => setSelected(new Set())}>Quitar selección</button>
        </div>
      )}

      <div className="table-wrap">
        <table className="movements">
          <thead>
            <tr>
              <th />
              <th>Fecha</th>
              <th>Cuenta</th>
              <th>Descripción</th>
              <th className="num">Cargo</th>
              <th className="num">Abono</th>
              {showBalance && <th className="num">Saldo</th>}
              <th>Comentario</th>
              <th>Categoría</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) =>
              r.type === 'single' ? (
                <MovementRow
                  key={r.m.id}
                  m={r.m}
                  showBalance={showBalance}
                  selected={selected.has(r.m.id)}
                  onSelect={(on) => toggleSelect([r.m.id], on)}
                  onEdit={(e) => editOne(r.m, e)}
                />
              ) : (
                <BatchRows
                  key={r.key}
                  items={r.items}
                  showBalance={showBalance}
                  label={r.batchesInDay > 1 ? `nómina ${r.batch} de ${r.batchesInDay}` : null}
                  open={open.has(r.key)}
                  onToggle={() =>
                    setOpen((prev) => {
                      const next = new Set(prev);
                      if (next.has(r.key)) next.delete(r.key);
                      else next.add(r.key);
                      return next;
                    })
                  }
                  selected={selected}
                  onSelect={toggleSelect}
                  onEditAll={(e) => editMany(r.items.map((m) => m.id), e)}
                  onEditOne={editOne}
                />
              ),
            )}
          </tbody>
        </table>
      </div>

      {suggestion && (
        <div className="toast">
          <span>
            ¿Aplicar{' '}
            {typeof suggestion.edit.categoryId === 'number' && <strong>{categories.find((c) => c.id === suggestion.edit.categoryId)?.name}</strong>}
            {typeof suggestion.edit.categoryId === 'number' && suggestion.edit.label && ' y '}
            {suggestion.edit.label && <strong>«{suggestion.edit.label}»</strong>} a todos los {suggestion.movement.direction === 'C' ? 'pagos a' : 'abonos de'}{' '}
            <strong>{counterpartyName(suggestion.movement)}</strong>
            {suggestion.matches > 1 ? ` (${suggestion.matches} en esta vista)` : ''} y a los que lleguen en próximas cartolas?
          </span>
          <button className="primary" onClick={() => createRule(suggestion)}>
            Sí, crear regla
          </button>
          <button onClick={() => setSuggestion(null)}>Solo este</button>
        </div>
      )}
    </div>
  );
}

/**
 * La búsqueda, con su propio estado: lo que se escribe no vuelve a dibujar la tabla. Con un mes de movimientos son
 * cientos de filas, cada una con sus campos, y cada letra tardaba. Filtra con Enter.
 */
function SearchBox({ value, onSearch }: { value: string; onSearch: (q: string | undefined) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(text || undefined);
      }}
    >
      <input type="search" placeholder="Buscar nombre, comentario…" value={text} onChange={(e) => setText(e.target.value)} />
    </form>
  );
}

function Description({ m }: { m: Movement }) {
  const name = counterpartyName(m);
  return (
    <td className="desc detail-cell">
      {name && m.kind !== 'other' ? (
        <>
          <span>{name}</span>
          <small className="muted">{m.kind === 'payroll' && m.payee_name ? `Pago Fácil · ${m.counterparty}` : m.description}</small>
        </>
      ) : (
        <span>{m.description}</span>
      )}
      {m.installment_amount !== null && (
        <small className="muted">{m.installments ? `${m.installments} cuotas de ${clp(m.installment_amount)}` : `en cuotas de ${clp(m.installment_amount)}`}</small>
      )}
      {m.note && <small className="note">{m.note}</small>}
      {m.provisional === 1 && (
        <small
          className="badge"
          title={
            m.kind.startsWith('credit_card') || m.kind === 'bank_fee'
              ? 'Por facturar: se confirma al importar el estado de cuenta facturado'
              : 'De la cartola en línea: se reemplaza al importar la próxima cartola consolidada'
          }
        >
          provisorio
        </small>
      )}
    </td>
  );
}

function MovementRow({
  m,
  showBalance,
  selected,
  onSelect,
  onEdit,
  nested,
}: {
  m: Movement;
  showBalance: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onEdit: (e: Edit) => void;
  nested?: boolean;
}) {
  const { dates } = useShared();
  return (
    <tr className={`${m.system_key === 'internal' ? 'internal' : ''} ${nested ? 'nested' : ''}`}>
      <td className="pick">
        <input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} aria-label="Seleccionar" />
      </td>
      <td className="nowrap" data-label="Fecha">
        {/* Por fecha real, se puede elegir otro de los días en que pudo pasar. */}
        {dates === 'real' ? <RealDateSelect m={m} onChange={(realDate) => onEdit({ realDate })} /> : shortDate(dayOf(m, dates))}
        <MovedBadge items={[m]} />
      </td>
      <td className="nowrap small" data-label="Cuenta">
        {m.account_name}
      </td>
      <Description m={m} />
      <td className="num neg amount-cell" data-label="Cargo">
        {m.direction === 'C' ? clp(m.amount) : ''}
      </td>
      <td className="num pos amount-cell" data-label="Abono">
        {m.direction === 'A' ? clp(m.amount) : ''}
      </td>
      {showBalance && (
        <td className="num muted small" data-label="Saldo">
          {clp(m.balance_after)}
        </td>
      )}
      <td data-label="Comentario">
        <LabelInput value={m.label ?? ''} fromRule={m.label_source === 'rule'} onCommit={(label) => onEdit({ label })} />
      </td>
      <td data-label="Categoría">
        <CategorySelect value={m.category_id} source={m.category_source} onChange={(categoryId) => onEdit({ categoryId })} />
      </td>
    </tr>
  );
}

function BatchRows(props: {
  items: Movement[];
  showBalance: boolean;
  label: string | null;
  open: boolean;
  onToggle: () => void;
  selected: Set<number>;
  onSelect: (ids: number[], on: boolean) => void;
  onEditAll: (e: Edit) => void;
  onEditOne: (m: Movement, e: Edit) => void;
}) {
  const { items, open } = props;
  const { dates } = useShared();
  const first = items[0];
  const total = items.reduce((s, m) => s + m.amount, 0);
  const ids = items.map((m) => m.id);
  const allSelected = ids.every((id) => props.selected.has(id));
  const categoryIds = new Set(items.map((m) => m.category_id));
  const labels = new Set(items.map((m) => m.label ?? ''));
  // La nómina entera cambia de día si todos sus pagos tienen la misma fecha real y los mismos días posibles.
  const sameDays = new Set(items.map((m) => `${m.real_date}|${JSON.stringify(m.real_date_window ?? null)}`)).size === 1;
  return (
    <>
      <tr className="batch">
        <td className="pick">
          <input type="checkbox" checked={allSelected} onChange={(e) => props.onSelect(ids, e.target.checked)} aria-label="Seleccionar nómina" />
        </td>
        <td className="nowrap" data-label="Fecha">
          {dates === 'real' && sameDays ? <RealDateSelect m={first} onChange={(realDate) => props.onEditAll({ realDate })} /> : shortDate(dayOf(first, dates))}
          <MovedBadge items={items} />
        </td>
        <td className="nowrap small" data-label="Cuenta">
          {first.account_name}
        </td>
        <td className="desc detail-cell">
          <button className="link" onClick={props.onToggle}>
            {open ? '▾' : '▸'} Nómina Pago Fácil · {items.length} pagos{props.label && ` · ${props.label}`}
          </button>
        </td>
        <td className="num neg amount-cell" data-label="Total">
          {clp(total)}
        </td>
        <td />
        {props.showBalance && (
          <td className="num muted small" data-label="Saldo">
            {clp(first.balance_after)}
          </td>
        )}
        <td data-label="Comentario">
          <LabelInput value={labels.size === 1 ? (first.label ?? '') : ''} placeholder={labels.size > 1 ? '(varias)' : ''} onCommit={(label) => props.onEditAll({ label })} />
        </td>
        <td data-label="Categoría">
          <CategorySelect value={categoryIds.size === 1 ? first.category_id : null} placeholder="(varias)" onChange={(categoryId) => props.onEditAll({ categoryId })} />
        </td>
      </tr>
      {open &&
        items.map((m) => (
          <MovementRow
            key={m.id}
            m={m}
            nested
            showBalance={props.showBalance}
            selected={props.selected.has(m.id)}
            onSelect={(on) => props.onSelect([m.id], on)}
            onEdit={(e) => props.onEditOne(m, e)}
          />
        ))}
    </>
  );
}
