import type { Account, Category, DateMode } from './api';
import { baseline, BOLD, card, categoryOf, fit, HEAD_TOP, INK, LABEL, measureText, movedNote, MUTED, NEG, PAD, POS, ROW, type Measure } from './cardImage';
import { clp, shortDate, type DateRange } from './format';
import type { DisplayRow } from './payroll';
import { movementTitle } from './reportDetail';
import { dayOf } from './seen';

// La foto de la lista de Movimientos tal como quedó filtrada (por ejemplo, todo lo de una persona), para pegarla en un
// chat o un correo: una fila por movimiento, con la nómina en una sola línea, como en la pantalla. El saldo va solo si
// la lista lo muestra: en una lista filtrada, el saldo que deja cada movimiento no se explica con lo que se ve. Las
// piezas de la tarjeta están en cardImage.ts.

export interface MovementsCardOptions {
  /** Qué lista es: "Movimientos" y, si se buscó algo, lo que se buscó. */
  title: string;
  /** El período y los filtros. */
  subtitle: string;
  /** Con varias cuentas a la vista, cada movimiento dice de cuál es. */
  multi: boolean;
  categories: Category[];
  dates: DateMode;
  /** El saldo que deja cada movimiento, como en la pantalla. */
  showBalance: boolean;
}

/**
 * Hasta cuántas filas salen en la foto: una imagen más alta no la dibuja el navegador (el lienzo tiene un máximo), y
 * tampoco se alcanza a leer. Si la lista trae más, salen las más recientes y el pie dice cuántas son en total.
 */
export const MAX_ROWS = 150;

/** Lo que dice una fila, como en la tabla. `neutral`: un traspaso con una cuenta propia, atenuado. */
interface CardLine {
  day: string;
  account: string;
  detail: string;
  /** Los comentarios distintos (los de una nómina, todos). */
  comment: string;
  category: { name: string; color: string } | null;
  /** Con signo: negativo lo que salió. */
  amount: number;
  /** El saldo que dejó; null si no se sabe (una tarjeta no tiene saldo). */
  balance: number | null;
  neutral: boolean;
}

/** Una fila por movimiento, con cada nómina en una sola línea (lo mismo que muestra la tabla). */
export function movementLines(rows: DisplayRow[], o: MovementsCardOptions): CardLine[] {
  return rows.map((r): CardLine => {
    const items = r.type === 'single' ? [r.m] : r.items;
    const first = items[0];
    const title =
      r.type === 'single' ? movementTitle(r.m) : `Nómina Pago Fácil · ${r.items.length} pagos${r.batchesInDay > 1 ? ` · nómina ${r.batch} de ${r.batchesInDay}` : ''}`;
    const moved = movedNote(items, o.dates);
    return {
      day: shortDate(dayOf(first, o.dates)),
      account: first.account_name,
      detail: [title, items.some((m) => m.provisional) ? 'provisorio' : null, moved].filter(Boolean).join(' · '),
      comment: [...new Set(items.map((m) => m.label).filter(Boolean))].join(' · '),
      category: categoryOf(items, o.categories),
      // La nómina mueve lo que suman sus pagos; el saldo es el que dejó el último (el primero de la lista, que va de
      // lo más reciente a lo más antiguo).
      amount: items.reduce((s, m) => s + (m.direction === 'A' ? m.amount : -m.amount), 0),
      balance: first.balance_after,
      neutral: r.type === 'single' && r.m.system_key === 'internal',
    };
  });
}

