import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BalancePoint, Category, DailyBalances, Movement } from '../api';
import { DataProvider } from '../data';
import { clp } from '../format';
import { DailyPage } from './DailyPage';

// El Diario muestra el detalle día a día, el mismo del informe: viernes 13 y sábado 14 de noviembre de 2026, con dos
// cuentas (la Dos con línea de crédito, así que cuenta su disponible).
const point = (day: string, closing: number, available: number, cartolas = 0, lastSeenAt: string | null = null): BalancePoint => ({
  day,
  closing,
  available,
  cartolas,
  lastSeenAt,
  lastImportedAt: null,
});
const balances: DailyBalances = {
  from: '2026-11-13',
  to: '2026-11-14',
  accounts: [
    {
      accountId: 1,
      name: 'Cuenta Uno',
      hasCredit: false,
      opening: { closing: 0, available: 0 },
      days: [point('2026-11-13', 1000, 1000, 1, '2026-11-14T01:00:00.000Z'), point('2026-11-14', 800, 800, 1)],
    },
    {
      accountId: 2,
      name: 'Cuenta Dos',
      hasCredit: true,
      opening: { closing: 400, available: 1400 },
      days: [point('2026-11-13', 400, 1400), point('2026-11-14', 400, 1400, 1)],
    },
  ],
};
const mv = (id: number, date: string, amount: number, direction: 'A' | 'C', description: string, extra: Partial<Movement> = {}): Movement => ({
  id,
  account_id: 1,
  account_name: 'Cuenta Uno',
  date,
  seq: 0,
  amount,
  direction,
  description,
  doc_number: null,
  kind: 'other',
  counterparty: null,
  payee_name: null,
  category_id: null,
  category_source: null,
  label: null,
  label_source: null,
  note: null,
  balance_after: null,
  provisional: 0,
  payroll_batch: null,
  payroll_split_after: 0,
  installments: null,
  installment_amount: null,
  system_key: null,
  first_seen_day: date,
  first_seen_at: null,
  real_date: date,
  real_date_source: 'banco',
  ...extra,
});
const movements: Movement[] = [
  mv(1, '2026-11-13', 1000, 'A', 'Traspaso De: Cliente Uno', { category_id: 10, label: 'Pedido 7', label_source: 'manual' }),
  mv(2, '2026-11-14', 200, 'C', 'Pago: Proveedor Uno'),
];
const categories: Category[] = [
  { id: 10, name: 'Ventas e ingresos', color: '#16a34a', system_key: null, sort: 1 },
  { id: 11, name: 'Arriendo', color: '#9333ea', system_key: null, sort: 2 },
];
const accounts = [
  { id: 1, name: 'Cuenta Uno', kind: 'cuenta_corriente' },
  { id: 2, name: 'Cuenta Dos', kind: 'cuenta_corriente' },
];

