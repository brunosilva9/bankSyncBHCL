import type { Category, DateMode, Movement } from './api';
import { photoText, type LedgerAccount, type LedgerDay, type LedgerRow } from './balances';
import {
  baseline,
  BOLD,
  card,
  categoryOf,
  fit,
  HEAD_TOP,
  INK,
  LABEL,
  measureText,
  movedNote,
  MUTED,
  NEG,
  PAD,
  POS,
  ROW,
  WARN,
  type Measure,
} from './cardImage';
import { clp, shortDate } from './format';
import { movementTitle } from './reportDetail';

// Las fotos de un día del detalle día a día (hoja Movimientos, vista Día a día), para pegarlas en un chat o un correo.
// Dos tarjetas, que se copian por separado: la del día, con el saldo con que empezó, cada movimiento con su comentario
// y su categoría, lo que entró o salió y el saldo relativo que deja, y el saldo con que terminó; y la de saldos, con
// el saldo final de cada cuenta y la cartola de la que sale. Las piezas de la tarjeta están en cardImage.ts. Lo que no
// cabe en su columna se corta con "…".

export interface DayCardOptions {
  /** De qué cuentas es: "Todas las cuentas" o el nombre de la cuenta. */
  scope: string;
  /** Con varias cuentas, cada movimiento dice de cuál es. */
  multi: boolean;
  categories: Category[];
  dates: DateMode;
}

/** Lo que dice una fila, como en la tabla. `neutral`: un traspaso con una cuenta propia, que no suma ni resta. */
interface CardLine {
  account: string;
  detail: string;
  /** Los comentarios distintos (los de una nómina, todos). */
  comment: string;
  category: { name: string; color: string } | null;
  amount: number;
  balance: number;
  neutral: boolean;
  gap: boolean;
}

export function cardLines(day: LedgerDay, o: DayCardOptions): CardLine[] {
  return day.rows.map((r: LedgerRow): CardLine => {
    const base = { account: '', comment: '', category: null, amount: r.amount, balance: r.balance, neutral: false, gap: false };
    if (r.type === 'gap') return { ...base, detail: 'No cuadra con el día anterior: falta o sobra algún movimiento', gap: true };
    if (r.type === 'internal') return { ...base, detail: 'Traspasos con cuentas propias que no se compensan en el día' };
    const items = r.type === 'movement' ? [r.m] : r.items;
    const title =
      r.type === 'movement'
        ? movementTitle(r.m)
        : `Nómina Pago Fácil · ${r.items.length} pagos${r.batchesInDay > 1 ? ` · nómina ${r.batch} de ${r.batchesInDay}` : ''}`;
    const moved = movedNote(items, o.dates);
    return {
      ...base,
      account: items[0].account_name,
      detail: [title, items.some((m) => m.provisional) ? 'provisorio' : null, moved].filter(Boolean).join(' · '),
      comment: [...new Set(items.map((m) => m.label).filter(Boolean))].join(' · '),
      category: categoryOf(items, o.categories),
      neutral: r.type === 'movement' && r.m.system_key === 'internal',
    };
  });
}

