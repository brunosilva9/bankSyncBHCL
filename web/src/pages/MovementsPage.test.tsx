import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, Movement } from '../api';
import { DataProvider } from '../data';
import { MovementsPage } from './MovementsPage';

// Cuántas veces se dibuja el selector de categoría de las filas: uno por movimiento cada vez que se dibuja la tabla.
const renders = vi.hoisted(() => ({ category: 0 }));
vi.mock('../components/CategorySelect', async (load) => {
  const real = await load<typeof import('../components/CategorySelect')>();
  return {
    CategorySelect: (props: Parameters<typeof real.CategorySelect>[0]) => {
      renders.category++;
      return real.CategorySelect(props);
    },
  };
});

// Datos ficticios: bastantes movimientos (un mes real son cientos; en jsdom, 60 bastan para ver si se redibujan).
const mv = (id: number): Movement => ({
  id,
  account_id: 1,
  account_name: 'Cuenta Uno',
  date: '2026-11-16',
  seq: id,
  amount: 1000 + id,
  direction: id % 2 ? 'C' : 'A',
  description: `Traspaso A: Proveedor ${id}`,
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
  first_seen_day: '2026-11-16',
  first_seen_at: null,
  real_date: '2026-11-16',
  real_date_source: 'banco',
});
const movements = Array.from({ length: 60 }, (_, i) => mv(i + 1));
const categories: Category[] = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: `Categoría ${i + 1}`, color: '#2563eb', system_key: null, sort: i }));

describe('MovementsPage: la búsqueda', () => {
  const fetchMock = vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => (url.startsWith('/api/movements') ? movements : url === '/api/categories' ? categories : []),
  }));
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    history.replaceState(null, '', '#/movimientos');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockClear();
  });

  it('escribir no vuelve a dibujar la tabla (con un mes de movimientos se ponía lenta); con Enter, filtra', async () => {
    render(
      <DataProvider>
        <MovementsPage params={{}} />
      </DataProvider>,
    );
    await screen.findByText('Traspaso A: Proveedor 60');
    // Las categorías ya llegaron (por selector y no por rol: con tantas opciones, getAllByRole tarda segundos).
    await waitFor(() => expect(document.querySelectorAll('table.movements option[value="20"]')).toHaveLength(60));

    const search = screen.getByPlaceholderText('Buscar nombre, comentario…');
    renders.category = 0;
    for (const text of ['p', 'pr', 'pro', 'prov']) fireEvent.change(search, { target: { value: text } });
    expect(search).toHaveValue('prov');
    expect(renders.category).toBe(0);
    expect(location.hash).not.toContain('q=');

    fireEvent.submit(search.closest('form')!);
    expect(location.hash).toContain('q=prov');
  }, 20_000); // dibujar 60 filas en jsdom toma segundos

  it('la búsqueda de la dirección se ve en el campo', async () => {
    render(
      <DataProvider>
        <MovementsPage params={{ q: 'Proveedor 7' }} />
      </DataProvider>,
    );
    expect(screen.getByPlaceholderText('Buscar nombre, comentario…')).toHaveValue('Proveedor 7');
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.includes('q=Proveedor'))).toBe(true));
  });
});

describe('MovementsPage: en el teléfono', () => {
  const fetchMock = vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => (url.startsWith('/api/movements') ? [mv(1)] : url === '/api/categories' ? categories.slice(0, 2) : []),
  }));
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    history.replaceState(null, '', '#/movimientos');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockClear();
  });

  /**
   * En pantalla angosta cada fila se ve como una tarjeta y el nombre de cada dato sale de su data-label (ver
   * styles.css): sin él, la tarjeta mostraría los montos y la fecha sin decir qué son.
   */
  it('cada celda lleva el nombre de su dato y la descripción es el título de la tarjeta', async () => {
    render(
      <DataProvider>
        <MovementsPage params={{}} />
      </DataProvider>,
    );
    const detail = await screen.findByText('Traspaso A: Proveedor 1');
    const row = detail.closest('tr')!;
    expect(row.querySelector('td.detail-cell')).toBe(detail.closest('td'));
    expect([...row.querySelectorAll('td')].map((td) => td.getAttribute('data-label'))).toEqual([
      null, // la casilla de seleccionar, que en la tarjeta va sobre el detalle
      'Fecha',
      'Cuenta',
      null, // la descripción, que es el título
      'Cargo',
      'Abono',
      'Saldo',
      'Comentario',
      'Categoría',
    ]);
  });
});

describe('MovementsPage: el saldo y la foto', () => {
  const fetchMock = vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => (url.startsWith('/api/movements') ? [mv(1), mv(2)] : url === '/api/categories' ? categories.slice(0, 2) : []),
  }));
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    history.replaceState(null, '', '#/movimientos');
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockClear();
    localStorage.clear();
  });

  /**
   * El saldo que dejó cada movimiento no se explica con una lista filtrada (por ejemplo, todo lo de una persona):
   * entremedio hay movimientos que no están en la lista. Se puede esconder, y queda guardado en el navegador.
   */
  it('esconder el saldo saca la columna, y queda guardado', async () => {
    render(
      <DataProvider>
        <MovementsPage params={{ q: 'Proveedor' }} />
      </DataProvider>,
    );
    await screen.findByText('Traspaso A: Proveedor 1');
    expect(screen.getByRole('columnheader', { name: 'Saldo' })).toBeInTheDocument();
    expect(document.querySelectorAll('td[data-label="Saldo"]')).toHaveLength(2);

    fireEvent.click(screen.getByLabelText('Mostrar saldo'));
    expect(screen.queryByRole('columnheader', { name: 'Saldo' })).toBeNull();
    expect(document.querySelectorAll('td[data-label="Saldo"]')).toHaveLength(0);
    expect(localStorage.getItem('syncbanks.saldo')).toBe('0');
  });

  it('con movimientos a la vista se puede copiar la foto de la lista', async () => {
    render(
      <DataProvider>
        <MovementsPage params={{ q: 'Proveedor' }} />
      </DataProvider>,
    );
    await screen.findByText('Traspaso A: Proveedor 1');
    expect(screen.getByRole('button', { name: 'Copiar imagen' })).toBeInTheDocument();
  });
});
