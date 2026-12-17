import { describe, expect, it } from 'vitest';
import type { Account, Category, Movement } from './api';
import type { Measure } from './cardImage';
import { movementsCardSvg, movementsCardText, MAX_ROWS, type MovementsCardOptions } from './movementsImage';
import { groupPayroll } from './payroll';

// Datos ficticios: noviembre de 2026, con dos cuentas y una nómina de dos pagos.
const mv = (id: number, account: 1 | 2, amount: number, direction: 'A' | 'C', description: string, extra: Partial<Movement> = {}): Movement => ({
  id,
  account_id: account,
  account_name: account === 1 ? 'Cuenta Uno' : 'Cuenta Dos',
  date: '2026-11-16',
  seq: id,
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
  balance_after: 1000 - id,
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
  ...extra,
});
const categories: Category[] = [
  { id: 11, name: 'Sueldos', color: '#2563eb', system_key: 'payroll', sort: 1 },
  { id: 12, name: 'Proveedores', color: '#b45309', system_key: null, sort: 2 },
];
const payroll = { kind: 'payroll', payroll_batch: 1, category_id: 11, label: 'Sueldos noviembre' } as const;
const movements = [
  mv(1, 1, 100_000, 'C', 'Pago: Proveedor', { counterparty: 'Juan Pérez Proveedor de Materiales y Servicios Generales de la Región Metropolitana', category_id: 12 }),
  mv(2, 2, 50_000, 'A', 'Traspaso De: Juan Pérez', { counterparty: 'Juan Pérez' }),
  mv(3, 2, 30_000, 'C', 'Pago Fácil Bch: 01', payroll),
  mv(4, 2, 20_000, 'C', 'Pago Fácil Bch: 02', payroll),
];
const options: MovementsCardOptions = {
  title: 'Movimientos · «Juan Pérez»',
  subtitle: '01/11/2026 a 30/11/2026 · Todas las cuentas · Fechas reales',
  multi: true,
  categories,
  dates: 'real',
  showBalance: true,
};
// Sin canvas en los tests: cada letra mide 4 px.
const measure: Measure = (text) => text.length * 4;
const textsOf = (svg: string) => {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  return [...doc.querySelectorAll('text')].map((t) => t.textContent);
};

describe('la foto de la lista de Movimientos', () => {
  it('encabezado con los filtros, una fila por movimiento (la nómina en una) y el total de lo que entró y salió', () => {
    const rows = groupPayroll(movements, 'real');
    const { svg, width, height } = movementsCardSvg(rows, options, measure);
    // Encabezado, títulos, 3 filas (la nómina es una) y el pie.
    expect([width, height]).toEqual([20 + 96 + 140 + 260 + 170 + 140 + 96 + 96 + 104 + 20, 74 + 26 + 26 * 3 + 26 + 20]);
    const content = textsOf(svg);
    expect(content.slice(0, 2)).toEqual(['Movimientos · «Juan Pérez»', '01/11/2026 a 30/11/2026 · Todas las cuentas · Fechas reales']);
    expect(content).toEqual(
      expect.arrayContaining([
        'FECHA',
        'CUENTA',
        'CARGO',
        'ABONO',
        'SALDO',
        '16/11/2026',
        'Cuenta Dos',
        // El detalle es con quién fue el movimiento, como en la tabla.
        'Juan Pérez',
        'Proveedores',
        // La nómina en una sola línea, con su comentario y lo que suman sus pagos.
        'Nómina Pago Fácil · 2 pagos',
        'Sueldos noviembre',
        '$50.000',
        // El pie: cuántos movimientos son (los pagos de la nómina cuentan uno a uno) y cuánto suman.
        '4 movimientos',
        '$150.000',
      ]),
    );
    // Lo que no cabe en su columna se corta.
    expect(content.find((t) => t!.startsWith('Juan Pérez Proveedor'))).toMatch(/…$/);
  });

  it('sin el saldo, esa columna no ocupa espacio', () => {
    const rows = groupPayroll(movements, 'real');
    const { svg, width } = movementsCardSvg(rows, { ...options, showBalance: false }, measure);
    expect(width).toBe(20 + 96 + 140 + 260 + 170 + 140 + 96 + 96 + 20);
    const content = textsOf(svg);
    expect(content).not.toContain('SALDO');
    expect(content).not.toContain('$999');
  });

  it('con una sola cuenta y sin comentarios ni abonos, esas columnas tampoco', () => {
    const rows = groupPayroll([mv(1, 1, 100_000, 'C', 'Pago: Proveedor Uno')], 'real');
    const { svg, width } = movementsCardSvg(rows, { ...options, multi: false }, measure);
    expect(width).toBe(20 + 96 + 320 + 140 + 96 + 104 + 20);
    const content = textsOf(svg);
    expect(content).not.toContain('CUENTA');
    expect(content).not.toContain('COMENTARIO');
    expect(content).not.toContain('ABONO');
    expect(content).toEqual(expect.arrayContaining(['1 movimiento', '$100.000']));
  });

  it('una lista larga sale cortada, pero el pie cuenta y suma todo', () => {
    const many = Array.from({ length: MAX_ROWS + 20 }, (_, i) => mv(i + 1, 1, 1000, 'C', `Pago: Proveedor ${i + 1}`));
    const { svg, height } = movementsCardSvg(groupPayroll(many, 'real'), options, measure);
    expect(height).toBe(74 + 26 + 26 * MAX_ROWS + 26 + 20);
    const content = textsOf(svg);
    expect(content).toContain(`${MAX_ROWS + 20} movimientos · la foto muestra los ${MAX_ROWS} más recientes`);
    expect(content).toContain('$170.000');
    expect(content).toContain('Pago: Proveedor 150');
    expect(content).not.toContain('Pago: Proveedor 151');
  });

  it('sin movimientos, lo dice', () => {
    expect(textsOf(movementsCardSvg([], options, measure).svg)).toContain('Sin movimientos con estos filtros');
  });
});

describe('el encabezado de la foto', () => {
  const accounts = [{ id: 7, name: 'Cuenta Uno' } as Account];
  const range = { from: '2026-11-01', to: '2026-11-30' };

  it('dice lo que se buscó, el período y los filtros puestos', () => {
    const text = movementsCardText({
      params: { q: 'Juan Pérez', accountId: '7', categoryId: '12', direction: 'C', excludeInternal: '1' },
      range,
      accounts,
      categories,
      dates: 'real',
    });
    expect(text.title).toBe('Movimientos · «Juan Pérez»');
    expect(text.subtitle).toBe('01/11/2026 a 30/11/2026 · Cuenta Uno · Proveedores · Solo cargos · Sin traspasos internos y de línea · Fechas reales');
  });

  it('sin filtros, el período y todas las cuentas', () => {
    const text = movementsCardText({ params: {}, range, accounts, categories, dates: 'banco' });
    expect(text.title).toBe('Movimientos');
    expect(text.subtitle).toBe('01/11/2026 a 30/11/2026 · Todas las cuentas · Fechas del banco');
  });

  it('sin categoría y con comentario', () => {
    const { subtitle } = movementsCardText({ params: { categoryId: 'none', label: 'Gastos Pedro', postdated: '1' }, range, accounts, categories, dates: 'real' });
    expect(subtitle).toBe('01/11/2026 a 30/11/2026 · Todas las cuentas · Sin categoría · Comentario: Gastos Pedro · Solo los que el banco fechó después · Fechas reales');
  });
});
