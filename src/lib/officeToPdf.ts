import fs from 'fs';
import path from 'path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';

let cachedRegFont: Buffer | null = null;
let cachedBoldFont: Buffer | null = null;

function getOfficeFonts() {
  if (!cachedRegFont) {
    cachedRegFont = fs.readFileSync(path.join(process.cwd(), 'public', 'fonts', 'arial.ttf'));
  }
  if (!cachedBoldFont) {
    cachedBoldFont = fs.readFileSync(path.join(process.cwd(), 'public', 'fonts', 'arialbd.ttf'));
  }
  return { regularFontBytes: cachedRegFont, boldFontBytes: cachedBoldFont };
}

function wrapCellText(text: string, maxChars: number, maxLines = 6): string[] {
  const clean = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [''];
  const lines: string[] = [];
  let rem = clean;
  while (rem.length > 0 && lines.length < maxLines) {
    if (rem.length <= maxChars) {
      lines.push(rem);
      break;
    }
    let cut = rem.lastIndexOf(' ', maxChars);
    if (cut <= 0) cut = maxChars;
    lines.push(rem.slice(0, cut).trim());
    rem = rem.slice(cut).trim();
  }
  return lines.length > 0 ? lines : [''];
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

  const { regularFontBytes, boldFontBytes } = getOfficeFonts();
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  const fReg = await pdfDoc.embedFont(regularFontBytes);
  const fBold = await pdfDoc.embedFont(boldFontBytes);
  const black = rgb(0, 0, 0);

  if (isExcel) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheetName = wb.SheetNames[0];
    const sheet = sheetName ? wb.Sheets[sheetName] : null;
    if (!sheet) {
      throw new Error('Excel workbook has no sheets');
    }

    const rawRows: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }) as any[][];
    const merges: XLSX.Range[] = Array.isArray(sheet['!merges']) ? sheet['!merges'] : [];

    // Find non-empty rows and active column range
    let maxCol = 0;
    let lastNonEmptyRow = -1;
    rawRows.forEach((r, rIdx) => {
      if (!Array.isArray(r)) return;
      r.forEach((c, cIdx) => {
        if (String(c ?? '').trim() !== '') {
          if (cIdx > maxCol) maxCol = cIdx;
          if (rIdx > lastNonEmptyRow) lastNonEmptyRow = rIdx;
        }
      });
    });

    const rowCount = Math.max(1, lastNonEmptyRow + 1);
    const colCount = Math.max(1, maxCol + 1);

    // Map merged cells: top-left cell gets colSpan, covered cells are skipped
    const mergeSpanMap = new Map<string, { colSpan: number; rowSpan: number }>();
    const coveredCells = new Set<string>();
    for (const m of merges) {
      if (m.s.r > lastNonEmptyRow) continue;
      const cSpan = Math.min(m.e.c, maxCol) - m.s.c + 1;
      const rSpan = Math.min(m.e.r, lastNonEmptyRow) - m.s.r + 1;
      if (cSpan > 1 || rSpan > 1) {
        mergeSpanMap.set(`${m.s.r}:${m.s.c}`, { colSpan: Math.max(1, cSpan), rowSpan: Math.max(1, rSpan) });
        for (let r = m.s.r; r <= Math.min(m.e.r, lastNonEmptyRow); r++) {
          for (let c = m.s.c; c <= Math.min(m.e.c, maxCol); c++) {
            if (r !== m.s.r || c !== m.s.c) coveredCells.add(`${r}:${c}`);
          }
        }
      }
    }

    const isLandscape = colCount > 6;
    const pageW = isLandscape ? 841.89 : 595.28;
    const pageH = isLandscape ? 595.28 : 841.89;
    const margin = 24;
    const usableW = pageW - margin * 2;

    // Fit column widths proportionally based on unmerged cell content
    const colWeights = Array.from({ length: colCount }, (_, cIdx) => {
      let maxLen = 3;
      for (let rIdx = 0; rIdx < Math.min(rowCount, 80); rIdx++) {
        if (mergeSpanMap.has(`${rIdx}:${cIdx}`) || coveredCells.has(`${rIdx}:${cIdx}`)) continue;
        const len = String(rawRows[rIdx]?.[cIdx] ?? '').trim().length;
        if (len > maxLen) maxLen = Math.min(28, len);
      }
      return maxLen;
    });
    const totalWeight = colWeights.reduce((s, w) => s + w, 0) || 1;
    const colWidths = colWeights.map((w) => (w / totalWeight) * usableW);

    let page = pdfDoc.addPage([pageW, pageH]);
    let curY = pageH - margin;
    const gridColor = rgb(0.75, 0.78, 0.82);
    const fontSize = colCount > 10 ? 6.2 : colCount > 7 ? 7 : 7.8;
    const lineH = fontSize + 2.4;

    for (let rIdx = 0; rIdx < rowCount; rIdx++) {
      const row = rawRows[rIdx] || [];
      const rowJoined = row.map((c) => String(c ?? '')).join(' ').trim();
      if (!rowJoined) {
        curY -= 6;
        continue;
      }
      const rowLower = rowJoined.toLowerCase();
      const isBoldRow =
        rIdx < 3 ||
        rowLower.includes('итого') ||
        rowLower.includes('всего') ||
        rowLower.includes('счет на оплату') ||
        rowLower.includes('поставщик') ||
        rowLower.includes('покупатель') ||
        rowLower.includes('наименование');

      // Prepare renderable cells in this row
      const cells: { xOffset: number; width: number; lines: string[]; hasContent: boolean }[] = [];
      let xOff = 0;
      for (let cIdx = 0; cIdx < colCount; cIdx++) {
        const w = colWidths[cIdx];
        if (coveredCells.has(`${rIdx}:${cIdx}`)) {
          xOff += w;
          continue;
        }
        const merge = mergeSpanMap.get(`${rIdx}:${cIdx}`);
        let spanW = w;
        if (merge && merge.colSpan > 1) {
          spanW = 0;
          for (let k = 0; k < merge.colSpan && cIdx + k < colCount; k++) {
            spanW += colWidths[cIdx + k];
          }
        }
        const txt = String(row[cIdx] ?? '').trim();
        const maxChars = Math.max(4, Math.floor((spanW - 6) / (fontSize * 0.5)));
        const lines = wrapCellText(txt, maxChars, 5);
        cells.push({ xOffset: xOff, width: spanW, lines, hasContent: txt.length > 0 });
        xOff += w;
      }

      const maxLines = Math.max(1, ...cells.map((c) => c.lines.length));
      const rowH = maxLines * lineH + 5;

      if (curY - rowH < 95) {
        page = pdfDoc.addPage([pageW, pageH]);
        curY = pageH - margin;
      }

      const hasMultipleColsWithData = cells.filter((c) => c.hasContent).length > 1;
      for (const cell of cells) {
        if (hasMultipleColsWithData || cell.hasContent) {
          page.drawRectangle({
            x: margin + cell.xOffset,
            y: curY - rowH,
            width: cell.width,
            height: rowH,
            borderColor: gridColor,
            borderWidth: 0.4,
          });
        }
        cell.lines.forEach((ln, lIdx) => {
          if (!ln) return;
          page.drawText(ln, {
            x: margin + cell.xOffset + 3,
            y: curY - 3 - fontSize - lIdx * lineH,
            size: fontSize,
            font: isBoldRow ? fBold : fReg,
            color: black,
          });
        });
      }

      curY -= rowH;
    }
  } else if (isDocx) {
    const res = await mammoth.extractRawText({ buffer });
    const rawLines = (res.value || '').split(/\r?\n/);
    const pageW = 595.28;
    const pageH = 841.89;
    const margin = 35;
    let page = pdfDoc.addPage([pageW, pageH]);
    let curY = pageH - margin;
    const fontSize = 9;
    const maxChars = 92;

    for (const rawLine of rawLines) {
      const clean = rawLine.trim();
      if (!clean) {
        curY -= 8;
        continue;
      }
      for (const chunk of wrapCellText(clean, maxChars, 30)) {
        if (curY < 105) {
          page = pdfDoc.addPage([pageW, pageH]);
          curY = pageH - margin;
        }
        page.drawText(chunk, { x: margin, y: curY, size: fontSize, font: fReg, color: black });
        curY -= 12.5;
      }
    }
  } else {
    throw new Error(`Unsupported office format: ${extOrMime}`);
  }

  return pdfDoc.save();
}