const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const api = async (url: string, _init?: RequestInit) => {
  if (url.startsWith('/api/balances')) return reply(balances);
  if (url.startsWith('/api/movements')) return reply(movements);
  if (url === '/api/categories') return reply(categories);
  if (url === '/api/accounts') return reply(accounts);
  return reply([]);
};
const fetchMock = vi.fn(api);
const called = (prefix: string) => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith(prefix));
/** Lo que se mandó a guardar en ese movimiento. */
const patchedBody = (url: string) => {
  const call = fetchMock.mock.calls.find(([u, init]) => u === url && (init as RequestInit | undefined)?.method === 'PATCH');
  return call ? JSON.parse(String((call[1] as RequestInit).body)) : null;
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(api);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const show = (params: Record<string, string> = { from: '2026-11-13', to: '2026-11-14' }) =>
  render(
    <DataProvider>
      <DailyPage params={params} />
    </DataProvider>,
  );
// El comentario y la categoría son campos en pantalla: se lee lo que sale impreso.
const printed = (c: Element) => (c.querySelector('.print-only') ?? c).textContent;
const ledgerRows = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .map((row) => [...row.querySelectorAll('th, td')].map(printed));
/** Las categorías llegan de la API: hasta entonces todo dice "Sin categoría". */
const categoriesLoaded = () => waitFor(() => expect(screen.getAllByText('Ventas e ingresos').length).toBeGreaterThan(0));

describe('DailyPage (Diario)', () => {
  it('muestra el detalle día a día: cada movimiento con su saldo relativo, y el saldo final de cada cuenta', async () => {
    show();
    await categoriesLoaded();
    const rows = ledgerRows();
    expect(rows[0]).toEqual(['Cuenta', 'Detalle', 'Comentario', 'Categoría', 'Entró', 'Salió', 'Saldo relativo']);
    expect(rows.slice(1)).toEqual([
      ['Saldo inicial · al empezar el vie 13/11', '$1.400'],
      ['vie 13/11/2026', 'Copiar imagen'],
      ['Cuenta Uno', 'Traspaso De: Cliente Uno', 'Pedido 7', 'Ventas e ingresos', '$1.000', '', '$2.400'],
      ['Saldo al final del vie 13/11', '$1.000', '', '$2.400'],
      // La otra tarjeta del día, que se copia aparte: de qué cartola sale el saldo de cada cuenta.
      ['Saldo final por cuenta · vie 13/11', 'Copiar imagen'],
      ['Cuenta Uno · cartola del vie 13/11 22:00', '$1.000'],
      [`Cuenta Dos · sin cartola ese día · saldo ${clp(400)} + línea ${clp(1000)}`, '$1.400'],
      ['Total de las cuentas', '$2.400'],
      ['sáb 14/11/2026', 'Copiar imagen'],
      ['Cuenta Uno', 'Pago: Proveedor Uno', '', 'Sin categoría', '', '$200', '$2.200'],
      ['Saldo al final del sáb 14/11', '', '$200', '$2.200'],
      ['Saldo final por cuenta · sáb 14/11', 'Copiar imagen'],
      ['Cuenta Uno · cartola sin hora', '$800'],
      [`Cuenta Dos · cartola sin hora · saldo ${clp(400)} + línea ${clp(1000)}`, '$1.400'],
      ['Total de las cuentas', '$2.200'],
    ]);
  });

  it('pide el saldo y los movimientos del rango y de la cuenta elegida; ya no pide los cierres de cada día', async () => {
    show({ from: '2026-11-13', to: '2026-11-14', account: '2' });
    await waitFor(() => expect(called('/api/balances')).toHaveLength(1));
    expect(called('/api/balances')[0]).toContain('accounts=2');
    // Los movimientos van todos, también los traspasos internos: con ellos se arma el saldo del día.
    expect(called('/api/movements')[0]).toContain('accountId=2');
    expect(called('/api/movements')[0]).not.toContain('excludeInternal');
    expect(called('/api/daily')).toEqual([]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Diario Cuenta Dos');
  });

  it('el comentario y la categoría se editan desde el Diario', async () => {
    show();
    await categoriesLoaded();
    const row = (detail: string) => screen.getByText(detail).closest('tr')!;

    const comment = row('Traspaso De: Cliente Uno').querySelector('input')!;
    expect(comment).toHaveValue('Pedido 7');
    fireEvent.change(comment, { target: { value: 'Pedido 8' } });
    fireEvent.blur(comment);
    await waitFor(() => expect(patchedBody('/api/movements/1')).toEqual({ label: 'Pedido 8' }));

    // Guardar recarga los movimientos: se espera esa vuelta antes de tocar la otra fila, que se vuelve a dibujar.
    await waitFor(() => expect(called('/api/movements?').length).toBeGreaterThan(1));
    fireEvent.change(row('Pago: Proveedor Uno').querySelector('select')!, { target: { value: '11' } });
    await waitFor(() => expect(patchedBody('/api/movements/2')).toEqual({ categoryId: 11 }));
  });

  it('sin cuentas, invita a importar cartolas', async () => {
    fetchMock.mockImplementation(async (url: string, _init?: RequestInit) => (url === '/api/accounts' ? reply([]) : api(url)));
    show();
    expect(await screen.findByText('Importar cartolas')).toBeInTheDocument();
  });
});
