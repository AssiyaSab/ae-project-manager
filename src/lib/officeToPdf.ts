import fs from 'fs';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\r?\n/g, '<br/>');
}

function getLocalChromePath(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function launchBrowser() {
  const localPath = getLocalChromePath();
  if (process.platform === 'win32' || process.platform === 'darwin') {
    if (!localPath) {
      throw new Error('Local Chrome/Edge executable not found for office-to-PDF conversion');
    }
    return puppeteer.launch({
      executablePath: localPath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  }

  const executablePath = (await chromium.executablePath()) || localPath;
  if (!executablePath) {
    throw new Error('Chromium executable not found for office-to-PDF conversion');
  }
  return puppeteer.launch({
    args: chromium.args,
    defaultViewport: { width: 1240, height: 1754 },
    executablePath,
    headless: true,
  });
}

function excelToHtml(buffer: Buffer): string {
  const wb = XLSX.read(buffer, { type: 'buffer', cellStyles: true });
  const sheetName = wb.SheetNames[0];
  const sheet = sheetName ? wb.Sheets[sheetName] : null;
  if (!sheet) {
    throw new Error('Excel workbook has no sheets');
  }

  const refRange = sheet['!ref']
    ? XLSX.utils.decode_range(sheet['!ref'])
    : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  const merges: XLSX.Range[] = Array.isArray(sheet['!merges']) ? sheet['!merges'] : [];

  let maxRow = 0;
  let maxCol = 0;
  for (let r = refRange.s.r; r <= refRange.e.r; r++) {
    for (let c = refRange.s.c; c <= refRange.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[addr];
      const val = cell ? String(XLSX.utils.format_cell(cell) ?? cell.v ?? '').trim() : '';
      if (val !== '') {
        if (r > maxRow) maxRow = r;
        if (c > maxCol) maxCol = c;
      }
    }
  }
  for (const m of merges) {
    if (m.s.r <= maxRow) {
      if (m.e.c > maxCol) maxCol = Math.min(m.e.c, refRange.e.c);
    }
  }

  const rowCount = Math.max(1, maxRow + 1);
  const colCount = Math.max(1, maxCol + 1);

  // Proportional column widths from !cols
  const colsMeta: XLSX.ColInfo[] = Array.isArray(sheet['!cols']) ? sheet['!cols'] : [];
  const colWidthsPx: number[] = Array.from({ length: colCount }, (_, c) => {
    const meta = colsMeta[c];
    if (meta?.wpx && meta.wpx > 0) return meta.wpx;
    if (meta?.wch && meta.wch > 0) return Math.max(10, Math.round(meta.wch * 7.5));
    if (meta?.width && meta.width > 0) return Math.max(10, Math.round(meta.width * 7.5));
    return 64;
  });
  const totalWidthPx = colWidthsPx.reduce((s, w) => s + w, 0) || 718;

  // Map merged cells
  const mergeSpanMap = new Map<string, { colSpan: number; rowSpan: number }>();
  const coveredCells = new Set<string>();
  for (const m of merges) {
    if (m.s.r > maxRow || m.s.c > maxCol) continue;
    const endR = Math.min(m.e.r, maxRow);
    const endC = Math.min(m.e.c, maxCol);
    const colSpan = endC - m.s.c + 1;
    const rowSpan = endR - m.s.r + 1;
    if (colSpan > 1 || rowSpan > 1) {
      mergeSpanMap.set(`${m.s.r}:${m.s.c}`, { colSpan, rowSpan });
      for (let r = m.s.r; r <= endR; r++) {
        for (let c = m.s.c; c <= endC; c++) {
          if (r !== m.s.r || c !== m.s.c) {
            coveredCells.add(`${r}:${c}`);
          }
        }
      }
    }
  }

  const colGroupHtml = colWidthsPx
    .map((w) => `<col style="width: ${((w / totalWidthPx) * 100).toFixed(4)}%;" />`)
    .join('');

  const rowsHtml: string[] = [];
  for (let r = 0; r < rowCount; r++) {
    // Count visible non-empty cells in row to decide fallback grid borders
    let nonEmptyInRow = 0;
    for (let c = 0; c < colCount; c++) {
      if (coveredCells.has(`${r}:${c}`)) continue;
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell && String(XLSX.utils.format_cell(cell) ?? cell.v ?? '').trim() !== '') {
        nonEmptyInRow++;
      }
    }

    const rowCellsHtml: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const key = `${r}:${c}`;
      if (coveredCells.has(key)) continue;

      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      const text = cell ? String(XLSX.utils.format_cell(cell) ?? cell.v ?? '').trim() : '';
      const span = mergeSpanMap.get(key);
      const colSpanAttr = span && span.colSpan > 1 ? ` colspan="${span.colSpan}"` : '';
      const rowSpanAttr = span && span.rowSpan > 1 ? ` rowspan="${span.rowSpan}"` : '';

      const styleObj = (cell as any)?.s;
      const borderObj = styleObj?.border;
      const hasExplicitBorder =
        borderObj &&
        (borderObj.top || borderObj.bottom || borderObj.left || borderObj.right);

      const styles: string[] = [];
      if (hasExplicitBorder) {
        if (borderObj.top) styles.push('border-top: 1px solid #000');
        if (borderObj.bottom) styles.push('border-bottom: 1px solid #000');
        if (borderObj.left) styles.push('border-left: 1px solid #000');
        if (borderObj.right) styles.push('border-right: 1px solid #000');
      } else if (nonEmptyInRow >= 2 || (text !== '' && span && span.colSpan < colCount * 0.7)) {
        styles.push('border: 1px solid #000');
      }

      if (styleObj?.font?.bold) {
        styles.push('font-weight: 700');
      }
      const hAlign = styleObj?.alignment?.horizontal;
      if (hAlign === 'center' || hAlign === 'right' || hAlign === 'left') {
        styles.push(`text-align: ${hAlign}`);
      } else if (cell?.t === 'n') {
        styles.push('text-align: right');
      }

      const styleAttr = styles.length > 0 ? ` style="${styles.join('; ')}"` : '';
      const content = text ? escapeHtml(text) : '&nbsp;';
      rowCellsHtml.push(`<td${colSpanAttr}${rowSpanAttr}${styleAttr}>${content}</td>`);
    }

    const rowHeight = nonEmptyInRow === 0 ? ' style="height: 8px;"' : '';
    rowsHtml.push(`<tr${rowHeight}>${rowCellsHtml.join('')}</tr>`);
  }

  // Fit-to-width font scaling for wide 1C sheets
  const fitFontPx = Math.max(7.5, Math.min(10.5, (720 / totalWidthPx) * 10.5));

  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<style>
  @page {
    size: A4 portrait;
    margin: 10mm 10mm 15mm 10mm;
  }
  * {
    box-sizing: border-box;
  }
  body {
    margin: 0;
    padding: 0;
    font-family: Arial, Helvetica, sans-serif;
    font-size: ${fitFontPx.toFixed(2)}px;
    line-height: 1.25;
    color: #000;
    background: #fff;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }
  td {
    padding: 2px 3px;
    vertical-align: middle;
    white-space: normal;
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  tr {
    page-break-inside: avoid;
  }
</style>
</head>
<body>
  <table>
    <colgroup>${colGroupHtml}</colgroup>
    <tbody>${rowsHtml.join('')}</tbody>
  </table>
</body>
</html>`;
}

async function docxToHtml(buffer: Buffer): Promise<string> {
  const result = await mammoth.convertToHtml({ buffer });
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<style>
  @page {
    size: A4 portrait;
    margin: 10mm 10mm 15mm 10mm;
  }
  * {
    box-sizing: border-box;
  }
  body {
    margin: 0;
    padding: 0;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 10.5px;
    line-height: 1.35;
    color: #000;
    background: #fff;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 6px 0;
  }
  td, th {
    border: 1px solid #000;
    padding: 4px 6px;
    vertical-align: top;
    white-space: normal;
    word-break: break-word;
  }
  p {
    margin: 4px 0;
  }
</style>
</head>
<body>
  ${result.value || ''}
</body>
</html>`;
}

export async function officeToPdf(
  buffer: Buffer,
  extOrMime: string
): Promise<Uint8Array> {
  const lower = extOrMime.toLowerCase();
  const isExcel =
    lower.includes('spreadsheet') ||
    lower.includes('excel') ||
    lower.includes('.xls');
  const isDocx =
    lower.includes('wordprocessingml') ||
    lower.includes('msword') ||
    lower.includes('.doc');

  if (!isExcel && !isDocx) {
    throw new Error(`Unsupported office format: ${extOrMime}`);
  }

  const html = isExcel ? excelToHtml(buffer) : await docxToHtml(buffer);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      margin: {
        top: '10mm',
        right: '10mm',
        bottom: '15mm',
        left: '10mm',
      },
    });
    return new Uint8Array(pdfBuffer);
  } finally {
    await browser.close();
  }
}
