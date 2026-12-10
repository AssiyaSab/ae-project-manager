'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useReactToPrint } from 'react-to-print';
import { PRINT_PAGE_STYLE } from '@/lib/printStyles';
import { stampImageBlob, stampPdfBytes } from '@/lib/stampInvoice';
import { InlineClockSpinner } from '@/components/DbLoadingIndicator';

export function formatTelegramOrFileUrl(url?: string | null): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('/api/') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:')
  ) {
    return trimmed;
  }
  return `/api/files/telegram/${encodeURIComponent(trimmed)}`;
}

function inferMimeFromUrl(url: string): string {
  const clean = url.split('?')[0].toLowerCase();
  if (
    clean.endsWith('.pdf') ||
    clean.includes('.pdf') ||
    clean.includes('/request-pdf/') ||
    clean.includes('/invoice-stamped/')
  ) {
    return 'application/pdf';
  }
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(clean)) return 'image/*';
  return 'application/octet-stream';
}

function sniffMimeFromBytes(buf: ArrayBuffer, fallbackMime: string, url: string): string {
  const bytes = new Uint8Array(buf.slice(0, 16));
  // %PDF-
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return 'application/pdf';
  }
  // PNG
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  // JPEG
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // WEBP (RIFF....WEBP)
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (fallbackMime && fallbackMime !== 'application/octet-stream' && fallbackMime !== 'binary/octet-stream') {
    return fallbackMime;
  }
  return inferMimeFromUrl(url);
}

function extractGoogleDrivePreviewUrl(url: string): string | null {
  const m = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (m?.[1]) {
    return `https://drive.google.com/file/d/${m[1]}/preview`;
  }
  return null;
}

export interface ApprovalStampInfo {
  approvedBy: string;
  date?: string;
  projectName?: string;
  poaEmployeeName?: string | null;
  poaDeliveryMethod?: string | null;
  supplierEdoAddress?: string | null;
}

export interface DirectorPreviewAction {
  approveLabel?: string;
  rejectLabel?: string;
  onApprove: () => Promise<boolean | void> | boolean | void;
  onReject?: () => Promise<boolean | void> | boolean | void;
}

export interface PreviewFileData {
  url: string;
  title: string;
  subtitle?: string;
  approvalStamp?: ApprovalStampInfo | null;
  downloadUrl?: string;
  fallbackUrl?: string;
  directorAction?: DirectorPreviewAction | null;
}

interface FilePreviewModalProps {
  file: PreviewFileData | null;
  onClose: () => void;
}

