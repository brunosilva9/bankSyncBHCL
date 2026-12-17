import type { Category, DateMode, Movement } from './api';
import { movedFrom, weekdayDay } from './seen';

// Piezas comunes de las fotos que se copian para pegarlas en un chat o un correo: la tarjeta en blanco con su título,
// el ancho de un texto y el corte con "…", y lo que comparten sus filas. Se dibujan como SVG (igual que la imagen del
// gráfico, chartImage.ts) y siempre en colores claros, aunque la app esté en tema oscuro: la imagen se ve igual donde
// se pegue. Las usan ledgerImage.ts (el detalle día a día) y movementsImage.ts (la lista de Movimientos).

const NS = 'http://www.w3.org/2000/svg';
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
export const INK = '#1c2430';
export const MUTED = '#677387';
export const BORDER = '#e1e5eb';
export const POS = '#15803d';
export const NEG = '#b91c1c';
const BAND = '#eef4ff';
export const WARN = '#fff7e6';

/** La categoría de uno o varios movimientos (una nómina): su nombre y el color de su punto. */
export const categoryOf = (items: Movement[], categories: Category[]) => {
  if (new Set(items.map((m) => m.category_id)).size > 1) return { name: '(varias)', color: MUTED };
  const c = categories.find((x) => x.id === items[0].category_id);
  return c ? { name: c.name, color: c.color } : null;
};

/** Lo que el banco fechó después: por fecha real, su fecha del banco; por la del banco, cuándo apareció. */
export const movedNote = (items: Movement[], dates: DateMode) => {
  const real = movedFrom(items[0]);
  if (!real || new Set(items.map((m) => `${movedFrom(m)}|${m.date}`)).size !== 1) return null;
  return dates === 'real' ? `banco: ${weekdayDay(items[0].date)}` : `↶ ${weekdayDay(real)}`;
};

/** Ancho de un texto en pantalla; sin canvas (en los tests) se estima. */
export type Measure = (text: string, size: number, weight?: number) => number;
let canvas: CanvasRenderingContext2D | null | undefined;
export const measureText: Measure = (text, size, weight = 400) => {
  if (canvas === undefined) canvas = document.createElement('canvas').getContext('2d');
  if (!canvas) return text.length * size * 0.55;
  canvas.font = `${weight} ${size}px ${FONT}`;
  return canvas.measureText(text).width;
};

/** El texto que cabe en `width`, cortado con "…" si no cabe entero. */
export const fit = (text: string, width: number, size: number, measure: Measure, weight?: number) => {
  if (measure(text, size, weight) <= width) return text;
  let cut = text;
  while (cut.length > 1 && measure(`${cut}…`, size, weight) > width) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
};

export type Attrs = Record<string, string | number>;
export const PAD = 20;
export const ROW = 26;
/** Donde arranca la tabla, bajo el título y el subtítulo. */
export const HEAD_TOP = 74;
export const LABEL: Attrs = { 'font-size': 11, 'font-weight': 600, fill: MUTED };
export const BOLD: Attrs = { 'font-weight': 700 };
export const baseline = (top: number) => top + 17;

/** Una tarjeta en blanco con su título, y lo necesario para dibujar filas en ella. */
export function card(width: number, height: number, title: string, subtitle: string) {
  const el = (tag: string, attrs: Attrs, content?: string) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const root = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'font-family': FONT });
  const add = (...nodes: Element[]) => root.append(...nodes);
  const text = (value: string, at: number, y: number, attrs: Attrs = {}) => el('text', { x: at, y, 'font-size': 13, fill: INK, ...attrs }, value);
  const right = (value: string, at: number, y: number, attrs: Attrs = {}) => text(value, at - 6, y, { 'text-anchor': 'end', ...attrs });
  const rule = (y: number, stroke = BORDER) => el('line', { x1: PAD, x2: width - PAD, y1: y, y2: y, stroke, 'stroke-width': 1 });
  // Los títulos de las columnas van sobre una franja, como en la pantalla.
  const band = () => add(el('rect', { x: PAD, y: HEAD_TOP, width: width - PAD * 2, height: ROW, rx: 6, fill: BAND }));
  add(el('rect', { width, height, rx: 12, fill: '#ffffff', stroke: BORDER }));
  add(text(title, PAD, PAD + 16, { 'font-size': 17, 'font-weight': 600 }));
  add(text(subtitle, PAD, PAD + 36, { 'font-size': 12, fill: MUTED }));
  return { el, add, text, right, rule, band, svg: () => new XMLSerializer().serializeToString(root) };
}