/** El SVG de la foto: encabezado con los filtros, una fila por movimiento y el total de lo que entró y salió. */
export function movementsCardSvg(rows: DisplayRow[], o: MovementsCardOptions, measure: Measure = measureText): { svg: string; width: number; height: number } {
  // Los pagos de una nómina se cuentan uno a uno, aunque vayan en una sola fila.
  const countOf = (list: DisplayRow[]) => list.reduce((s, r) => s + (r.type === 'single' ? 1 : r.items.length), 0);
  const shown = rows.slice(0, MAX_ROWS);
  const lines = movementLines(shown, o);
  const totals = {
    income: rows.reduce((s, r) => s + (r.type === 'single' ? (r.m.direction === 'A' ? r.m.amount : 0) : r.items.reduce((t, m) => t + (m.direction === 'A' ? m.amount : 0), 0)), 0),
    expense: rows.reduce((s, r) => s + (r.type === 'single' ? (r.m.direction === 'C' ? r.m.amount : 0) : r.items.reduce((t, m) => t + (m.direction === 'C' ? m.amount : 0), 0)), 0),
  };
  // Una columna sin nada no ocupa espacio: la cuenta, solo con varias cuentas a la vista; el comentario, si alguno lo
  // tiene; Cargo y Abono, si salió o entró algo; el saldo, solo si la lista lo muestra.
  const has = { comment: lines.some((l) => l.comment), expense: totals.expense > 0, income: totals.income > 0 };
  const cols = {
    day: 96,
    account: o.multi ? 140 : 0,
    detail: o.multi ? 260 : 320,
    comment: has.comment ? 170 : 0,
    category: 140,
    expense: has.expense ? 96 : 0,
    income: has.income ? 96 : 0,
    balance: o.showBalance ? 104 : 0,
  };
  // Las de texto se escriben desde su borde izquierdo; las de montos, hasta su borde derecho.
  const textWidth = cols.day + cols.account + cols.detail + cols.comment;
  const x = {
    day: PAD,
    account: PAD + cols.day,
    detail: PAD + cols.day + cols.account,
    comment: PAD + cols.day + cols.account + cols.detail,
    category: PAD + textWidth,
    expense: PAD + textWidth + cols.category + cols.expense,
    income: PAD + textWidth + cols.category + cols.expense + cols.income,
    balance: PAD + textWidth + cols.category + cols.expense + cols.income + cols.balance,
  };
  const width = x.balance + PAD;
  const bodyTop = HEAD_TOP + ROW;
  const footTop = bodyTop + ROW * Math.max(lines.length, 1);
  const height = footTop + ROW + PAD;

  const { el, add, text, right, rule, band, svg } = card(width, height, o.title, fit(o.subtitle, width - PAD * 2, 12, measure));
  band();
  const y0 = baseline(HEAD_TOP);
  add(text('FECHA', x.day + 6, y0, LABEL));
  if (o.multi) add(text('CUENTA', x.account + 6, y0, LABEL));
  add(text('DETALLE', x.detail + 6, y0, LABEL));
  if (has.comment) add(text('COMENTARIO', x.comment + 6, y0, LABEL));
  add(text('CATEGORÍA', x.category + 6, y0, LABEL));
  if (has.expense) add(right('CARGO', x.expense, y0, LABEL));
  if (has.income) add(right('ABONO', x.income, y0, LABEL));
  if (o.showBalance) add(right('SALDO', x.balance, y0, LABEL));

  if (lines.length === 0) add(text('Sin movimientos con estos filtros', x.day + 6, baseline(bodyTop), { fill: MUTED }));
  lines.forEach((l, i) => {
    const top = bodyTop + ROW * i;
    const y = baseline(top);
    const ink = l.neutral ? MUTED : INK;
    add(text(l.day, x.day + 6, y, { 'font-size': 12, fill: MUTED }));
    if (o.multi) add(text(fit(l.account, cols.account - 12, 12, measure), x.account + 6, y, { 'font-size': 12, fill: MUTED }));
    add(text(fit(l.detail, cols.detail - 12, 13, measure), x.detail + 6, y, { fill: ink }));
    if (l.comment) add(text(fit(l.comment, cols.comment - 12, 12, measure), x.comment + 6, y, { 'font-size': 12, fill: ink }));
    if (l.category) {
      add(el('circle', { cx: x.category + 10, cy: top + ROW / 2, r: 4, fill: l.category.color }));
      add(text(fit(l.category.name, cols.category - 26, 12, measure), x.category + 20, y, { 'font-size': 12, fill: ink }));
    }
    if (l.amount < 0 && has.expense) add(right(clp(-l.amount), x.expense, y, { fill: l.neutral ? MUTED : NEG }));
    if (l.amount > 0 && has.income) add(right(clp(l.amount), x.income, y, { fill: l.neutral ? MUTED : POS }));
    if (o.showBalance) add(right(clp(l.balance), x.balance, y, { 'font-size': 12, fill: MUTED }));
    add(rule(top + ROW));
  });

  // El pie: cuántos movimientos son y cuánto suman. Los totales son de toda la lista, aunque la foto muestre menos.
  const y = baseline(footTop);
  const count = countOf(rows);
  const more = rows.length > shown.length ? ` · la foto muestra los ${countOf(shown)} más recientes` : '';
  const total = `${count} ${count === 1 ? 'movimiento' : 'movimientos'}${more}`;
  add(rule(footTop, INK));
  add(text(fit(total, textWidth + cols.category - 12, 13, measure, 700), x.day + 6, y, BOLD));
  if (has.expense) add(right(clp(totals.expense), x.expense, y, { ...BOLD, fill: NEG }));
  if (has.income) add(right(clp(totals.income), x.income, y, { ...BOLD, fill: POS }));

  return { svg: svg(), width, height };
}

/** Lo que se está mirando, para el encabezado de la foto y el nombre del archivo. */
export interface FilterText {
  params: Record<string, string>;
  range: DateRange;
  accounts: Account[];
  categories: Category[];
  dates: DateMode;
}

/** El título y el subtítulo de la foto: lo que se buscó, el período y los filtros puestos. */
export function movementsCardText({ params, range, accounts, categories, dates }: FilterText): { title: string; subtitle: string } {
  const account = params.accountId ? accounts.find((a) => a.id === Number(params.accountId))?.name : null;
  const category =
    params.categoryId === 'none' ? 'Sin categoría' : params.categoryId ? (categories.find((c) => c.id === Number(params.categoryId))?.name ?? null) : null;
  const subtitle = [
    `${shortDate(range.from)} a ${shortDate(range.to)}`,
    account ?? 'Todas las cuentas',
    category,
    params.direction === 'C' ? 'Solo cargos' : params.direction === 'A' ? 'Solo abonos' : null,
    params.label ? `Comentario: ${params.label}` : null,
    params.kind === 'payroll' ? 'Solo nómina' : params.kind === 'credit_line' ? 'Solo línea de crédito' : params.categoryKey ? 'Solo traspasos internos' : null,
    params.excludeInternal === '1' ? 'Sin traspasos internos y de línea' : null,
    params.postdated === '1' ? 'Solo los que el banco fechó después' : null,
    dates === 'real' ? 'Fechas reales' : 'Fechas del banco',
  ]
    .filter(Boolean)
    .join(' · ');
  return { title: params.q ? `Movimientos · «${params.q}»` : 'Movimientos', subtitle };
}
