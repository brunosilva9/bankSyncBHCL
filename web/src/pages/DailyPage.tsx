import { useMemo } from 'react';
import { api, fechaParam, qs, type DailyBalances, type Movement } from '../api';
import { dayLedger, ledgerMain } from '../balances';
import { DatesSelect } from '../components/DatesSelect';
import { DayLedger, useShowInternal, type Edit } from '../components/DayLedger';
import { RangePicker } from '../components/RangePicker';
import { useFetch, useShared } from '../data';
import { presetRange, type DateRange } from '../format';
import { href, navigate } from '../router';

// Diario: el detalle día a día del saldo, el mismo que la vista "día a día" del informe (componente DayLedger).
// Cada día es una tarjeta con sus movimientos y el saldo que deja cada uno, y otra con el saldo final de cada cuenta.

/** Lo más que entrega la API de movimientos de una vez (como en el informe). */
const MAX_MOVEMENTS = 5000;

export function DailyPage({ params }: { params: Record<string, string> }) {
  const { accounts, categories, dates } = useShared();
  const range: DateRange = params.from && params.to ? { from: params.from, to: params.to } : presetRange('last30');
  const accountId = params.account ?? '';
  const setFilters = (patch: Record<string, string | undefined>) => navigate('/diario', { ...range, account: accountId || undefined, ...patch }, true);
  const [showInternal, setShowInternal] = useShowInternal();

  const fecha = fechaParam(dates);
  const balances = useFetch<DailyBalances>(`/api/balances${qs({ ...range, accounts: accountId, fecha })}`);
  // Con todos los movimientos, también los traspasos internos: el saldo del día se arma con ellos.
  const movements = useFetch<Movement[]>(`/api/movements${qs({ ...range, accountId, limit: MAX_MOVEMENTS, fecha })}`);

  const main = balances.data ? ledgerMain(balances.data) : null;
  const days = useMemo(
    () => (balances.data && movements.data ? dayLedger(balances.data, movements.data, dates, showInternal) : null),
    [balances.data, movements.data, dates, showInternal],
  );

  // Igual que en el informe: la edición se ve al instante y después se reconsulta (pasar algo a Traspaso interno
  // cambia el saldo relativo de su día).
  const saveEdit = async (ids: number[], edit: Edit) => {
    movements.setData(
      (prev) =>
        prev &&
        prev.map((m) =>
          ids.includes(m.id)
            ? {
                ...m,
                ...(edit.categoryId !== undefined && edit.categoryId !== 'auto'
                  ? { category_id: edit.categoryId, category_source: 'manual' as const }
                  : {}),
                ...(edit.label !== undefined ? { label: edit.label, label_source: edit.label ? ('manual' as const) : null } : {}),
              }
            : m,
        ),
    );
    await (ids.length === 1 ? api.patch(`/api/movements/${ids[0]}`, edit) : api.post('/api/movements/bulk', { ids, ...edit }));
    movements.refresh();
  };

  const scopeName = accountId ? (accounts.find((a) => String(a.id) === accountId)?.name ?? 'Cuenta') : 'Todas las cuentas';
  const error = balances.error ?? movements.error;

  return (
    <div className="page daily">
      <div className="toolbar no-print">
        <RangePicker value={range} onChange={(r) => setFilters({ ...r })} />
        <label>
          Cuenta{' '}
          <select value={accountId} onChange={(e) => setFilters({ account: e.target.value || undefined })}>
            <option value="">Todas</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <DatesSelect />
      </div>

      <h1>
        Diario <span className="muted">{scopeName}</span>
      </h1>
      {error && <p className="error">{error}</p>}
      {accounts.length === 0 && (
        <p className="card">
          Aún no hay cartolas cargadas. <a href={href('/importar')}>Importar cartolas</a>
        </p>
      )}
      {accounts.length > 0 && !error && (
        <>
          {days && days.length === 0 && <p className="card">No hay días con saldo en este período.</p>}
          {main && (
            <DayLedger
              days={days}
              opening={main.points[0].value}
              copy={{ scope: scopeName, multi: main.accountId === null, categories, dates }}
              hasCredit={balances.data!.accounts.some((a) => a.hasCredit)}
              truncated={(movements.data?.length ?? 0) >= MAX_MOVEMENTS}
              showInternal={showInternal}
              onShowInternal={setShowInternal}
              onEdit={saveEdit}
            />
          )}
          {!main && !balances.data && <p className="muted">Cargando…</p>}
        </>
      )}
    </div>
  );
}