export default function FilePreviewModal({ file, onClose }: FilePreviewModalProps) {
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [mimeType, setMimeType] = useState<string>('');
  const [embeddedStampApplied, setEmbeddedStampApplied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [useGoogleViewer, setUseGoogleViewer] = useState(false);
  const [actionBusy, setActionBusy] = useState<'APPROVE' | 'REJECT' | null>(null);
  const printAreaRef = useRef<HTMLDivElement>(null);
  const pdfIframeRef = useRef<HTMLIFrameElement>(null);
  const historyPushedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const handleClose = () => {
    if (actionBusy) return;
    if (historyPushedRef.current && typeof window !== 'undefined') {
      historyPushedRef.current = false;
      onCloseRef.current();
      try {
        if (window.history.state?.filePreviewModal) {
          window.history.back();
        }
      } catch {
        // Ignore history back errors
      }
    } else {
      onCloseRef.current();
    }
  };

  const forceCloseAfterAction = () => {
    if (historyPushedRef.current && typeof window !== 'undefined') {
      historyPushedRef.current = false;
      try {
        if (window.history.state?.filePreviewModal) {
          window.history.back();
        }
      } catch {
        // Ignore history back errors
      }
    }
    onCloseRef.current();
  };

  useEffect(() => {
    if (!file || typeof window === 'undefined') return;
    setUseGoogleViewer(false);
    setActionBusy(null);
    if (!historyPushedRef.current) {
      window.history.pushState({ filePreviewModal: true }, '');
      historyPushedRef.current = true;
    }

    const handlePopState = () => {
      if (historyPushedRef.current) {
        historyPushedRef.current = false;
        onCloseRef.current();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(file)]);

  const handlePrintWithStamp = useReactToPrint({
    contentRef: printAreaRef,
    documentTitle: file?.title || 'Document',
    pageStyle: PRINT_PAGE_STYLE,
  });

  useEffect(() => {
    if (!file) {
      historyPushedRef.current = false;
      return;
    }
    let active = true;
    let createdObjectUrl = '';

    const load = async () => {
      const normalized = formatTelegramOrFileUrl(file.url);
      setEmbeddedStampApplied(false);
      setError('');

      // Google Drive direct embed preview
      const gdrivePreview = extractGoogleDrivePreviewUrl(normalized);
      if (gdrivePreview && !file.approvalStamp) {
        setBlobUrl(gdrivePreview);
        setMimeType('application/pdf');
        return;
      }

      // Direct external / Vercel Blob CDN URL without stamp -> load directly via Edge CDN (no fetch/proxy)
      if (!file.approvalStamp && (normalized.startsWith('https://') || normalized.startsWith('http://'))) {
        const inferred = inferMimeFromUrl(normalized);
        if (inferred !== 'application/octet-stream') {
          setBlobUrl(normalized);
          setMimeType(inferred);
          return;
        }
      }

      if (!file.approvalStamp && normalized.startsWith('data:')) {
        setBlobUrl(normalized);
        const m = normalized.match(/^data:([^;]+);/);
        setMimeType(m ? m[1] : 'application/octet-stream');
        return;
      }

      setLoading(true);
      try {
        const isInternalApi = normalized.startsWith('/api/');
        const pass = typeof window !== 'undefined' ? localStorage.getItem('ae_admin_password') || '' : '';
        const login = typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : '';

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 25000);
        const res = await fetch(
          normalized,
          isInternalApi
            ? {
                signal: controller.signal,
                headers: {
                  'x-admin-password': pass,
                  'x-auth-password': pass,
                  'x-auth-login': login,
                },
              }
            : { signal: controller.signal }
        );
        clearTimeout(timeoutId);
        if (!res.ok) {
          throw new Error('Не удалось загрузить файл');
        }
        const rawBuf = await res.arrayBuffer();
        let finalMime = sniffMimeFromBytes(rawBuf, res.headers.get('content-type') || '', normalized);
        let blob: Blob = new Blob([rawBuf], { type: finalMime });

        const isAlreadyServerStamped = normalized.includes('/api/purchases/invoice-stamped/');
        if (isAlreadyServerStamped) {
          if (active) setEmbeddedStampApplied(true);
        } else if (file.approvalStamp) {
          try {
            if (finalMime.includes('pdf')) {
              blob = await stampPdfBytes(rawBuf, file.approvalStamp);
              finalMime = 'application/pdf';
              if (active) setEmbeddedStampApplied(true);
            } else if (finalMime.startsWith('image/')) {
              blob = await stampImageBlob(blob, file.approvalStamp);
              finalMime = 'image/png';
              if (active) setEmbeddedStampApplied(true);
            }
          } catch (stampErr) {
            console.warn('Could not embed stamp directly into file:', stampErr);
          }
        }

        if (!active) return;
        createdObjectUrl = URL.createObjectURL(blob);
        setBlobUrl(createdObjectUrl);
        setMimeType(finalMime);
      } catch (err: any) {
        const fb = file.fallbackUrl ? formatTelegramOrFileUrl(file.fallbackUrl) : '';
        if (active && fb && (fb.startsWith('http://') || fb.startsWith('https://') || fb.startsWith('data:'))) {
          setBlobUrl(fb);
          setMimeType(inferMimeFromUrl(fb));
        } else if (active && (normalized.startsWith('http://') || normalized.startsWith('https://'))) {
          setBlobUrl(normalized);
          setMimeType(inferMimeFromUrl(normalized));
        } else if (active) {
          setError(err?.message || 'Ошибка загрузки файла');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    load();
    return () => {
      active = false;
      if (createdObjectUrl) URL.revokeObjectURL(createdObjectUrl);
    };
  }, [file?.url, file?.fallbackUrl, Boolean(file?.approvalStamp)]);

  if (!file) return null;

  const isPdf = mimeType.includes('pdf');
  const isImage = mimeType.startsWith('image/');
  const openOriginalUrl =
    isPdf || isImage
      ? file.downloadUrl || blobUrl || formatTelegramOrFileUrl(file.url)
      : file.fallbackUrl
        ? formatTelegramOrFileUrl(file.fallbackUrl)
        : file.downloadUrl || blobUrl || formatTelegramOrFileUrl(file.url);

  const handleRunDirectorApprove = async () => {
    if (!file.directorAction || actionBusy) return;
    setActionBusy('APPROVE');
    try {
      const ok = await file.directorAction.onApprove();
      if (ok !== false) {
        forceCloseAfterAction();
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handleRunDirectorReject = async () => {
    if (!file.directorAction?.onReject || actionBusy) return;
    setActionBusy('REJECT');
    try {
      const ok = await file.directorAction.onReject();
      if (ok !== false) {
        forceCloseAfterAction();
      }
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[1200] flex flex-col bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Верхняя шапка со сводкой по заявке и кнопками оригинала / печати */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2.5 px-3 sm:px-5 py-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shadow-xs">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={handleClose}
            disabled={Boolean(actionBusy)}
            className="inline-flex items-center justify-center h-9 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 text-xs sm:text-sm font-semibold whitespace-nowrap cursor-pointer"
          >
            ← Назад
          </button>
          <div className="min-w-0 flex-1">
            <h3 className="m-0 text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
              {file.title}
            </h3>
            {file.subtitle && (
              <div className="text-[11px] sm:text-xs font-medium text-slate-600 dark:text-slate-300 truncate mt-0.5">
                {file.subtitle}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap shrink-0">
          {blobUrl && (isPdf || isImage) && (
            <button
              type="button"
              onClick={() => {
                if (isPdf) {
                  try {
                    const win = pdfIframeRef.current?.contentWindow;
                    if (win) {
                      win.focus();
                      win.print();
                      return;
                    }
                  } catch {
                    // Cross-origin fallback
                  }
                  window.open(openOriginalUrl, '_blank', 'noopener,noreferrer');
                } else {
                  handlePrintWithStamp();
                }
              }}
              className="inline-flex items-center justify-center h-9 px-3 rounded-xl bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
              title="Распечатать документ"
            >
              🖨️ <span className="hidden sm:inline ml-1">Печать</span>
            </button>
          )}

          {isPdf && file.url.startsWith('http') && (
            <button
              type="button"
              onClick={() => setUseGoogleViewer((v) => !v)}
              className="inline-flex items-center justify-center h-9 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
              title="Переключить встроенный просмотр PDF (полезно на некоторых смартфонах)"
            >
              {useGoogleViewer ? '📄 Встроенный PDF' : '📱 Режим PDF'}
            </button>
          )}

          {openOriginalUrl && (
            <a
              href={openOriginalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center h-9 px-3 rounded-xl bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 text-xs font-semibold no-underline"
              title="Открыть оригинал в новой вкладке или скачать"
            >
              ↗ <span className="ml-1">Открыть / Скачать</span>
            </a>
          )}

          <button
            type="button"
            onClick={handleClose}
            disabled={Boolean(actionBusy)}
            className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 text-sm font-bold cursor-pointer"
            title="Закрыть просмотр"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Рабочая область документа */}
      <div className="flex-1 overflow-auto flex flex-col items-center p-2 sm:p-4 bg-slate-200/70 dark:bg-slate-950">
        {loading && (
          <div className="mt-12 inline-flex items-center gap-2 px-4 py-3 rounded-2xl bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-800 shadow-sm text-sm font-semibold">
            <InlineClockSpinner /> Подождите, загружаем документ...
          </div>
        )}
        {error && (
          <div className="mt-12 px-4 py-3 rounded-2xl bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 text-sm font-semibold">
            ⚠️ {error}
          </div>
        )}
        {!loading && !error && blobUrl && (
          <div
            ref={printAreaRef}
            className="w-full max-w-[1040px] flex-1 flex flex-col items-center justify-start"
          >
            {isPdf && (
              <iframe
                ref={pdfIframeRef}
                src={
                  useGoogleViewer && file.url.startsWith('http')
                    ? `https://docs.google.com/gview?embedded=true&url=${encodeURIComponent(file.url)}`
                    : blobUrl
                }
                className="w-full flex-1 min-h-[65dvh] rounded-xl border border-slate-300 dark:border-slate-800 bg-white shadow-sm"
                title={file.title}
              />
            )}
            {isImage && (
              <img
                src={blobUrl}
                alt={file.title}
                className="max-w-full max-h-[76dvh] object-contain rounded-xl border border-slate-300 dark:border-slate-800 bg-white shadow-sm"
              />
            )}
            {!isPdf && !isImage && (() => {
              const directUrl = file.fallbackUrl
                ? formatTelegramOrFileUrl(file.fallbackUrl)
                : formatTelegramOrFileUrl(file.url);
              const isOfficeDoc =
                directUrl.startsWith('http') && /\.(docx?|xlsx?|pptx?)(\?|$)/i.test(directUrl);
              if (isOfficeDoc) {
                return (
                  <iframe
                    src={`https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(directUrl)}`}
                    className="w-full flex-1 min-h-[65dvh] rounded-xl border border-slate-300 dark:border-slate-800 bg-white shadow-sm"
                    title={file.title}
                  />
                );
              }
              return (
                <div className="text-center mt-12 p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 max-w-md">
                  <p className="text-sm text-slate-700 dark:text-slate-300 mb-4">
                    Предпросмотр для этого формата файла недоступен в браузере.
                  </p>
                  <a
                    href={directUrl || blobUrl}
                    download
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center min-h-[42px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold no-underline"
                  >
                    📥 Скачать файл
                  </a>
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Нижняя панель действий (Закрыть + Утвердить / Отклонить для Директора) */}
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2.5 px-3 sm:px-5 py-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-sm">
        <button
          type="button"
          onClick={handleClose}
          disabled={Boolean(actionBusy)}
          className="inline-flex items-center justify-center min-h-[42px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600 text-xs sm:text-sm font-semibold cursor-pointer disabled:opacity-50"
        >
          Закрыть
        </button>

        {file.directorAction && (
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            {file.directorAction.onReject && (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={handleRunDirectorReject}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-xl bg-red-50 hover:bg-red-100 dark:bg-red-950/60 dark:hover:bg-red-900/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 text-xs sm:text-sm font-semibold cursor-pointer disabled:opacity-50"
              >
                {actionBusy === 'REJECT' ? (
                  <span className="inline-flex items-center gap-1.5">
                    <InlineClockSpinner /> Подождите...
                  </span>
                ) : (
                  file.directorAction.rejectLabel || '❌ Отклонить'
                )}
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              onClick={handleRunDirectorApprove}
              className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs sm:text-sm font-bold shadow-xs cursor-pointer disabled:opacity-50"
            >
              {actionBusy === 'APPROVE' ? (
                <span className="inline-flex items-center gap-1.5">
                  <InlineClockSpinner /> Подождите...
                </span>
              ) : (
                file.directorAction.approveLabel || '✅ Утвердить к оплате'
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export { FilePreviewModal as InvoicePreviewModal };