/** El SVG de la tarjeta del día: encabezado, una fila por movimiento y el saldo con que terminó. */
export function dayCardSvg(day: LedgerDay, o: DayCardOptions, measure: Measure = measureText): { svg: string; width: number; height: number } {
  const pad = PAD;
  const row = ROW;
  const lines = cardLines(day, o);
  // Una columna sin nada ese día no ocupa espacio: la cuenta, solo con varias cuentas; el comentario, si algún
  // movimiento lo tiene; Entró y Salió, si entró o salió algo (también un traspaso con una cuenta propia).
  const has = {
    comment: lines.some((l) => l.comment),
    income: day.income > 0 || lines.some((l) => l.amount > 0),
    expense: day.expenses > 0 || lines.some((l) => l.amount < 0),
  };
  const cols = {
    account: o.multi ? 150 : 0,
    detail: o.multi ? 250 : 300,
    comment: has.comment ? 170 : 0,
    category: 140,
    income: has.income ? 90 : 0,
    expense: has.expense ? 90 : 0,
    balance: 104,
  };
  // Las de texto se escriben desde su borde izquierdo; las de montos, hasta su borde derecho.
  const x = {
    account: pad,
    detail: pad + cols.account,
    comment: pad + cols.account + cols.detail,
    category: pad + cols.account + cols.detail + cols.comment,
    income: pad + cols.account + cols.detail + cols.comment + cols.category + cols.income,
    expense: pad + cols.account + cols.detail + cols.comment + cols.category + cols.income + cols.expense,
    balance: pad + cols.account + cols.detail + cols.comment + cols.category + cols.income + cols.expense + cols.balance,
  };
  const width = x.balance + pad;
  const headTop = HEAD_TOP;
  const bodyTop = headTop + row;
  const footTop = bodyTop + row * (lines.length + 1);
  const height = footTop + row + pad;

  const { el, add, text, right, rule, band, svg } = card(width, height, shortDate(day.day, true), o.multi ? `${o.scope} · saldo consolidado` : o.scope);
  band();
  const label = LABEL;
  const y0 = baseline(headTop);
  if (o.multi) add(text('CUENTA', x.account + 6, y0, label));
  add(text('DETALLE', x.detail + 6, y0, label));
  if (has.comment) add(text('COMENTARIO', x.comment + 6, y0, label));
  add(text('CATEGORÍA', x.category + 6, y0, label));
  if (has.income) add(right('ENTRÓ', x.income, y0, label));
  if (has.expense) add(right('SALIÓ', x.expense, y0, label));
  add(right('SALDO RELATIVO', x.balance, y0, label));

  // Primera fila: el saldo inicial; después, cada movimiento con el saldo que deja.
  const rows: Array<CardLine | null> = [null, ...lines];
  rows.forEach((l, i) => {
    const top = bodyTop + row * i;
    const y = baseline(top);
    if (l?.gap) add(el('rect', { x: pad, y: top, width: width - pad * 2, height: row, fill: WARN }));
    if (!l) {
      add(text('Saldo inicial', x.detail + 6, y, { fill: MUTED }), right(clp(day.opening), x.balance, y, { fill: MUTED }));
    } else {
      const ink = l.neutral ? MUTED : INK;
      if (o.multi) add(text(fit(l.account, cols.account - 12, 12, measure), x.account + 6, y, { 'font-size': 12, fill: MUTED }));
      add(text(fit(l.detail, cols.detail - 12, 13, measure), x.detail + 6, y, { fill: ink }));
      if (l.comment) add(text(fit(l.comment, cols.comment - 12, 12, measure), x.comment + 6, y, { 'font-size': 12, fill: ink }));
      if (l.category) {
        add(el('circle', { cx: x.category + 10, cy: top + row / 2, r: 4, fill: l.category.color }));
        add(text(fit(l.category.name, cols.category - 26, 12, measure), x.category + 20, y, { 'font-size': 12, fill: ink }));
      }
      if (l.amount > 0) add(right(clp(l.amount), x.income, y, { fill: l.neutral ? MUTED : POS }));
      if (l.amount < 0) add(right(clp(-l.amount), x.expense, y, { fill: l.neutral ? MUTED : NEG }));
      add(right(clp(l.balance), x.balance, y, { fill: ink }));
    }
    add(rule(top + row));
  });

  // El saldo con que terminó el día: el real.
  const y = baseline(footTop);
  add(rule(footTop, INK));
  add(text(`Saldo al final del día`, x.detail + 6, y, BOLD));
  if (day.income) add(right(clp(day.income), x.income, y, { ...BOLD, fill: POS }));
  if (day.expenses) add(right(clp(day.expenses), x.expense, y, { ...BOLD, fill: NEG }));
  add(right(clp(day.closing), x.balance, y, BOLD));

  return { svg: svg(), width, height };
}

/** Lo que dice de dónde sale el saldo de una cuenta: su cartola del día y, con línea de crédito, cómo se compone. */
export const accountNote = (a: LedgerAccount) => photoText(a) + (a.hasCredit ? ` · saldo ${clp(a.closing)} + línea ${clp(a.available - a.closing)}` : '');

/**
 * El SVG de la tarjeta de saldos del día: el saldo final de cada cuenta con la "foto" de la que sale (su última cartola
 * de ese día) y el total, que es el consolidado con que terminó el día.
 */
export function balancesCardSvg(day: LedgerDay, o: DayCardOptions, measure: Measure = measureText): { svg: string; width: number; height: number } {
  const cols = { account: 190, note: 330, balance: 120 };
  const x = { account: PAD, note: PAD + cols.account, balance: PAD + cols.account + cols.note + cols.balance };
  const width = x.balance + PAD;
  const bodyTop = HEAD_TOP + ROW;
  const footTop = bodyTop + ROW * day.accounts.length;
  const height = footTop + ROW + PAD;

  const { add, text, right, rule, band, svg } = card(width, height, shortDate(day.day, true), `Saldo final por cuenta · ${o.scope}`);
  band();
  const y0 = baseline(HEAD_TOP);
  add(text('CUENTA', x.account + 6, y0, LABEL), text('DE DÓNDE SALE', x.note + 6, y0, LABEL), right('SALDO FINAL', x.balance, y0, LABEL));
  day.accounts.forEach((a, i) => {
    const top = bodyTop + ROW * i;
    const y = baseline(top);
    add(text(fit(a.name, cols.account - 12, 13, measure), x.account + 6, y));
    add(text(fit(accountNote(a), cols.note - 12, 12, measure), x.note + 6, y, { 'font-size': 12, fill: MUTED }));
    add(right(clp(a.available), x.balance, y));
    add(rule(top + ROW));
  });
  const y = baseline(footTop);
  add(rule(footTop, INK));
  add(text(o.multi ? 'Total de las cuentas' : 'Saldo final', x.account + 6, y, BOLD));
  add(right(clp(day.closing), x.balance, y, BOLD));
  return { svg: svg(), width, height };
}
