'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useReactToPrint } from 'react-to-print';
import { PRINT_PAGE_STYLE } from '@/lib/printStyles';
import { stampImageBlob, stampPdfBytes } from '@/lib/stampInvoice';

export function formatTelegramOrFileUrl(url?: string | null): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/') || trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:')) {
    return trimmed;
  }
  return `/api/files/telegram/${encodeURIComponent(trimmed)}`;
}

function inferMimeFromUrl(url: string): string {
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.pdf')) return 'application/pdf';
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(clean)) return 'image/*';
  return 'application/octet-stream';
}

export interface ApprovalStampInfo {
  approvedBy: string;
  date?: string;
  projectName?: string;
  poaEmployeeName?: string | null;
  poaDeliveryMethod?: string | null;
  supplierEdoAddress?: string | null;
}

interface FilePreviewModalProps {
  file: {
    url: string;
    title: string;
    approvalStamp?: ApprovalStampInfo | null;
    downloadUrl?: string;
    fallbackUrl?: string;
  } | null;
  onClose: () => void;
}

export default function FilePreviewModal({ file, onClose }: FilePreviewModalProps) {
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [mimeType, setMimeType] = useState<string>('');
  const [embeddedStampApplied, setEmbeddedStampApplied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [useGoogleViewer, setUseGoogleViewer] = useState(false);
  const printAreaRef = useRef<HTMLDivElement>(null);
  const pdfIframeRef = useRef<HTMLIFrameElement>(null);
  const historyPushedRef = useRef(false);

  const handleClose = () => {
    if (historyPushedRef.current && typeof window !== 'undefined') {
      historyPushedRef.current = false;
      window.history.back();
    } else {
      onClose();
    }
  };

  useEffect(() => {
    if (!file || typeof window === 'undefined') return;
    setUseGoogleViewer(false);
    window.history.pushState({ filePreviewModal: true }, '');
    historyPushedRef.current = true;

    const handlePopState = () => {
      if (historyPushedRef.current) {
        historyPushedRef.current = false;
        onClose();
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (historyPushedRef.current) {
        historyPushedRef.current = false;
      }
    };
  }, [file, onClose]);

  const handlePrintWithStamp = useReactToPrint({
    contentRef: printAreaRef,
    documentTitle: file?.title || 'Document',
    pageStyle: PRINT_PAGE_STYLE,
  });

  useEffect(() => {
    if (!file) return;
    let active = true;
    let createdObjectUrl = '';

    const load = async () => {
      const normalized = formatTelegramOrFileUrl(file.url);
      setEmbeddedStampApplied(false);
      setError('');

      // If no approvalStamp and external/data URL, show directly without fetching
      if (!file.approvalStamp) {
        if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
          setBlobUrl(normalized);
          setMimeType(inferMimeFromUrl(normalized));
          return;
        }
        if (normalized.startsWith('data:')) {
          setBlobUrl(normalized);
          const m = normalized.match(/^data:([^;]+);/);
          setMimeType(m ? m[1] : 'application/octet-stream');
          return;
        }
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
        let blob = await res.blob();
        let finalMime = blob.type || (normalized.toLowerCase().includes('.pdf') ? 'application/pdf' : 'application/octet-stream');

        const isAlreadyServerStamped = normalized.includes('/api/purchases/invoice-stamped/');
        if (isAlreadyServerStamped) {
          if (active) setEmbeddedStampApplied(true);
        } else if (file.approvalStamp) {
          try {
            if (finalMime.includes('pdf') || normalized.toLowerCase().includes('.pdf')) {
              blob = await stampPdfBytes(await blob.arrayBuffer(), file.approvalStamp);
              finalMime = 'application/pdf';
              if (active) setEmbeddedStampApplied(true);
            } else if (finalMime.startsWith('image/')) {
              blob = await stampImageBlob(blob, file.approvalStamp);
              finalMime = 'image/png';
              if (active) setEmbeddedStampApplied(true);
            }
          } catch (stampErr) {
            console.warn('Could not embed stamp directly into file, showing HTML overlay fallback:', stampErr);
          }
        }

        if (!active) return;
        createdObjectUrl = URL.createObjectURL(blob);
        setBlobUrl(createdObjectUrl);
        setMimeType(finalMime);
      } catch (err: any) {
        // Fallback for external URLs blocked by CORS or failed server-side stamping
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
  }, [file]);

  if (!file) return null;

  const isPdf = mimeType.includes('pdf');
  const isImage = mimeType.startsWith('image/');

  const renderFallbackHtmlStamp = () => {
    if (!file.approvalStamp || embeddedStampApplied) return null;
    return (
      <div style={{ marginTop: '12px', display: 'flex', justifyContent: 'flex-end', width: '100%' }}>
        <div
          style={{
            border: '2.5px solid #047857',
            borderRadius: '8px',
            padding: '8px 14px',
            color: '#047857',
            background: 'rgba(236, 253, 245, 0.96)',
            fontFamily: 'Arial, sans-serif',
            textAlign: 'center',
            lineHeight: 1.35,
          }}
        >
          <div style={{ fontWeight: 800, fontSize: '0.82rem', letterSpacing: '0.8px' }}>
            ОДОБРЕНО ДИРЕКТОРОМ
          </div>
          <div style={{ fontWeight: 700, fontSize: '0.85rem', marginTop: '2px' }}>
            {file.approvalStamp.approvedBy}
          </div>
          {file.approvalStamp.projectName && (
            <div style={{ fontWeight: 700, fontSize: '0.75rem', marginTop: '3px' }}>
              Объект: {file.approvalStamp.projectName}
            </div>
          )}
          {file.approvalStamp.date && (
            <div style={{ fontSize: '0.72rem', marginTop: '2px', opacity: 0.9 }}>
              Дата: {file.approvalStamp.date}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: '#020617',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 1200,
      }}
    >
      {/* Закрепленная верхняя панель навигации (удобно на телефоне и ПК) */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '10px 14px',
          background: '#0f172a',
          borderBottom: '1px solid rgba(255,255,255,0.15)',
          gap: '10px',
          flexWrap: 'wrap',
          position: 'sticky',
          top: 0,
          zIndex: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: '1 1 200px' }}>
          <button
            type="button"
            onClick={handleClose}
            className="inline-btn"
            style={{
              background: '#334155',
              color: '#fff',
              fontWeight: 700,
              padding: '7px 12px',
              fontSize: '0.84rem',
              whiteSpace: 'nowrap',
            }}
          >
            ← Назад в приложение
          </button>
          <h3 style={{ margin: 0, fontSize: '0.92rem', color: '#f8fafc', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {file.title}
          </h3>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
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
                    // Cross-origin fallback: open PDF in new tab for native print
                  }
                  window.open(file.downloadUrl || blobUrl, '_blank', 'noopener,noreferrer');
                } else {
                  handlePrintWithStamp();
                }
              }}
              className="inline-btn"
              style={{ background: '#059669', color: '#fff', fontWeight: 600 }}
            >
              🖨️ Печать
            </button>
          )}
          {isPdf && file.url.startsWith('http') && (
            <button
              type="button"
              onClick={() => setUseGoogleViewer(v => !v)}
              className="inline-btn"
              style={{ background: 'rgba(14, 165, 233, 0.2)', color: '#38bdf8', fontSize: '0.78rem' }}
            >
              {useGoogleViewer ? '📄 Встроенный PDF' : '📱 Режим совместимости PDF'}
            </button>
          )}
          {(file.downloadUrl || blobUrl) && (
            <a
              href={isPdf || isImage ? (file.downloadUrl || blobUrl) : (file.fallbackUrl ? formatTelegramOrFileUrl(file.fallbackUrl) : (file.downloadUrl || blobUrl))}
              download={isPdf ? 'schet_odobreno.pdf' : isImage ? 'schet_odobreno.png' : undefined}
              target="_blank"
              rel="noreferrer"
              className="inline-btn"
              style={{ background: '#10b981', color: '#fff', textDecoration: 'none', fontWeight: 600 }}
            >
              📥 Скачать
            </a>
          )}
          <button type="button" onClick={handleClose} className="inline-btn" style={{ background: 'rgba(239,68,68,0.2)', color: '#f87171' }}>
            ✕ Закрыть
          </button>
        </div>
      </div>

      <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '12px', background: '#020617' }}>
        {loading && <div style={{ color: 'var(--text-muted)', marginTop: '30px' }}>⏳ Загрузка и наложение штампа...</div>}
        {error && <div style={{ color: '#f87171', marginTop: '30px' }}>⚠️ {error}</div>}
        {!loading && !error && blobUrl && (
          <div ref={printAreaRef} style={{ width: '100%', maxWidth: '960px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            {isPdf && (
              <iframe
                ref={pdfIframeRef}
                src={useGoogleViewer && file.url.startsWith('http') ? `https://docs.google.com/gview?embedded=true&url=${encodeURIComponent(file.url)}` : blobUrl}
                style={{ width: '100%', height: 'calc(100vh - 96px)', minHeight: '460px', border: 'none', borderRadius: '6px', background: '#fff' }}
                title={file.title}
              />
            )}
            {isImage && (
              <img src={blobUrl} alt={file.title} style={{ maxWidth: '100%', maxHeight: 'calc(100vh - 110px)', objectFit: 'contain', borderRadius: '6px' }} />
            )}
            {!isPdf && !isImage && (() => {
              const directUrl = file.fallbackUrl ? formatTelegramOrFileUrl(file.fallbackUrl) : formatTelegramOrFileUrl(file.url);
              const isOfficeDoc = directUrl.startsWith('http') && /\.(docx?|xlsx?|pptx?)(\?|$)/i.test(directUrl);
              if (isOfficeDoc) {
                return (
                  <iframe
                    src={`https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(directUrl)}`}
                    style={{ width: '100%', height: 'calc(100vh - 96px)', minHeight: '460px', border: 'none', borderRadius: '6px', background: '#fff' }}
                    title={file.title}
                  />
                );
              }
              return (
                <div style={{ textAlign: 'center', color: 'var(--text-muted)', marginTop: '30px' }}>
                  <p>Предпросмотр для этого типа файла недоступен в браузере.</p>
                  <a href={directUrl || blobUrl} download target="_blank" rel="noreferrer" className="btn-submit" style={{ textDecoration: 'none', display: 'inline-block' }}>
                    📥 Скачать файл
                  </a>
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
}
