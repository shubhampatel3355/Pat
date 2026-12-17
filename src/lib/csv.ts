/**
 * CSV both ways. Writing: UTF-8 with the byte-order mark Excel needs to read ₹ and accents, CRLF line ends, and
 * formula-proof cells. Reading: RFC 4180 quoting, separated by commas, semicolons or tabs (Excel saves CSV with
 * whichever the computer's region uses).
 */

/** One CSV cell: quoted, and text that a spreadsheet would run as a formula starts with an apostrophe. */
export function csvCell(value: string | number): string {
  let v = String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return `"${v.replace(/"/g, '""')}"`;
}

/** A UTF-8 CSV (with the byte-order mark Excel needs to read ₹ and accents), CRLF line ends. */
export function toCsv(rows: (string | number)[][]): string {
  return `﻿${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}`;
}

/** The separator: whichever of comma, semicolon or tab appears most often in the first line (outside quotes). */
function separatorOf(text: string): string {
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && c in counts) counts[c]!++;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]!;
  return n ? best : ",";
}

/** Rows of cells from CSV text. Quoted cells may hold separators, line breaks and doubled quotes (""). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const sep = separatorOf(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
