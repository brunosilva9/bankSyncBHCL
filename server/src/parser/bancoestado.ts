// Cartolas Excel de BancoEstado (cuenta corriente empresa). Hay dos formatos:
//
//  - "Cartola Histórica" (consolidada, numerada): hojas "Resumen" y "Movimientos".
//  - "Cartola en Línea" (provisoria): hojas "Resumen" y "Registros". Trae lo ocurrido desde la
//    última cartola consolidada y se reemplaza cuando sale la siguiente.
//
// En ambas, cada fila trae el saldo después del movimiento y vienen del más reciente al más antiguo.

import * as XLSX from 'xlsx';
import { formatRut } from '../domain/classify.js';
import { chileDay } from '../time.js';
import { CartolaParseError, type ParsedCartola, type ParsedMovement } from './cartola.js';

/** Una celda tal como viene de la planilla: número, texto o fecha. */
type Cell = unknown;

function cellText(v: Cell): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

/** Valores no vacíos de una fila, sin las repeticiones que generan las celdas combinadas. */
function rowTexts(row: Cell[]): string[] {
  const out: string[] = [];
  for (const cell of row) {
    const t = cellText(cell);
    if (t && out[out.length - 1] !== t) out.push(t);
  }
  return out;
}

/**
 * Las filas de una hoja, cada celda con su valor (no el texto con que se muestra: un cargo negativo escrito
 * "(1.000)" tiene que seguir siendo -1000). Se conservan las filas vacías para que la primera siga siendo la
 * primera: el encabezado de los movimientos se ubica por posición.
 */
const sheetRows = (sheet: XLSX.WorkSheet): Cell[][] =>
  XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true }) as Cell[][];

/** "$3.127.291" / 3127291 / "-1.000" -> número entero de pesos. */
function pesos(v: Cell): number {
  if (typeof v === 'number') return Math.round(v);
  const t = cellText(v).replace(/[^\d-]/g, '');
  return t === '' || t === '-' ? 0 : Number(t);
}

/** "11/10/2026" (o "11/10/2026-14:59") -> "2026-10-11". */
function isoDate(text: string): string | null {
  const m = text.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** "11/10/2026-14:59" -> "2026-10-11 14:59" (hora de Chile). */
function isoDateTime(text: string): string | null {
  const m = text.match(/(\d{2})\/(\d{2})\/(\d{4})\s*-?\s*(\d{1,2}):(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4].padStart(2, '0')}:${m[5]}` : null;
}

const normalizeLabel = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

export function isXlsx(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK": un .xlsx es un zip
}

export async function parseBancoEstadoXlsx(bytes: Uint8Array): Promise<ParsedCartola> {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(bytes, { type: 'buffer', cellDates: false });
  } catch {
    throw new CartolaParseError('No se pudo leer el archivo Excel');
  }

  const summarySheet = wb.Sheets['Resumen'];
  const provisional = wb.Sheets['Movimientos'] === undefined;
  const movementsSheet = wb.Sheets['Movimientos'] ?? wb.Sheets['Registros'];
  if (!summarySheet || !movementsSheet) throw new CartolaParseError('No parece una cartola de BancoEstado (faltan las hojas Resumen y Movimientos/Registros)');

  // Resumen: pares "etiqueta, valor" (y una línea suelta "Fecha - Hora dd/mm/aaaa-hh:mm").
  const fields = new Map<string, string>();
  const download: { day: string | null; at: string | null } = { day: null, at: null };
  let isBancoEstado = false;
  for (const row of sheetRows(summarySheet)) {
    const texts = rowTexts(row ?? []);
    if (texts.some((t) => /bancoestado/i.test(t))) isBancoEstado = true;
    if (texts.length === 1 && /fecha\s*-\s*hora/i.test(texts[0])) {
      download.day = isoDate(texts[0]);
      download.at = isoDateTime(texts[0]);
    }
    for (let i = 0; i + 1 < texts.length; i += 2) fields.set(normalizeLabel(texts[i]), texts[i + 1]);
  }
  if (!isBancoEstado) throw new CartolaParseError('El Excel no es una cartola de BancoEstado');

  const field = (...labels: string[]) => labels.map((l) => fields.get(normalizeLabel(l))).find((v) => v !== undefined) ?? null;

  const accountNumber = (field('N° Cuenta Corriente', 'Cuenta Corriente') ?? '').match(/\d{6,}/)?.[0];
  if (!accountNumber) throw new CartolaParseError('No se encontró el número de cuenta en la hoja Resumen');

  // Movimientos: las columnas se ubican por el encabezado (la primera fila).
  const rows = sheetRows(movementsSheet);
  const col = new Map<string, number>();
  (rows[0] ?? []).forEach((cell, i) => col.set(normalizeLabel(cellText(cell)), i));
  const colOf = (...names: string[]) => names.map((n) => col.get(normalizeLabel(n))).find((n) => n !== undefined);
  const cDate = colOf('Fecha');
  const cDesc = colOf('Descripción');
  const cOp = colOf('N° Operación');
  const cOut = colOf('Cheques / Cargos', 'Cargo', 'Cargos');
  const cIn = colOf('Depósitos / Abonos', 'Abono', 'Abonos');
  const cBal = colOf('Saldo');
  if (cDate === undefined || cDesc === undefined || cOut === undefined || cIn === undefined || cBal === undefined) {
    throw new CartolaParseError('Faltan columnas en la hoja de movimientos');
  }

  const movements: ParsedMovement[] = [];
  for (const row of rows.slice(1)) {
    const cells = row ?? [];
    const date = isoDate(cellText(cells[cDate]));
    if (!date) continue;
    const out = pesos(cells[cOut]);
    const inn = pesos(cells[cIn]);
    if (out === 0 && inn === 0) continue;
    const op = cOp !== undefined ? cellText(cells[cOp]).replace(/^0+/, '') : '';
    movements.push({
      date,
      amount: out > 0 ? out : inn,
      direction: out > 0 ? 'C' : 'A',
      description: cellText(cells[cDesc]).replace(/\s+/g, ' '),
      docNumber: op || null,
      position: movements.length,
      balance: pesos(cells[cBal]),
    });
  }

  // Se espera del más reciente al más antiguo; si viniera al revés, se invierte.
  if (movements.length > 1 && movements[0].date < movements[movements.length - 1].date) {
    movements.reverse();
    movements.forEach((m, i) => (m.position = i));
  }

  const finalBalance = field('Saldo Final', 'Saldo Contable');
  const balance = finalBalance !== null ? pesos(finalBalance) : (movements[0]?.balance ?? null);
  if (balance === null) throw new CartolaParseError('No se encontró el saldo final');

  const dates = movements.map((m) => m.date).sort();
  const companyRut = field('Rut Empresa');
  return {
    bank: 'BancoEstado',
    accountNumber,
    balance,
    balanceDate: download.day ?? dates[dates.length - 1] ?? chileDay(),
    ...(download.at ? { downloadedAt: download.at } : {}),
    movements,
    fromDate: dates[0] ?? null,
    toDate: dates[dates.length - 1] ?? null,
    statement: {
      kind: provisional ? 'provisional' : 'consolidated',
      number: provisional ? null : (field('N° Cartola') ?? null),
      fromDate: isoDate(field('Fecha Inicio') ?? ''),
      toDate: isoDate(field('Fecha Final') ?? ''),
    },
    company: { name: field('Nombre Empresa'), rut: companyRut ? formatRut(companyRut) : null },
  };
}
