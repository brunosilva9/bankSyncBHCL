import type { DB } from '../db.js';
import { displayAccountNumber, type ParsedCartola, type ParsedMovement } from '../parser/cartola.js';
import { dayDiff } from '../parser/creditCard.js';
import { classifyDescription, titleCase } from './classify.js';
import { recategorize } from './categorize.js';
import { recomputeCreditLine } from './creditLine.js';
import { appearedAfterDownload, observedOf, realDateOf, seenStatements } from './seen.js';

/** Para saber la hora de la descarga cuando el archivo no la trae (ver observedOf en seen.ts). */
export interface SeenOptions {
  /** Última modificación del archivo (ms): en uno recién bajado, la hora de la descarga. */
  fileModified?: number | null;
  /** Ahora (ms); se puede fijar en los tests. */
  now?: number;
}

export interface ImportResult {
  type: 'account';
  importId: number;
  accountId: number;
  accountNumber: string;
  accountName: string;
  fromDate: string | null;
  toDate: string | null;
  movementsInFile: number;
  inserted: number;
  alreadyLoaded: number;
  balance: number;
  bank: string;
  statement: { kind: 'consolidated' | 'provisional'; number: string | null } | null;
  /** Movimientos provisorios (de una cartola en línea) que esta carga reemplazó. */
  replacedProvisional: number;
  warnings: string[];
}

interface StoredMovement {
  id: number;
  seq: number;
  amount: number;
  direction: 'C' | 'A';
  description: string;
  doc_number: string | null;
  kind: string;
  counterparty: string | null;
  counterparty_rut: string | null;
}

// Redacciones distintas que el banco usa para el mismo movimiento. Banco de Chile informa los traspasos
// automáticos con la línea, la primera vez, como "Trasp.fondos A Ctacte-l.cred-c.vista" y, en las cartolas
// siguientes, el mismo traspaso (misma fecha y monto) con su nombre final: el giro (abono) como "Transferencia
// Desde Linea De Credito" y la amortización (cargo) como "Amortizacion A Linea De Credito". Si no se tratan como
// uno solo, el traspaso se carga dos veces: descuadra el saldo y el uso de la línea. Primero se toleró solo el
// renombre del giro y la amortización renombrada se duplicó (ver mergeRenamedLineMoves); por eso no va una lista de
// nombres: todo lo que el clasificador reconoce como traspaso con la línea se compara por fecha, sentido y monto,
// sin importar la redacción. La llave lleva el sentido, así que un giro no se confunde con una amortización.
const LINE_MOVE = /^(trasp\.fondos a ctacte-l\.cred|transferencia desde linea de credito|amortizacion a linea de credito)/i;
const matchingDescription = (d: string) => (classifyDescription(d).kind === 'credit_line' ? 'traspaso con la línea de crédito' : d);

type Keyed = { amount: number; direction: string; description: string; doc_number?: string | null; docNumber?: string | null };
const looseKeyOf = (m: Keyed) => `${m.direction}|${m.amount}|${matchingDescription(m.description)}`;
const keyOf = (m: Keyed) => `${looseKeyOf(m)}|${m.doc_number ?? m.docNumber ?? ''}`;

function groupByDate(movements: ParsedMovement[]): Map<string, ParsedMovement[]> {
  const days = new Map<string, ParsedMovement[]>();
  for (const m of movements) {
    if (!days.has(m.date)) days.set(m.date, []);
    days.get(m.date)!.push(m);
  }
  return days;
}

/**
 * Carga una cartola. Las cartolas se traslapan (cada descarga trae los últimos ~45 días) y el
 * archivo no trae un ID por movimiento; además hay movimientos idénticos legítimos (dos pagos del
 * mismo monto el mismo día). Por eso se compara día por día como multiconjunto: en cada día se
 * agregan solo los movimientos que exceden lo que ya estaba cargado.
 */
