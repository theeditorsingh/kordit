import type { Board } from '@/types';
import { exportBoardCsv, exportBoardJson } from './importExport';

/** Saves text as a file in the browser */
export function downloadText(fileName: string, text: string, mimeType: string) {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileBase(board: Board) {
  const day = new Date().toISOString().slice(0, 10);
  return `${board.slug || board.title.replace(/[^\w-]+/g, '-').toLowerCase()}-${day}`;
}

export function downloadBoardJson(board: Board) {
  downloadText(`${fileBase(board)}.json`, exportBoardJson(board), 'application/json');
}

export function downloadBoardCsv(board: Board) {
  // BOM so Excel reads the file as UTF-8
  downloadText(`${fileBase(board)}.csv`, '﻿' + exportBoardCsv(board), 'text/csv');
}
