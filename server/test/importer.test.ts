import { beforeEach, describe, expect, it } from 'vitest';
import type { DB } from '../src/db.js';
import { checkBalances, importCartola, mergeRenamedLineMoves, recomputeBalances } from '../src/domain/importer.js';
import { parseCartola } from '../src/parser/cartola.js';
import { ACC_A, cartola, testDb } from './helpers.js';

const load = (db: DB, text: string, name = 'cartola.txt') => importCartola(db, parseCartola(text), name, null);
const all = (db: DB) =>
  db.prepare('SELECT date, seq, amount, direction, description, balance_after FROM movements ORDER BY date DESC, seq').all() as Array<{
    date: string;
    amount: number;
    balance_after: number;
  }>;

describe('importCartola', () => {
  let db: DB;
  beforeEach(() => {
    db = testDb();
  });

  // Saldo final 1.000. Del más reciente al más antiguo:
  //   10-02  -300 (pago)            saldo después: 1000
  //   10-02  -300 (pago, idéntico)  saldo después: 1300
  //   10-01  +1600 (abono)          saldo después: 1600  -> saldo antes de todo: 0
  const first = cartola(ACC_A, '2026-10-02', 1000, [
    { date: '2026-10-02', amount: 300, type: 'C', desc: 'Pago: Botilleria El Sol' },
    { date: '2026-10-02', amount: 300, type: 'C', desc: 'Pago: Botilleria El Sol' },
    { date: '2026-10-01', amount: 1600, type: 'A', desc: 'Traspaso De: Cliente Uno' },
  ]);

  it('reconstruye el saldo de cada movimiento desde el saldo contable', () => {
    load(db, first);
    expect(all(db).map((m) => m.balance_after)).toEqual([1000, 1300, 1600]);
  });

  it('crea la cuenta automáticamente la primera vez', () => {
    const r = load(db, first);
    expect(r.accountNumber).toBe('00-111-11111-01');
    expect(r.inserted).toBe(3);
  });

  it('no duplica al volver a cargar la misma cartola, pero conserva movimientos idénticos legítimos', () => {
    load(db, first);
    const again = load(db, first);
    expect(again.inserted).toBe(0);
    expect(again.alreadyLoaded).toBe(3);
    expect(all(db)).toHaveLength(3);
  });

  it('agrega solo lo nuevo cuando las cartolas se traslapan, y el saldo sigue calzando', () => {
    load(db, first);
    // Cartola siguiente: trae un tercer pago del día 2 (que antes no estaba) y un día nuevo.
    const next = cartola(ACC_A, '2026-10-05', 500, [
      { date: '2026-10-05', amount: 200, type: 'C', desc: 'Traspaso A: Pedro Gonzalez Rojas' },
      { date: '2026-10-02', amount: 300, type: 'C', desc: 'Pago: Botilleria El Sol' },
      { date: '2026-10-02', amount: 300, type: 'C', desc: 'Pago: Botilleria El Sol' },
      { date: '2026-10-02', amount: 300, type: 'C', desc: 'Pago: Botilleria El Sol' },
    ]);
    const r = load(db, next, 'nueva.txt');
    expect(r.inserted).toBe(2);
    expect(r.warnings).toEqual([]);
    expect(all(db).map((m) => m.balance_after)).toEqual([500, 700, 1000, 1300, 1600]);
  });

  it('avisa cuando falta una cartola entre medio (el saldo anterior no calza)', () => {
    load(db, first);
    const afterGap = cartola(ACC_A, '2026-11-20', 5000, [{ date: '2026-11-20', amount: 100, type: 'A', desc: 'Traspaso De: Cliente Dos' }]);
    const r = load(db, afterGap, 'noviembre.txt');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/cartola\.txt/);
  });

  it('no duplica el giro de la línea cuando el banco le cambia la redacción en la cartola siguiente', () => {
    // El día del giro sale como "Trasp.fondos..."; en la cartola siguiente, el mismo giro como "Transferencia Desde...".
    load(db, cartola(ACC_A, '2026-10-19', 430, [{ date: '2026-10-19', amount: 430, type: 'A', desc: 'Trasp.fondos A Ctacte-l.cred-c.vista' }]));
    const r = load(
      db,
      cartola(ACC_A, '2026-10-21', 330, [
        { date: '2026-10-21', amount: 100, type: 'C', desc: 'Pago: Botilleria El Sol' },
        { date: '2026-10-19', amount: 430, type: 'A', desc: 'Transferencia Desde Linea De Credito' },
      ]),
      'siguiente.txt',
    );
    expect(r.inserted).toBe(1);
    expect(r.warnings).toEqual([]);
    expect(db.prepare("SELECT description, kind FROM movements WHERE date = '2026-10-19'").all()).toEqual([
      { description: 'Transferencia Desde Linea De Credito', kind: 'credit_line' },
    ]);
  });

  it('tampoco duplica la amortización de la línea: el cargo "Trasp.fondos..." pasa a llamarse "Amortizacion..."', () => {
    // La descarga de la noche trae el traspaso a la línea; la del día siguiente, el mismo con su nombre final. Un abono
    // del mismo monto ese día (un giro) es otro movimiento: la llave lleva el sentido.
    load(
      db,
      cartola(ACC_A, '2026-11-20', 0, [
        { date: '2026-11-20', amount: 18, type: 'C', desc: 'Trasp.fondos A Ctacte-l.cred-c.vista' },
        { date: '2026-11-20', amount: 18, type: 'A', desc: 'Trasp.fondos A Ctacte-l.cred-c.vista' },
      ]),
    );
    const r = load(
      db,
      cartola(ACC_A, '2026-11-21', 50, [
        { date: '2026-11-21', amount: 50, type: 'A', desc: 'Traspaso De: Cliente Uno' },
        { date: '2026-11-20', amount: 18, type: 'C', desc: 'Amortizacion A Linea De Credito' },
        { date: '2026-11-20', amount: 18, type: 'A', desc: 'Transferencia Desde Linea De Credito' },
      ]),
      'siguiente.txt',
    );
    expect(r.inserted).toBe(1);
    expect(r.warnings).toEqual([]);
    expect(db.prepare("SELECT direction, description FROM movements WHERE date = '2026-11-20' ORDER BY direction").all()).toEqual([
      { direction: 'A', description: 'Transferencia Desde Linea De Credito' },
      { direction: 'C', description: 'Amortizacion A Linea De Credito' },
    ]);
  });

  it('junta las amortizaciones que quedaron dos veces en una base cargada antes, con lo que tenía la repetida', () => {
    const first = load(
      db,
      cartola(ACC_A, '2026-11-25', 0, [
        { date: '2026-11-25', amount: 30, type: 'C', desc: 'Trasp.fondos A Ctacte-l.cred-c.vista' },
        { date: '2026-11-25', amount: 30, type: 'A', desc: 'Traspaso De: Cliente Uno' },
      ]),
    );
    db.prepare("UPDATE movements SET label = 'Revisar', label_source = 'manual' WHERE description LIKE 'Trasp.fondos%'").run();
    const next = load(
      db,
      cartola(ACC_A, '2026-11-26', 0, [
        { date: '2026-11-26', amount: 10, type: 'C', desc: 'Pago: Botilleria El Sol' },
        { date: '2026-11-26', amount: 10, type: 'A', desc: 'Traspaso De: Cliente Dos' },
      ]),
      'siguiente.txt',
    );
    // Lo que dejaba la versión anterior: la misma amortización otra vez, con su nombre final, desde la cartola siguiente
    // y como lo último del día (la cartola nueva manda en el orden).
    db.prepare("UPDATE movements SET seq = seq + 1 WHERE date = '2026-11-25'").run();
    db.prepare(
      `INSERT INTO movements (account_id, date, seq, amount, direction, description, kind, import_id, first_seen_day, real_date, real_date_source)
       VALUES (?, '2026-11-25', 0, 30, 'C', 'Amortizacion A Linea De Credito', 'credit_line', ?, '2026-11-26', '2026-11-25', 'banco')`,
    ).run(next.accountId, next.importId);
    recomputeBalances(db, next.accountId);
    expect(checkBalances(db)).toHaveLength(1);

    expect(mergeRenamedLineMoves(db)).toBe(1);
    expect(db.prepare("SELECT description, label, first_seen_day FROM movements WHERE kind = 'credit_line'").all()).toEqual([
      { description: 'Amortizacion A Linea De Credito', label: 'Revisar', first_seen_day: '2026-11-25' },
    ]);
    // El saldo vuelve a calzar con las dos cartolas, y la primera sigue anclada a un movimiento que existe.
    expect(checkBalances(db)).toEqual([]);
    const anchor = db.prepare('SELECT anchor_movement_id AS id FROM imports WHERE id = ?').get(first.importId) as { id: number };
    expect(db.prepare('SELECT description FROM movements WHERE id = ?').get(anchor.id)).toEqual({ description: 'Amortizacion A Linea De Credito' });
    // Se puede correr siempre: si no hay repetidos, no hace nada.
    expect(mergeRenamedLineMoves(db)).toBe(0);
  });

  describe('depósito al que el banco le cambia el N° de documento', () => {
    // Descarga de la tarde: el depósito con cheque ya aparece, con un N° de documento que el banco corrige después.
    const afternoon = cartola(ACC_A, '2026-12-04', 1500, [
      { date: '2026-12-04', amount: 1000, type: 'A', desc: 'Deposito Con Cheque Mismo Banco', doc: '5551230' },
      { date: '2026-12-04', amount: 100, type: 'C', desc: 'Pago: Botilleria El Sol' },
      { date: '2026-12-03', amount: 600, type: 'A', desc: 'Traspaso De: Cliente Uno' },
    ]);
    // Descarga de la noche: el mismo depósito con el N° corregido y un pago nuevo.
    const night = cartola(ACC_A, '2026-12-04', 1300, [
      { date: '2026-12-04', amount: 200, type: 'C', desc: 'Pago: Botilleria El Sol' },
      { date: '2026-12-04', amount: 1000, type: 'A', desc: 'Deposito Con Cheque Mismo Banco', doc: '55512230' },
      { date: '2026-12-04', amount: 100, type: 'C', desc: 'Pago: Botilleria El Sol' },
      { date: '2026-12-03', amount: 600, type: 'A', desc: 'Traspaso De: Cliente Uno' },
    ]);
    const deposits = () => db.prepare("SELECT doc_number, label FROM movements WHERE description LIKE 'Deposito%'").all();
    // Cada descarga, un poco más tarde que la anterior (la hora de descarga decide cuál es la más reciente).
    const loadAt = (text: string, name: string, time: string) =>
      importCartola(db, parseCartola(text), name, null, { now: Date.parse(`2026-12-04T${time}-03:00`) });

    it('es el mismo depósito: no se carga dos veces, queda el N° nuevo y el saldo de antes no cambia', () => {
      loadAt(afternoon, 'tarde.txt', '17:00:00');
      const r = loadAt(night, 'noche.txt', '22:00:00');
      expect(r.inserted).toBe(1);
      expect(r.warnings).toEqual([]);
      expect(deposits()).toEqual([{ doc_number: '55512230', label: null }]);
      // El saldo de la tarde sigue calzando: sin el depósito repetido, el 03/12 no baja.
      expect(checkBalances(db)).toEqual([]);
    });

    it('dos cheques distintos del mismo monto y día siguen siendo dos', () => {
      loadAt(afternoon, 'tarde.txt', '17:00:00');
      const twoCheques = cartola(ACC_A, '2026-12-04', 2500, [
        { date: '2026-12-04', amount: 1000, type: 'A', desc: 'Deposito Con Cheque Mismo Banco', doc: '5550001' },
        { date: '2026-12-04', amount: 1000, type: 'A', desc: 'Deposito Con Cheque Mismo Banco', doc: '5551230' },
        { date: '2026-12-04', amount: 100, type: 'C', desc: 'Pago: Botilleria El Sol' },
        { date: '2026-12-03', amount: 600, type: 'A', desc: 'Traspaso De: Cliente Uno' },
      ]);
      expect(loadAt(twoCheques, 'noche.txt', '22:00:00').inserted).toBe(1);
      expect(deposits()).toHaveLength(2);
      expect(checkBalances(db)).toEqual([]);
    });

    it('junta el repetido que quedó de antes, con lo que tenía, al importar una cartola más reciente', () => {
      const first = loadAt(afternoon, 'tarde.txt', '17:00:00');
      db.prepare("UPDATE movements SET label = 'Cliente cheque', label_source = 'manual' WHERE description LIKE 'Deposito%'").run();
      // Lo que dejaba la versión anterior al cambiar el N°: el depósito otra vez, como lo último del día.
      db.prepare("UPDATE movements SET seq = seq + 1 WHERE date = '2026-12-04'").run();
      db.prepare(
        `INSERT INTO movements (account_id, date, seq, amount, direction, description, doc_number, kind, first_seen_day, real_date, real_date_source)
         VALUES (?, '2026-12-04', 0, 1000, 'A', 'Deposito Con Cheque Mismo Banco', '55512230', 'other', '2026-12-04', '2026-12-04', 'banco')`,
      ).run(first.accountId);
      recomputeBalances(db, first.accountId);
      expect(checkBalances(db)).toHaveLength(1);

      const r = loadAt(night, 'noche.txt', '22:00:00');
      expect(r.warnings).toEqual([
        '2026-12-04: "Deposito Con Cheque Mismo Banco" por $1.000 estaba dos veces (el banco le cambió el N° de documento de 5551230 a 55512230); quedó uno.',
      ]);
      expect(deposits()).toEqual([{ doc_number: '55512230', label: 'Cliente cheque' }]);
      expect(checkBalances(db)).toEqual([]);
    });

    it('una cartola anterior que se vuelve a importar no junta nada: el día pudo crecer después', () => {
      loadAt(night, 'noche.txt', '22:00:00');
      // Un segundo depósito igual llegó después de la descarga de la tarde; reimportarla no lo borra.
      // Y no pasa a ser la cartola de referencia de los saldos, ni le devuelve al depósito el N° viejo.
      expect(loadAt(afternoon, 'tarde.txt', '17:00:00').warnings).toEqual([]);
      expect(deposits()).toEqual([{ doc_number: '55512230', label: null }]);
      const count = (db.prepare('SELECT COUNT(*) AS n FROM movements').get() as { n: number }).n;
      expect(count).toBe(4);
    });
  });

  describe('cobro que el banco registra de noche con la fecha del día', () => {
    // Viernes 27/11 en la tarde: la cartola ya trae un pago fechado al lunes 30, el día hábil siguiente.
    const afternoon = cartola(ACC_A, '2026-11-27', 450, [
      { date: '2026-11-30', amount: 150, type: 'C', desc: 'Pago: Proveedor Uno' },
      { date: '2026-11-27', amount: 600, type: 'A', desc: 'Traspaso De: Cliente Uno' },
    ]);
    // En la noche aparece el interés del sobregiro con fecha del 27: la app lo ordena antes del pago del lunes, que es
    // el último movimiento de la cartola de la tarde, pero el saldo de la tarde no lo incluía.
    const night = (balance: number) =>
      cartola(ACC_A, '2026-11-27', balance, [
        { date: '2026-11-30', amount: 150, type: 'C', desc: 'Pago: Proveedor Uno' },
        { date: '2026-11-27', amount: 35, type: 'C', desc: 'Intereses Sobregiro En Cuenta Cte.' },
        { date: '2026-11-27', amount: 600, type: 'A', desc: 'Traspaso De: Cliente Uno' },
      ]);
    const loadAt = (text: string, name: string, time: string) =>
      importCartola(db, parseCartola(text), name, null, { now: Date.parse(`2026-11-27T${time}-03:00`) });

    it('la cartola de la tarde no avisa que no calza: el cobro apareció después de descargarla', () => {
      loadAt(afternoon, 'tarde.txt', '17:00:00');
      expect(loadAt(night(415), 'noche.txt', '22:00:00').warnings).toEqual([]);
      // Un hueco de verdad sigue avisando, en las dos anteriores a la que lo destapa.
      loadAt(cartola(ACC_A, '2026-11-27', 5000, [{ date: '2026-11-30', amount: 150, type: 'C', desc: 'Pago: Proveedor Uno' }]), 'otra.txt', '23:00:00');
      expect(checkBalances(db).map((w) => w.match(/"(.+?)"/)![1])).toEqual(['tarde.txt', 'noche.txt']);
    });

    it('si el cobro ya estaba en la cartola de la tarde, decide el saldo aunque la primera vez que se vio quedara mal', () => {
      // Bases de antes: la primera vez que se vio puede ser posterior a la real (ver appearedAfterDownload).
      loadAt(night(415), 'tarde.txt', '17:00:00');
      loadAt(night(415), 'noche.txt', '22:00:00');
      db.prepare("UPDATE movements SET first_seen_at = '2026-11-28T01:00:00.000Z' WHERE description LIKE 'Intereses%'").run();
      expect(checkBalances(db)).toEqual([]);
    });
  });

  it('asigna categorías automáticas por tipo de movimiento', () => {
    load(db, cartola(ACC_A, '2026-10-02', 0, [{ date: '2026-10-02', amount: 50, type: 'C', desc: 'Pago Fácil Bch: 0111111111' }]));
    const row = db.prepare('SELECT m.counterparty, c.name FROM movements m JOIN categories c ON c.id = m.category_id').get();
    expect(row).toEqual({ counterparty: '11.111.111-1', name: 'Sueldos y nómina' });
  });
});
