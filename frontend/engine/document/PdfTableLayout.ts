export type PositionedTextFragment = {
  text: string;
  x: number;
  y: number;
  width: number;
};

export type DetectedTable = {
  columnStarts: number[];
  rows: string[][];
};

const ROW_TOLERANCE = 3;
const COLUMN_TOLERANCE = 8;
const MIN_ROWS = 3;
const MIN_COLUMNS = 2;

/**
 * Conservatively detects simple text tables from repeated horizontal
 * alignments. It deliberately rejects layouts without at least three
 * aligned rows so paragraph indents and headings are not promoted to tables.
 */
export function detectSimpleTextTable(
  fragments: PositionedTextFragment[],
  pageWidth: number,
): DetectedTable | null {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || fragments.length < MIN_ROWS * MIN_COLUMNS) {
    return null;
  }

  const valid = fragments.filter((item) =>
    typeof item.text === "string" &&
    item.text.trim().length > 0 &&
    Number.isFinite(item.x) &&
    Number.isFinite(item.y) &&
    Number.isFinite(item.width) &&
    item.x >= 0 &&
    item.x < pageWidth &&
    item.width >= 0,
  );
  if (valid.length < MIN_ROWS * MIN_COLUMNS) return null;

  const sorted = [...valid].sort((a, b) => a.y - b.y || a.x - b.x);
  const groupedRows: PositionedTextFragment[][] = [];
  for (const item of sorted) {
    const row = groupedRows.find((candidate) =>
      Math.abs(candidate[0].y - item.y) <= ROW_TOLERANCE,
    );
    if (row) row.push(item);
    else groupedRows.push([item]);
  }

  const rows = groupedRows
    .filter((row) => row.length >= MIN_COLUMNS)
    .map((row) => row.sort((a, b) => a.x - b.x));
  if (rows.length < MIN_ROWS) return null;

  // Candidate columns are x-start positions repeated across multiple rows.
  const anchors: number[] = [];
  for (const row of rows) {
    for (const item of row) {
      if (!anchors.some((anchor) => Math.abs(anchor - item.x) <= COLUMN_TOLERANCE)) {
        anchors.push(item.x);
      }
    }
  }
  anchors.sort((a, b) => a - b);

  const repeatedAnchors = anchors.filter((anchor) =>
    rows.filter((row) => row.some((item) => Math.abs(item.x - anchor) <= COLUMN_TOLERANCE)).length >= MIN_ROWS,
  );
  if (repeatedAnchors.length < MIN_COLUMNS) return null;

  const tableRows: string[][] = [];
  for (const row of rows) {
    const cells = repeatedAnchors.map(() => "");
    for (const item of row) {
      let column = -1;
      let distance = Number.POSITIVE_INFINITY;
      repeatedAnchors.forEach((anchor, index) => {
        const delta = Math.abs(item.x - anchor);
        if (delta <= COLUMN_TOLERANCE && delta < distance) {
          distance = delta;
          column = index;
        }
      });
      if (column >= 0) {
        cells[column] = [cells[column], item.text.trim()].filter(Boolean).join(" ");
      }
    }
    if (cells.filter(Boolean).length >= MIN_COLUMNS) tableRows.push(cells);
  }

  if (tableRows.length < MIN_ROWS) return null;
  return { columnStarts: repeatedAnchors, rows: tableRows };
}
