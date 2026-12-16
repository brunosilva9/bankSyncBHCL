const clpFormatter = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });

export const clp = (n: number | null | undefined) => (n === null || n === undefined ? '—' : clpFormatter.format(n));

/** Con signo explícito, para variaciones: "+$1.000" / "−$1.000". */
export const clpSigned = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + clpFormatter.format(Math.abs(n));

/** "2026-10-09" -> "vie 09/10/2026" */
export function shortDate(iso: string, withWeekday = false): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const base = `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  if (!withWeekday) return base;
  return `${date.toLocaleDateString('es-CL', { weekday: 'short' }).replace('.', '')} ${base}`;
}

/** "lun 13/10": el día sin el año, para los títulos del detalle día a día. */
export const dayMonth = (day: string) => shortDate(day, true).slice(0, -5);

const CHILE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Santiago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Instante UTC (ISO, o "YYYY-MM-DD HH:MM:SS" de SQLite) en hora de Chile: día YYYY-MM-DD y hora HH:MM. */
export function inChile(utc: string): { day: string; time: string } {
  const p = Object.fromEntries(CHILE.formatToParts(new Date(utc.includes('T') ? utc : `${utc.replace(' ', 'T')}Z`)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** Suma días de calendario a un día YYYY-MM-DD. */
export function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "20/11/2026 02:00", en hora de Chile. */
export function chileDateTime(utc: string): string {
  const { day, time } = inChile(utc);
  return `${shortDate(day)} ${time}`;
}

export const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export interface DateRange {
  from: string;
  to: string;
}

export type PresetKey = 'today' | 'friday' | 'week' | 'month' | 'lastMonth' | 'last30';

/**
 * Los atajos que se muestran: "Hoy" (el que trae el informe al abrirlo) y tres más. "Esta semana" y "Últimos 30
 * días" no van: se pisan con "Desde el viernes" y con "Este mes". `presetRange` sigue entendiendo todas las claves,
 * porque el Diario arranca en los últimos 30 días.
 */
export const PRESETS: Array<{ key: PresetKey; label: string }> = [
  { key: 'today', label: 'Hoy' },
  { key: 'friday', label: 'Desde el viernes' },
  { key: 'month', label: 'Este mes' },
  { key: 'lastMonth', label: 'Mes pasado' },
];

/**
 * Rango para cada atajo. "Hasta" incluye una semana a futuro porque el banco fecha al próximo día
 * hábil lo que se hace en fin de semana o feriado (un traspaso del domingo aparece con fecha del martes).
 * "Hoy" es solo hoy: por fecha real, lo de siempre, ya trae lo que el banco fechó después.
 */
export function presetRange(key: PresetKey, today = new Date()): DateRange {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const ahead = new Date(t);
  ahead.setDate(t.getDate() + 7);
  const to = toIso(ahead);
  switch (key) {
    case 'today':
      return { from: toIso(t), to: toIso(t) };
    case 'friday': {
      const back = (t.getDay() - 5 + 7) % 7; // 0 si hoy es viernes
      const f = new Date(t);
      f.setDate(t.getDate() - back);
      return { from: toIso(f), to };
    }
    case 'week': {
      const back = (t.getDay() + 6) % 7; // lunes
      const f = new Date(t);
      f.setDate(t.getDate() - back);
      return { from: toIso(f), to };
    }
    case 'month':
      return { from: toIso(new Date(t.getFullYear(), t.getMonth(), 1)), to };
    case 'lastMonth':
      return {
        from: toIso(new Date(t.getFullYear(), t.getMonth() - 1, 1)),
        to: toIso(new Date(t.getFullYear(), t.getMonth(), 0)),
      };
    case 'last30': {
      const f = new Date(t);
      f.setDate(t.getDate() - 30);
      return { from: toIso(f), to };
    }
  }
}
