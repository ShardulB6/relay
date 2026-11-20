import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";

/** Resizable columns for the tables in rendered markdown. */

export const MIN_COLUMN_WIDTH = 40;
/** How far an arrow key moves a column edge, in pixels. */
const KEY_STEP = 16;

const RESIZER = "column-resizer";

/**
 * Wrap each table in a box that scrolls sideways on its own, and put a resize handle on the right
 * edge of each header cell. Runs on sanitized HTML: the handles are Relay's own markup.
 */
export function prepareTables(root: DocumentFragment): void {
  for (const table of root.querySelectorAll("table")) {
    const scroller = root.ownerDocument.createElement("div");
    scroller.className = "table-scroll";
    table.replaceWith(scroller);
    scroller.append(table);
    const header = table.rows[0];
    // Columns are sized from the first row, so a cell spanning several columns, or columns the
    // table already describes, would leave them ambiguous.
    if (!header || table.querySelector("col, colgroup")) continue;
    if ([...header.cells].some((cell) => cell.colSpan > 1)) continue;
    for (const cell of header.cells) {
      const handle = root.ownerDocument.createElement("span");
      handle.className = RESIZER;
      handle.tabIndex = 0;
      handle.setAttribute("role", "separator");
      handle.setAttribute("aria-orientation", "vertical");
      handle.setAttribute("aria-label", "Resize column (double-click to reset)");
      cell.append(handle);
    }
  }
}

/** A column's new width after its edge moved by `delta` pixels. */
export function resizedWidth(width: number, delta: number): number {
  return Math.max(MIN_COLUMN_WIDTH, Math.round(width + delta));
}

/** The columns of tables that have been resized, whose widths are now fixed. */
const fixed = new WeakMap<HTMLTableElement, HTMLTableColElement[]>();

/** The handle an event happened on, with its table and column. */
function target(event: { target: EventTarget }) {
  const handle = event.target instanceof Element ? event.target.closest(`.${RESIZER}`) : null;
  const cell = handle?.parentElement;
  const table = cell?.closest("table");
  if (!(handle instanceof HTMLElement) || !(cell instanceof HTMLTableCellElement) || !table) {
    return undefined;
  }
  return { handle, table, column: cell.cellIndex };
}

/**
 * The table's columns, fixed at their current widths. Until then the browser sizes them to their
 * content, which would undo a resize.
 */
function columns(table: HTMLTableElement): HTMLTableColElement[] {
  let cols = fixed.get(table);
  if (cols) return cols;
  const widths = [...table.rows[0]!.cells].map((cell) => cell.getBoundingClientRect().width);
  const group = table.ownerDocument.createElement("colgroup");
  cols = widths.map((width) => {
    const col = table.ownerDocument.createElement("col");
    col.style.width = `${width}px`;
    return group.appendChild(col);
  });
  table.prepend(group);
  table.style.tableLayout = "fixed";
  fixed.set(table, cols);
  fitTable(table, cols);
  return cols;
}

function widthOf(col: HTMLTableColElement): number {
  return Number.parseFloat(col.style.width);
}

/** A fixed table is exactly as wide as its columns, so it can be narrower than the panel. */
function fitTable(table: HTMLTableElement, cols: HTMLTableColElement[]): void {
  table.style.width = `${cols.reduce((sum, col) => sum + widthOf(col), 0)}px`;
}

function resize(table: HTMLTableElement, column: number, width: number): void {
  const cols = columns(table);
  cols[column]!.style.width = `${width}px`;
  fitTable(table, cols);
}

/** Back to the widths the browser picks from the content. */
function reset(table: HTMLTableElement): void {
  const cols = fixed.get(table);
  if (!cols) return;
  cols[0]?.parentElement?.remove();
  table.style.removeProperty("table-layout");
  table.style.removeProperty("width");
  fixed.delete(table);
}

/**
 * Handlers for the element holding rendered markdown. Its HTML is set directly, so its handles
 * are reached through the events that bubble up from them.
 */
export const columnResizing = {
  onPointerDown(event: PointerEvent) {
    const found = target(event);
    if (!found || event.button !== 0) return;
    const { handle, table, column } = found;
    handle.focus();
    const start = widthOf(columns(table)[column]!);
    const startX = event.clientX;
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    const move = (moved: globalThis.PointerEvent) =>
      resize(table, column, resizedWidth(start, moved.clientX - startX));
    const end = () => {
      handle.classList.remove("dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", end);
  },
  // No text selection while dragging. Preventing this, rather than the pointerdown, keeps the
  // mouse events Chrome counts a double-click from.
  onMouseDown(event: MouseEvent) {
    if (target(event)) event.preventDefault();
  },
  onDoubleClick(event: MouseEvent) {
    const found = target(event);
    if (found) reset(found.table);
  },
  onKeyDown(event: KeyboardEvent) {
    const found = target(event);
    const step = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP }[event.key];
    if (!found || step === undefined) return;
    event.preventDefault();
    const { table, column } = found;
    resize(table, column, resizedWidth(widthOf(columns(table)[column]!), step));
  },
};
