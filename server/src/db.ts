import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { mergeRenamedLineMoves, orderByBankBalance } from './domain/importer.js';
import { backfillDayEnd, backfillFirstSeen } from './domain/seen.js';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  bank TEXT NOT NULL DEFAULT 'Banco de Chile',
  name TEXT NOT NULL,
  rut TEXT,
  -- Nombres con que esta empresa aparece en las cartolas de las otras cuentas (uno por línea).
  -- Sirven para detectar traspasos internos.
  aliases TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#64748b',
  -- Categorías que el sistema asigna solo: payroll, bank_fee, credit_line, loan, internal.
  system_key TEXT UNIQUE,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  filename TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  balance_date TEXT NOT NULL,
  balance INTEGER NOT NULL,
  from_date TEXT,
  to_date TEXT,
  movements_in_file INTEGER NOT NULL,
  inserted INTEGER NOT NULL,
  -- Movimiento más reciente del archivo: su saldo debe calzar con "balance".
  anchor_movement_id INTEGER,
  user_id INTEGER
);

CREATE TABLE IF NOT EXISTS movements (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  -- Orden dentro del día tal como viene en la cartola: 0 = el más reciente.
  seq INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('C', 'A')),
  description TEXT NOT NULL,
  doc_number TEXT,
  kind TEXT NOT NULL,
  counterparty TEXT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  category_source TEXT CHECK (category_source IN ('auto', 'rule', 'manual')),
  label TEXT,
  label_source TEXT CHECK (label_source IN ('rule', 'manual')),
  note TEXT,
  balance_after INTEGER,
  import_id INTEGER REFERENCES imports(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS movements_account_date ON movements(account_id, date, seq);
CREATE INDEX IF NOT EXISTS movements_category ON movements(category_id);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY,
  match_type TEXT NOT NULL CHECK (match_type IN ('counterparty', 'contains')),
  pattern TEXT NOT NULL,
  direction TEXT CHECK (direction IN ('C', 'A')),
  category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Nombres de los trabajadores que reciben Pago Fácil (la cartola solo trae el RUT).
CREATE TABLE IF NOT EXISTS payees (
  rut TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

-- Comentario que acompaña al informe (hoja 1). Va ligado al período real del informe y a las
-- cuentas filtradas (scope: '' = todas; si no, ids ordenados separados por coma).
-- user_id (también en imports) es quien lo escribió: un id de usuarios.db, que es otra base.
CREATE TABLE IF NOT EXISTS report_notes (
  scope TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  text TEXT NOT NULL,
  user_id INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (scope, from_date, to_date)
);

-- Cierre diario: lo que se sabía de un día a la hora del cierre (02:00 del día siguiente), congelado. No se
-- reescribe: si después llega algo que cambia ese día, se nota al comparar movements_hash con el de ahora.
-- Cada cierre lleva el hash del anterior, así que alterar uno a mano rompe la cadena (ver verifyClosings).
CREATE TABLE IF NOT EXISTS closings (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL UNIQUE,     -- YYYY-MM-DD, día de Chile
  closed_at TEXT NOT NULL,      -- instante del cierre, UTC (ISO)
  report TEXT NOT NULL,         -- JSON: informe del día, movimientos e hitos por cuenta, cobertura
  movements_hash TEXT NOT NULL, -- huella de los movimientos del día, sin categorías ni comentarios
  prev_hash TEXT,
  hash TEXT NOT NULL,
  app_version TEXT
);
`;

// Base de acceso, una para toda la app. Los datos de cada usuario van en su propia base (data_file).
const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'usuario' CHECK (role IN ('admin', 'usuario')),
  -- Administrador que creó y gestiona a este usuario.
  admin_id INTEGER REFERENCES users(id),
  -- Base con las cuentas y movimientos de este usuario, relativa a la carpeta de datos.
  data_file TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  -- Administrador: usuario cuyas cuentas está viendo (NULL = las suyas). Se recuerda entre sesiones.
  view_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
`;

const DEFAULT_CATEGORIES: Array<[name: string, color: string, systemKey: string | null]> = [
  ['Sueldos y nómina', '#2563eb', 'payroll'],
  ['Proveedores', '#9333ea', null],
  ['Combustible y transporte', '#ea580c', null],
  ['Oficina', '#0891b2', null],
  ['Pagos varios', '#ca8a04', null],
  ['Retiros y personales', '#db2777', null],
  ['Ventas e ingresos', '#16a34a', null],
  ['Gastos bancarios', '#dc2626', 'bank_fee'],
  ['Línea de crédito', '#7c3aed', 'credit_line'],
  ['Créditos', '#b45309', 'loan'],
  ['Traspaso interno', '#94a3b8', 'internal'],
  ['Otros', '#64748b', null],
];

function openEncrypted(file: string, key: string): DB {
  if (!key) throw new Error('Falta DB_KEY: la base de datos siempre va cifrada.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma(`cipher='sqlcipher'`);
  db.pragma(`key='${key.replace(/'/g, "''")}'`);
  try {
    db.pragma('journal_mode = WAL');
  } catch {
    db.close();
    throw new Error('No se pudo abrir la base de datos: DB_KEY incorrecta o archivo dañado.');
  }
  db.pragma('foreign_keys = ON');
  return db;
}

/** Base con los datos de un usuario: cuentas, movimientos, categorías, reglas... */
export function openDb(file: string, key: string): DB {
  const db = openEncrypted(file, key);
  db.exec(SCHEMA);
  migrate(db);
  seed(db);
  return db;
}

/** Base de acceso: usuarios, roles y sesiones. */
export function openAuthDb(file: string, key: string): DB {
  const db = openEncrypted(file, key);
  db.exec(AUTH_SCHEMA);
  return db;
}

/** Columnas agregadas después de la primera versión; se crean si la base es anterior. */
const ADDED_COLUMNS: Array<[table: string, column: string, definition: string]> = [
  // Línea de crédito asociada a la cuenta corriente. El uso se sigue con los giros y amortizaciones
  // que aparecen en la propia cuenta corriente, a partir de un punto de calibración.
  ['accounts', 'credit_limit', 'INTEGER'],
  ['accounts', 'credit_used_anchor', 'INTEGER'],
  ['accounts', 'credit_anchor_movement_id', 'INTEGER'],
  ['movements', 'credit_used_after', 'INTEGER'],
  ['imports', 'kind', "TEXT NOT NULL DEFAULT 'account'"],
  // BancoEstado: cartolas consolidadas numeradas y la "cartola en línea" provisoria.
  ['imports', 'statement_kind', 'TEXT'],
  ['imports', 'statement_number', 'TEXT'],
  ['movements', 'provisional', 'INTEGER NOT NULL DEFAULT 0'],
  ['movements', 'counterparty_rut', 'TEXT'],
  // Pago Fácil: n° de bloque contiguo dentro del día (1 = el más temprano). Cada bloque es una nómina.
  ['movements', 'payroll_batch', 'INTEGER'],
  // Corte manual: este pago es el último de su nómina; los de abajo en la cartola son otra nómina.
  // Sirve cuando dos nóminas se cargaron seguidas y en la cartola aparecen como un solo bloque.
  ['movements', 'payroll_split_after', 'INTEGER NOT NULL DEFAULT 0'],
  // Tarjetas de crédito (cuenta sin saldo; ver server/src/domain/creditCard.ts).
  ['accounts', 'kind', "TEXT NOT NULL DEFAULT 'cuenta_corriente'"],
  // Compra en cuotas: cuántas son (si el banco lo informa) y el valor de cada una.
  ['movements', 'installments', 'INTEGER'],
  ['movements', 'installment_amount', 'INTEGER'],
  // Cuándo se descargó cada archivo (UTC, ISO) y de dónde salió esa hora: banco | archivo | subida.
  ['imports', 'observed_at', 'TEXT'],
  ['imports', 'observed_source', 'TEXT'],
  // Primera cartola que trajo el movimiento: su día de Chile y su hora de descarga, si se sabe. La fecha real es la
  // más temprana que se conoce; si es anterior a la del banco, el banco lo pasó a un día posterior (ver domain/seen.ts).
  ['movements', 'first_seen_day', 'TEXT'],
  ['movements', 'first_seen_at', 'TEXT'],
  ['movements', 'real_date', 'TEXT'],
  ['movements', 'real_date_source', 'TEXT'],
];

function migrate(db: DB) {
  const added = new Set<string>();
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const exists = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
    if (!exists) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      added.add(`${table}.${column}`);
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS movements_real_date ON movements(real_date)');
  // También si quedó algún movimiento sin fecha real (cargado por una versión anterior de la app).
  if (added.has('movements.real_date') || db.prepare('SELECT 1 FROM movements WHERE real_date IS NULL LIMIT 1').get()) {
    db.transaction(() => backfillFirstSeen(db))();
  }
  // Lo que apareció en una cartola bajada antes de las 02:00 es del día anterior (ver seenDayOf en domain/seen.ts).
  db.transaction(() => backfillDayEnd(db))();
  // Amortizaciones de la línea cargadas dos veces por un cambio de redacción del banco (ver matchingDescription en importer.ts).
  db.transaction(() => mergeRenamedLineMoves(db))();
  // BancoEstado: el orden dentro del día según el saldo que da el banco en cada movimiento (ver orderByBankBalance).
  db.transaction(() => orderByBankBalance(db))();
  // Antes de las cuentas por usuario, los usuarios vivían en esta misma base y report_notes los
  // referenciaba: con un usuario de usuarios.db fallaría la clave foránea. SQLite no permite quitarla,
  // así que se rehace la tabla (con sus datos). Las tablas users y sessions viejas quedan sin uso.
  if ((db.prepare('PRAGMA foreign_key_list(report_notes)').all() as unknown[]).length > 0) {
    db.transaction(() => {
      db.exec(`ALTER TABLE report_notes RENAME TO report_notes_old`);
      db.exec(SCHEMA);
      db.exec(`INSERT INTO report_notes (scope, from_date, to_date, text, user_id, updated_at)
               SELECT scope, from_date, to_date, text, user_id, updated_at FROM report_notes_old`);
      db.exec('DROP TABLE report_notes_old');
    })();
  }
}

function seed(db: DB) {
  const count = (db.prepare('SELECT COUNT(*) AS n FROM categories').get() as { n: number }).n;
  if (count > 0) return;
  const insert = db.prepare('INSERT INTO categories (name, color, system_key, sort) VALUES (?, ?, ?, ?)');
  db.transaction(() => DEFAULT_CATEGORIES.forEach(([name, color, key], i) => insert.run(name, color, key, i)))();
}