export function importCartola(db: DB, parsed: ParsedCartola, filename: string, userId: number | null, seen: SeenOptions = {}): ImportResult {
  const observed = observedOf(parsed.balanceDate, parsed.downloadedAt ?? null, seen.fileModified ?? null, seen.now ?? Date.now());
  return db.transaction(() => {
    let account = db.prepare('SELECT id, name FROM accounts WHERE number = ?').get(parsed.accountNumber) as { id: number; name: string } | undefined;
    if (!account) {
      const company = parsed.company?.name ? titleCase(parsed.company.name) : null;
      const name = company ? `${company} (${parsed.bank})` : `Cuenta ${displayAccountNumber(parsed.bank, parsed.accountNumber)}`;
      const id = Number(
        db
          .prepare('INSERT INTO accounts (number, bank, name, rut) VALUES (?, ?, ?, ?)')
          .run(parsed.accountNumber, parsed.bank, name, parsed.company?.rut ?? null).lastInsertRowid,
      );
      account = { id, name };
    }

    // BancoEstado: la cartola en línea es provisoria. Una nueva cartola en línea reemplaza a la anterior
    // completa, y una consolidada reemplaza lo provisorio de su período.
    // TODO: verificar con la cartola 41 real cómo cambian los movimientos al consolidarse (descripción,
    // N° de operación, fecha). Por ahora se reemplazan por período, y cuándo se vio cada uno y sus ediciones
    // manuales pasan al movimiento que lo reemplaza (ver carryOver).
    const stash = parsed.statement
      ? removeProvisional(
          db,
          account.id,
          parsed.statement.kind === 'consolidated'
            ? { from: parsed.statement.fromDate ?? parsed.fromDate, to: parsed.statement.toDate ?? parsed.toDate }
            : null,
        )
      : [];
    const provisional = parsed.statement?.kind === 'provisional' ? 1 : 0;

    const importId = Number(
      db
        .prepare(
          `INSERT INTO imports (account_id, filename, balance_date, balance, from_date, to_date, movements_in_file, inserted, user_id,
                                statement_kind, statement_number, observed_at, observed_source)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        )
        .run(
          account.id,
          filename,
          parsed.balanceDate,
          parsed.balance,
          parsed.fromDate,
          parsed.toDate,
          parsed.movements.length,
          userId,
          parsed.statement?.kind ?? null,
          parsed.statement?.number ?? null,
          observed.at,
          observed.source,
        ).lastInsertRowid,
    );

    const selectDay = db.prepare(
      'SELECT id, seq, amount, direction, description, doc_number, kind, counterparty, counterparty_rut FROM movements WHERE account_id = ? AND date = ? ORDER BY seq',
    );
    const insert = db.prepare(
      `INSERT INTO movements (account_id, date, seq, amount, direction, description, doc_number, kind, counterparty, counterparty_rut,
                              balance_after, provisional, import_id, first_seen_day, first_seen_at, real_date, real_date_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const seenAgain = seenStatements(db);
    const setSeq = db.prepare('UPDATE movements SET seq = ? WHERE id = ?');
    const setBalance = db.prepare('UPDATE movements SET balance_after = ? WHERE id = ?');
    // La clasificación (tipo y contraparte) es derivada de la descripción: al reimportar se refresca,
    // así una mejora del clasificador también arregla movimientos ya cargados.
    const setClassification = db.prepare('UPDATE movements SET kind = ?, counterparty = ?, counterparty_rut = ? WHERE id = ?');
    const setDescription = db.prepare('UPDATE movements SET description = ? WHERE id = ?');
    const setDoc = db.prepare('UPDATE movements SET doc_number = ? WHERE id = ?');
    const latestCoveringImport = db.prepare(
      "SELECT MAX(balance_date) AS d FROM imports WHERE account_id = ? AND id != ? AND kind = 'account' AND from_date <= ? AND to_date >= ?",
    );
    const newerCoveringImport = db.prepare(
      "SELECT 1 FROM imports WHERE account_id = ? AND id != ? AND kind = 'account' AND from_date <= ? AND to_date >= ? AND observed_at > ? LIMIT 1",
    );
    const mergeRow = db.prepare(`SELECT ${MERGE_COLUMNS} FROM movements WHERE id = ?`);
    // La cartola .txt de Banco de Chile es la foto completa de cada día salvo el más antiguo, que puede venir
    // cortado. Si además es la descarga más reciente de ese día, lo que dice manda: un movimiento cargado que
    // ya no trae, igual en todo a uno que sí trae salvo el N° de documento, es un repetido (ver la segunda pasada).
    const lastWordOn = (date: string) =>
      !parsed.statement &&
      parsed.fromDate !== null &&
      date > parsed.fromDate &&
      observed.at !== null &&
      !newerCoveringImport.get(account.id, importId, date, date, observed.at);

    let inserted = 0;
    let anchorId: number | null = null;
    const fresh: Fresh[] = [];
    const notes: string[] = [];

    for (const [date, incoming] of groupByDate(parsed.movements)) {
      const existing = selectDay.all(account.id, date) as StoredMovement[];
      // Si el archivo trae el día igual o más completo, su orden manda; si no, se respeta el que ya estaba.
      const fileIsAuthority = incoming.length >= existing.length;

      const pool = new Map<string, StoredMovement[]>();
      for (const e of existing) {
        const k = keyOf(e);
        if (!pool.has(k)) pool.set(k, []);
        pool.get(k)!.push(e);
      }

      // Con movimientos idénticos importa cuáles se emparejan. Un día crece por arriba (movimientos
      // nuevos) y una cartola corta el día más antiguo por abajo. Si lo cargado viene de una descarga
      // anterior a este archivo, lo nuevo está arriba: se empareja de abajo hacia arriba; si no, al revés.
      const lastSnapshot = (latestCoveringImport.get(account.id, importId, date, date) as { d: string | null }).d;
      const fromBottom = lastSnapshot === null || lastSnapshot <= parsed.balanceDate;
      // Redacción y N° de documento: quedan los de la descarga más reciente. Con la misma fecha de saldo decide la hora
      // de descarga: reimportar la cartola de la tarde no deshace lo que corrigió la de la noche.
      const newest = fromBottom && (observed.at === null || !newerCoveringImport.get(account.id, importId, date, date, observed.at));

      const matchedIds = new Set<number>();
      // Un movimiento que el archivo trae, por llave sin N° de documento: ahí se juntan los repetidos.
      const matchedByLooseKey = new Map<string, number>();
      const toInsert: Array<{ m: ParsedMovement; seq: number }> = [];
      const order = incoming.map((m, i) => ({ m, i }));
      if (fromBottom) order.reverse();
      const take = (m: ParsedMovement, i: number, match: StoredMovement) => {
        matchedIds.add(match.id);
        matchedByLooseKey.set(looseKeyOf(match), match.id);
        if (fileIsAuthority) setSeq.run(i, match.id);
        if (m.balance !== undefined) setBalance.run(m.balance, match.id);
        // Mismo movimiento con otra redacción (ver matchingDescription) o con otro N° de documento (ver la segunda
        // pasada): queda lo de la descarga más reciente.
        if (m.description !== match.description && newest) setDescription.run(m.description, match.id);
        if (m.docNumber !== match.doc_number && newest) setDoc.run(m.docNumber, match.id);
        const c = classifyDescription(m.description);
        if (c.kind !== match.kind || c.counterparty !== match.counterparty || (c.counterpartyRut ?? null) !== match.counterparty_rut) {
          setClassification.run(c.kind, c.counterparty, c.counterpartyRut ?? null, match.id);
        }
        seenAgain.seen(match.id, observed.day, observed.at);
        if (m.position === 0) anchorId = match.id;
      };

      const pending: Array<{ m: ParsedMovement; i: number }> = [];
      for (const { m, i } of order) {
        const candidates = pool.get(keyOf(m));
        const match = fromBottom ? candidates?.pop() : candidates?.shift();
        if (match) take(m, i, match);
        else pending.push({ m, i });
      }

      // Segunda pasada, solo Banco de Chile: el banco puede cambiarle el N° de documento a un movimiento ya
      // informado. Un depósito con cheque salió primero con el documento 5551230 y, horas después, el mismo
      // depósito con el 55512230: comparado con el número se cargaba dos veces, y como el saldo se reconstruye
      // hacia atrás desde la última cartola, todos los días anteriores quedaban más bajos en ese monto. Se compara
      // lo que sobró por sentido, monto y descripción; dos cheques distintos del mismo monto y día igual quedan
      // separados, porque la primera pasada ya emparejó los que calzan en todo.
      const loosePool = new Map<string, StoredMovement[]>();
      if (!parsed.statement) {
        for (const e of existing.filter((e) => !matchedIds.has(e.id))) {
          const k = looseKeyOf(e);
          if (!loosePool.has(k)) loosePool.set(k, []);
          loosePool.get(k)!.push(e);
        }
      }
      for (const { m, i } of pending) {
        const candidates = loosePool.get(looseKeyOf(m));
        const match = fromBottom ? candidates?.pop() : candidates?.shift();
        if (match) take(m, i, match);
        else toInsert.push({ m, seq: fileIsAuthority ? i : existing.length + toInsert.length });
      }

      if (fileIsAuthority) {
        // Lo que estaba y el archivo no trae queda después (más antiguo) en el día.
        existing.filter((e) => !matchedIds.has(e.id)).forEach((e, j) => setSeq.run(incoming.length + j, e.id));
      }

      for (const { m, seq } of toInsert) {
        const c = classifyDescription(m.description);
        const real = realDateOf(date, observed.day, observed.at);
        const id = Number(
          insert.run(
            account.id,
            date,
            seq,
            m.amount,
            m.direction,
            m.description,
            m.docNumber,
            c.kind,
            c.counterparty,
            c.counterpartyRut ?? null,
            m.balance ?? null,
            provisional,
            importId,
            observed.day,
            observed.at,
            real.day,
            real.source,
          ).lastInsertRowid,
        );
        fresh.push({ id, date, direction: m.direction, amount: m.amount, balance: m.balance ?? null, seq });
        if (m.position === 0) anchorId = id;
        inserted++;
      }

      // Repetidos que quedaron de antes de la segunda pasada: el mismo movimiento dos veces, con distinto N° de
      // documento, y la cartola trae uno solo. Queda el que trae la cartola, con lo que tenía el otro.
      if (lastWordOn(date)) {
        for (const e of existing.filter((e) => !matchedIds.has(e.id))) {
          const keptId = matchedByLooseKey.get(looseKeyOf(e));
          if (keptId === undefined) continue;
          const kept = mergeRow.get(keptId) as MergeRow;
          absorbDuplicate(db, kept, mergeRow.get(e.id) as MergeRow);
          const docs = e.doc_number && kept.doc_number ? ` (el banco le cambió el N° de documento de ${e.doc_number} a ${kept.doc_number})` : '';
          notes.push(`${date}: "${e.description}" por $${e.amount.toLocaleString('es-CL')} estaba dos veces${docs}; quedó uno.`);
        }
      }
    }

    db.prepare('UPDATE imports SET inserted = ?, anchor_movement_id = ? WHERE id = ?').run(inserted, anchorId, importId);
    if (parsed.statement) {
      provisionalFirst(db, account.id);
      orderByBankBalance(db, account.id);
    }
    carryOver(db, stash, fresh);

    recategorize(db);
    const warnings = [...notes, ...recomputeBalances(db, account.id)];
    recomputeCreditLine(db, account.id);
    recomputePayrollBatches(db, account.id);

    return {
      type: 'account' as const,
      importId,
      accountId: account.id,
      accountNumber: displayAccountNumber(parsed.bank, parsed.accountNumber),
      accountName: account.name,
      fromDate: parsed.fromDate,
      toDate: parsed.toDate,
      movementsInFile: parsed.movements.length,
      inserted,
      alreadyLoaded: parsed.movements.length - inserted,
      balance: parsed.balance,
      bank: parsed.bank,
      statement: parsed.statement ? { kind: parsed.statement.kind, number: parsed.statement.number } : null,
      replacedProvisional: stash.length,
      warnings,
    };
  })();
}

/** Movimiento provisorio que una cartola nueva reemplazó: lo que hay que pasarle al que lo reemplaza. */
type Replaced = {
  date: string;
  direction: 'C' | 'A';
  amount: number;
  balance_after: number | null;
  first_seen_day: string | null;
  first_seen_at: string | null;
  real_date: string | null;
  real_date_source: string | null;
  category_id: number | null;
  category_source: string | null;
  label: string | null;
  label_source: string | null;
  note: string | null;
};

/** Movimiento que esta carga agregó. */
type Fresh = { id: number; date: string; direction: 'C' | 'A'; amount: number; balance: number | null; seq: number };

/** Borra movimientos provisorios (todos, o los de un período) y devuelve lo que traían. */
function removeProvisional(db: DB, accountId: number, range: { from: string | null; to: string | null } | null): Replaced[] {
  const where = range ? 'AND date >= ? AND date <= ?' : '';
  const args = range ? [accountId, range.from ?? '0000-00-00', range.to ?? '9999-99-99'] : [accountId];
  const replaced = db
    .prepare(
      `SELECT date, direction, amount, balance_after, first_seen_day, first_seen_at, real_date, real_date_source,
              category_id, category_source, label, label_source, note
       FROM movements WHERE account_id = ? AND provisional = 1 ${where}`,
    )
    .all(...args) as Replaced[];
  db.prepare(`DELETE FROM movements WHERE account_id = ? AND provisional = 1 ${where}`).run(...args);
  return replaced;
}

/**
 * Lo provisorio reemplazado le pasa al movimiento que lo reemplaza cuándo se vio por primera vez y las ediciones
 * manuales. Al consolidarlo, el banco puede cambiarle la redacción, el N° de operación y hasta la fecha, así que se
 * busca por pasadas, de la más segura a la más floja: mismo sentido, monto y saldo después (BancoEstado da el
 * saldo de cada fila, que casi no se repite); mismo día, sentido y monto; y mismo sentido y monto a ±3 días, solo
 * si hay un único candidato.
 */
function carryOver(db: DB, stash: Replaced[], fresh: Fresh[]) {
  const used = new Set<number>();
  const free = (s: Replaced) => fresh.filter((f) => !used.has(f.id) && f.direction === s.direction && f.amount === s.amount);
  const passes: Array<(s: Replaced) => Fresh | undefined> = [
    (s) => (s.balance_after === null ? undefined : free(s).filter((f) => f.balance === s.balance_after).sort((a, b) => dayDiff(a.date, s.date) - dayDiff(b.date, s.date))[0]),
    (s) => free(s).filter((f) => f.date === s.date).sort((a, b) => a.seq - b.seq)[0],
    (s) => {
      const near = free(s).filter((f) => dayDiff(f.date, s.date) <= 3);
      return near.length === 1 ? near[0] : undefined;
    },
  ];
  const pairs: Array<[Replaced, Fresh]> = [];
  let pending = stash;
  for (const pass of passes) {
    pending = pending.filter((s) => {
      const f = pass(s);
      if (f) {
        used.add(f.id);
        pairs.push([s, f]);
      }
      return !f;
    });
  }

  const { seen, dated } = seenStatements(db);
  const setCategory = db.prepare("UPDATE movements SET category_id = ?, category_source = 'manual' WHERE id = ?");
  const setLabel = db.prepare("UPDATE movements SET label = ?, label_source = 'manual' WHERE id = ?");
  const setNote = db.prepare('UPDATE movements SET note = ? WHERE id = ?');
  for (const [s, f] of pairs) {
    // Ya estaba en una cartola ese día, y con una fecha que el banco pudo cambiar después.
    if (s.first_seen_day) seen(f.id, s.first_seen_day, s.first_seen_at);
    if (s.real_date) dated(f.id, s.real_date, s.real_date_source ?? 'banco');
    if (s.category_source === 'manual') setCategory.run(s.category_id, f.id);
    if (s.label_source === 'manual') setLabel.run(s.label, f.id);
    if (s.note) setNote.run(s.note, f.id);
  }
}

/** Lo provisorio ocurrió después del corte de la última consolidada: dentro del día va primero (más reciente). */
function provisionalFirst(db: DB, accountId: number) {
  const days = db.prepare('SELECT DISTINCT date FROM movements WHERE account_id = ? AND provisional = 1').all(accountId) as Array<{ date: string }>;
  const rows = db.prepare('SELECT id FROM movements WHERE account_id = ? AND date = ? ORDER BY provisional DESC, seq ASC');
  const setSeq = db.prepare('UPDATE movements SET seq = ? WHERE id = ?');
  for (const { date } of days) (rows.all(accountId, date) as Array<{ id: number }>).forEach((r, i) => setSeq.run(i, r.id));
}

const effect = (m: { amount: number; direction: 'C' | 'A' }) => (m.direction === 'A' ? m.amount : -m.amount);

type Chained = { id: number; date: string; seq: number; amount: number; direction: 'C' | 'A'; balance_after: number | null };

/**
 * BancoEstado da el saldo después de cada movimiento, y con él se sabe el orden real dentro del día aunque el día venga
 * repartido en dos cartolas. Pasa con las consolidadas: una cubría solo un día y terminaba en $0, y la siguiente trajo
 * después una comisión con fecha de ese mismo día. Por orden de llegada la comisión quedaba antes que lo de la primera,
 * así que el saldo final del día salía $0 en vez de negativo, y el Diario marcaba las dos cartolas.
 *
 * Solo se reordena un día si sus saldos forman una cadena completa (cada movimiento parte del saldo del anterior); si no,
 * queda como estaba. Corre en cada carga de BancoEstado y al abrir la base, para arreglar lo ya cargado.
 */
export function orderByBankBalance(db: DB, accountId?: number): number {
  const accounts = db
    .prepare(`SELECT id FROM accounts WHERE bank = 'BancoEstado' ${accountId ? 'AND id = ?' : ''}`)
    .all(...(accountId ? [accountId] : [])) as Array<{ id: number }>;
  const rowsOf = db.prepare('SELECT id, date, seq, amount, direction, balance_after FROM movements WHERE account_id = ? ORDER BY date ASC, seq DESC, id ASC');
  const setSeq = db.prepare('UPDATE movements SET seq = ? WHERE id = ?');
  let changed = 0;
  for (const a of accounts) {
    const days = new Map<string, Chained[]>();
    for (const m of rowsOf.all(a.id) as Chained[]) days.set(m.date, [...(days.get(m.date) ?? []), m]);
    // Saldo al cierre del día anterior: el primer movimiento del día parte de él.
    let closing: number | null = null;
    for (const day of days.values()) {
      const ordered: Chained[] | null = day.length > 1 && day.every((m) => m.balance_after !== null) ? chainByBalance(day, closing) : null;
      // seq 0 = el más reciente del día.
      ordered?.forEach((m, i) => {
        const seq = ordered.length - 1 - i;
        if (m.seq !== seq) {
          setSeq.run(seq, m.id);
          changed++;
        }
      });
      closing = (ordered ?? day).at(-1)!.balance_after;
    }
  }
  return changed;
}

/**
 * Los movimientos del día en el orden en que cada uno parte del saldo del anterior, prefiriendo el orden actual cuando
 * hay más de una posibilidad (un saldo que vuelve a un valor que ya tuvo). null si no hay cadena completa.
 */
function chainByBalance(day: Chained[], start: number | null): Chained[] | null {
  const before = (m: Chained) => m.balance_after! - effect(m);
  let steps = 0;
  const walk = (left: Chained[], current: number | null): Chained[] | null => {
    if (left.length === 0) return [];
    if (++steps > 10_000) return null;
    for (let i = 0; i < left.length; i++) {
      if (current !== null && before(left[i]) !== current) continue;
      const rest = walk([...left.slice(0, i), ...left.slice(i + 1)], left[i].balance_after);
      if (rest) return [left[i], ...rest];
    }
    return null;
  };
  // Si el día anterior no calza con ninguno (p. ej. falta una cartola entre medio), basta con que el día calce solo.
  return (start === null ? null : walk(day, start)) ?? walk(day, null);
}

/**
 * La cartola .txt no trae saldo por movimiento, solo el saldo contable al momento de descargarla.
 * Se reconstruye hacia atrás desde la descarga más reciente. Luego se verifica que el saldo de
 * cada descarga anterior calce; si no calza, faltan movimientos (hay un hueco entre cartolas).
 */
export function recomputeBalances(db: DB, accountId: number): string[] {
  // BancoEstado entrega el saldo de cada movimiento: no hay nada que reconstruir.
  const bank = (db.prepare('SELECT bank FROM accounts WHERE id = ?').get(accountId) as { bank: string }).bank;
  if (bank === 'BancoEstado') return checkBalances(db, accountId);

  // La descarga más reciente: con la misma fecha de saldo, la de hora de descarga más tardía. Por orden de carga, una
  // cartola de la tarde reimportada de noche pasaba a ser la última y corría todos los saldos.
  const latest = db
    .prepare(
      `SELECT balance FROM imports WHERE account_id = ? AND kind = 'account' AND anchor_movement_id IS NOT NULL
       ORDER BY balance_date DESC, observed_at IS NULL, observed_at DESC, id DESC LIMIT 1`,
    )
    .get(accountId) as { balance: number } | undefined;
  if (!latest) return [];

  const rows = db
    .prepare('SELECT id, amount, direction FROM movements WHERE account_id = ? ORDER BY date DESC, seq ASC')
    .all(accountId) as Array<{ id: number; amount: number; direction: 'C' | 'A' }>;

  const update = db.prepare('UPDATE movements SET balance_after = ? WHERE id = ?');
  let balance = latest.balance;
  for (const m of rows) {
    update.run(balance, m.id);
    balance -= effect(m);
  }
  return checkBalances(db, accountId);
}

/**
 * Junta los traspasos con la línea que quedaron dos veces en bases cargadas antes de que matchingDescription reconociera la
 * amortización renombrada: la primera descarga lo trajo como "Trasp.fondos A Ctacte-l.cred-c.vista" y la siguiente
 * como "Amortizacion A Linea De Credito" (misma fecha, sentido y monto). La cartola de la línea muestra uno solo. Si
 * la redacción provisoria se cargó antes que la final, son el mismo: queda la final, con lo más temprano que se sabía
 * de cuándo pasó y las ediciones manuales de la otra. Después se rehacen los saldos y el uso de la línea. Devuelve
 * cuántos juntó (0 si no había ninguno: se puede correr siempre).
 */
export function mergeRenamedLineMoves(db: DB): number {
  type Row = MergeRow & { direction: string; amount: number; description: string; import_id: number | null };
  const rows = db
    .prepare(`SELECT ${MERGE_COLUMNS}, direction, amount, description, import_id FROM movements WHERE kind = 'credit_line' ORDER BY account_id, date, id`)
    .all() as Row[];
  const provisional = (m: Row) => /^trasp\.fondos a ctacte-l\.cred/i.test(m.description);
  const groups = new Map<string, Row[]>();
  for (const m of rows.filter((m) => LINE_MOVE.test(m.description))) {
    const k = `${m.account_id}|${m.date}|${m.direction}|${m.amount}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }

  const touched = new Set<number>();
  let merged = 0;
  for (const group of groups.values()) {
    const finals = group.filter((m) => !provisional(m));
    for (const old of group.filter(provisional)) {
      const i = finals.findIndex((f) => (f.import_id ?? 0) > (old.import_id ?? 0));
      if (i < 0) continue;
      const [kept] = finals.splice(i, 1);
      absorbDuplicate(db, kept, old);
      touched.add(old.account_id);
      merged++;
    }
  }
  for (const accountId of touched) {
    recomputeBalances(db, accountId);
    recomputeCreditLine(db, accountId);
  }
  return merged;
}

/** Lo que pasa de un movimiento repetido al que queda (ver absorbDuplicate). */
type MergeRow = {
  id: number;
  account_id: number;
  date: string;
  doc_number: string | null;
  first_seen_day: string | null;
  first_seen_at: string | null;
  real_date: string | null;
  real_date_source: string | null;
  category_id: number | null;
  category_source: string | null;
  label: string | null;
  label_source: string | null;
  note: string | null;
};
const MERGE_COLUMNS =
  'id, account_id, date, doc_number, first_seen_day, first_seen_at, real_date, real_date_source, category_id, category_source, label, label_source, note';

/**
 * Junta en `kept` un movimiento repetido (`old`) y borra el repetido. El que queda se lleva lo más temprano que se
 * sabía de cuándo pasó y las ediciones manuales del otro (si él no tiene las suyas), y lo que apuntaba al repetido
 * (el ancla de una cartola o la calibración de la línea). No rehace saldos: le toca a quien llama.
 */
function absorbDuplicate(db: DB, kept: MergeRow, old: MergeRow) {
  const earlier = (a: string | null, b: string | null) => (a && (!b || a < b) ? a : b);
  const manual = (m: MergeRow, k: 'category' | 'label') => m[`${k}_source`] === 'manual';
  const takeCategory = manual(old, 'category') && !manual(kept, 'category');
  const takeLabel = manual(old, 'label') && !manual(kept, 'label');
  const oldReal = old.real_date ?? old.date;
  const keptReal = kept.real_date ?? kept.date;
  db.prepare(
    `UPDATE movements SET first_seen_day = ?, first_seen_at = ?, real_date = ?, real_date_source = ?, category_id = ?, category_source = ?,
            label = ?, label_source = ?, note = ? WHERE id = ?`,
  ).run(
    earlier(old.first_seen_day, kept.first_seen_day),
    earlier(old.first_seen_at, kept.first_seen_at),
    oldReal < keptReal ? oldReal : keptReal,
    oldReal < keptReal ? old.real_date_source : kept.real_date_source,
    takeCategory ? old.category_id : kept.category_id,
    takeCategory ? old.category_source : kept.category_source,
    takeLabel ? old.label : kept.label,
    takeLabel ? old.label_source : kept.label_source,
    kept.note ?? old.note,
    kept.id,
  );
  db.prepare('UPDATE imports SET anchor_movement_id = ? WHERE anchor_movement_id = ?').run(kept.id, old.id);
  db.prepare('UPDATE accounts SET credit_anchor_movement_id = ? WHERE credit_anchor_movement_id = ?').run(kept.id, old.id);
  db.prepare('DELETE FROM movements WHERE id = ?').run(old.id);
}

export function checkBalances(db: DB, accountId?: number): string[] {
  const checks = db
    .prepare(
      `SELECT i.id, i.filename, i.balance, i.balance_date, m.balance_after
       FROM imports i JOIN movements m ON m.id = i.anchor_movement_id
       ${accountId ? 'WHERE i.account_id = ?' : ''}`,
    )
    .all(...(accountId ? [accountId] : [])) as Array<{ id: number; filename: string; balance: number; balance_date: string; balance_after: number }>;

  // Lo que el banco agregó después de la descarga no estaba en su saldo (ver appearedAfterDownload).
  const later = appearedAfterDownload(db, accountId);
  return checks
    .map((c) => ({ ...c, expected: c.balance_after - (later.get(c.id)?.amount ?? 0) }))
    .filter((c) => c.balance !== c.expected)
    .map(
      (c) =>
        `El saldo de "${c.filename}" (descargada el ${c.balance_date}) no calza con los movimientos cargados ` +
        `(${c.balance} vs ${c.expected}). Probablemente falta una cartola entre esa fecha y la siguiente.`,
    );
}

/**
 * La cartola no trae un identificador de nómina, pero cada nómina de Pago Fácil se procesa de una vez
 * y sus líneas quedan contiguas. Dentro de un día, cada bloque de Pago Fácil sin otros movimientos entre
 * medio se considera una nómina distinta. (Dos nóminas cargadas seguidas, sin nada entre medio, quedan
 * en el mismo bloque.)
 */
export function recomputePayrollBatches(db: DB, accountId: number) {
  const rows = db
    .prepare('SELECT id, date, kind, payroll_split_after FROM movements WHERE account_id = ? ORDER BY date ASC, seq DESC')
    .all(accountId) as Array<{ id: number; date: string; kind: string; payroll_split_after: number }>;
  const update = db.prepare('UPDATE movements SET payroll_batch = ? WHERE id = ?');
  let date = '';
  let batch = 0;
  let inBlock = false;
  for (const r of rows) {
    if (r.date !== date) {
      date = r.date;
      batch = 0;
      inBlock = false;
    }
    if (r.kind === 'payroll') {
      // Se recorre de abajo hacia arriba de la cartola: un pago marcado como "último de su nómina"
      // abre una nómina nueva respecto de los que están debajo de él.
      if (!inBlock || r.payroll_split_after) batch++;
      inBlock = true;
      update.run(batch, r.id);
    } else {
      inBlock = false;
      update.run(null, r.id);
    }
  }
}
