'use client';

import React, { useState, useEffect, useRef } from 'react';
import { formatMoney } from '@/lib/formatters';
import { canAccessConfidentialWorks } from '@/lib/tripRules';
import { compressImageIfNeeded, uploadFileCompressed } from '@/lib/imageCompression';
import { formatTelegramOrFileUrl } from './FilePreviewModal';
import { useToast } from './ToastProvider';
import { InlineClockSpinner } from './DbLoadingIndicator';

interface CreatePurchaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: any;
  projects: any[];
  users: any[];
  supplierSuggestions: string[];
  getAuthHeaders: () => Record<string, string>;
  onCreated: (createdPurchase: any) => void;
  onPreviewFile: (file: { url: string; title: string }) => void;
}

const CreatePurchaseModal = React.memo(function CreatePurchaseModal({
  isOpen,
  onClose,
  currentUser,
  projects,
  users,
  supplierSuggestions,
  getAuthHeaders,
  onCreated,
  onPreviewFile,
}: CreatePurchaseModalProps) {
  const { showToast } = useToast();
  const role = currentUser?.role;

  const [purchaseType, setPurchaseType] = useState<'INVOICE' | 'EXPENSE' | 'NO_RECEIPT_TRANSFER'>('INVOICE');
  const [purchaseDiscipline, setPurchaseDiscipline] = useState<'KIP' | 'ELECTRO' | 'GENERAL'>('GENERAL');
  const [purchaseTitle, setPurchaseTitle] = useState('');
  const [purchaseAmount, setPurchaseAmount] = useState('');
  const [purchaseProject, setPurchaseProject] = useState('');
  const [purchaseFileUrl, setPurchaseFileUrl] = useState('');
  const [directToDirector, setDirectToDirector] = useState(false);
  const [directInvoiceFileUrl, setDirectInvoiceFileUrl] = useState('');
  const [directSupplierName, setDirectSupplierName] = useState('');
  const [directSupplierBin, setDirectSupplierBin] = useState('');
  const [directInvoiceNumber, setDirectInvoiceNumber] = useState('');
  const [directInvoiceDate, setDirectInvoiceDate] = useState('');
  const [directInvoiceComment, setDirectInvoiceComment] = useState('');
  const [isParsingDirectInvoice, setIsParsingDirectInvoice] = useState(false);
  const [directDeliveryDate, setDirectDeliveryDate] = useState('');
  const [directReadinessType, setDirectReadinessType] = useState<'IN_STOCK' | 'IN_PRODUCTION' | 'ON_ORDER'>('IN_STOCK');
  const [isFirstTimeSupplier, setIsFirstTimeSupplier] = useState(false);
  const [supplierEdoAddress, setSupplierEdoAddress] = useState('');
  const [edoEmail, setEdoEmail] = useState('');
  const [poaEmployeeName, setPoaEmployeeName] = useState('');
  const [poaDeliveryMethod, setPoaDeliveryMethod] = useState<'STANDARD' | 'EDO'>('STANDARD');
  const [isService, setIsService] = useState(false);
  const [isReimbursement, setIsReimbursement] = useState(false);
  const [isConfidentialWorks, setIsConfidentialWorks] = useState(false);
  const [confidentialPayMode, setConfidentialPayMode] = useState<'INVOICE' | 'NO_RECEIPT_TRANSFER'>('INVOICE');
  const [receiptFileUrl, setReceiptFileUrl] = useState('');
  const [receiptFiles, setReceiptFiles] = useState<{ url: string; amount: number | null; merchant?: string | null; documentType?: string | null; name?: string }[]>([]);
  const [receiptVerifyError, setReceiptVerifyError] = useState('');
  const [isUploadingReceipt, setIsUploadingReceipt] = useState(false);
  const [purchaseDepartment, setPurchaseDepartment] = useState<'KIPIA' | 'ELECTRIC' | 'GENERAL'>(
    currentUser?.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(currentUser?.department || '')
      ? currentUser.department
      : 'GENERAL'
  );
  const [purchaseItems, setPurchaseItems] = useState<{ name: string; quantity: number; unit: string; price?: number }[]>([]);
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [isParsingSpec, setIsParsingSpec] = useState(false);
  const [parseProgress, setParseProgress] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const resetForm = () => {
    setPurchaseTitle('');
    setPurchaseAmount('');
    setPurchaseProject('');
    setPurchaseFileUrl('');
    setDirectToDirector(false);
    setDirectInvoiceFileUrl('');
    setDirectSupplierName('');
    setDirectSupplierBin('');
    setDirectInvoiceNumber('');
    setDirectInvoiceDate('');
    setDirectInvoiceComment('');
    setDirectDeliveryDate('');
    setDirectReadinessType('IN_STOCK');
    setIsFirstTimeSupplier(false);
    setSupplierEdoAddress('');
    setEdoEmail('');
    setPoaEmployeeName('');
    setPoaDeliveryMethod('STANDARD');
    setIsService(false);
    setIsReimbursement(false);
    setIsConfidentialWorks(false);
    setConfidentialPayMode('INVOICE');
    setReceiptFileUrl('');
    setReceiptFiles([]);
    setReceiptVerifyError('');
    setPurchaseDepartment(
      currentUser?.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(currentUser?.department || '')
        ? currentUser.department
        : 'GENERAL'
    );
    setPurchaseItems([]);
    setUploadedFiles([]);
    setParseProgress('');
  };

  const handleDirectInvoiceFileUpload = async (rawFile: File) => {
    setIsParsingDirectInvoice(true);
    try {
      const compressedFile = await compressImageIfNeeded(rawFile);
      const auth = getAuthHeaders();

      const uploadPromise = uploadFileCompressed(compressedFile, 'invoices', auth).then((url) => {
        setDirectInvoiceFileUrl(url);
        return url;
      });

      const formData = new FormData();
      formData.append('file', compressedFile, compressedFile.name || rawFile.name);
      const parsePromise = fetch('/api/purchases/parse-invoice', {
        method: 'POST',
        headers: {
          'x-auth-password': auth['x-auth-password'] || '',
          'x-auth-login': auth['x-auth-login'] || '',
        },
        body: formData,
      });

      const [, res] = await Promise.all([uploadPromise, parsePromise]);
      const json = await res.json().catch(() => ({}));
      const d = json?.data;
      if (res.ok && json?.success && d) {
        if (d.supplierName) setDirectSupplierName(d.supplierName);
        if (d.supplierBin) setDirectSupplierBin(d.supplierBin);
        if (d.invoiceNumber) setDirectInvoiceNumber(d.invoiceNumber);
        if (d.invoiceDate) setDirectInvoiceDate(d.invoiceDate);
        const amt = Number(d.totalAmount ?? d.amount ?? 0);
        if (amt > 0) setPurchaseAmount(String(amt));
        if (d.detectedCategory === 'SERVICES') {
          setIsService(true);
          setPoaEmployeeName('');
          setPoaDeliveryMethod('STANDARD');
          setSupplierEdoAddress('');
          setEdoEmail('');
          setIsFirstTimeSupplier(false);
        } else if (d.detectedCategory === 'GOODS') {
          setIsService(false);
        }
        if (Array.isArray(d.items) && d.items.length > 0) {
          setPurchaseItems(
            d.items.map((it: any) => ({
              name: String(it.name || '').trim(),
              quantity: Number(it.quantity) || 1,
              unit: String(it.unit || 'шт').trim() || 'шт',
              price: Number(it.price) || 0,
            }))
          );
          setPurchaseTitle((prev) => {
            if (prev.trim()) return prev;
            const first = String(d.items[0]?.name || '').trim();
            return d.items.length > 1 ? `${first} (+${d.items.length - 1} поз.)` : first;
          });
        }
        showToast('✅ Данные из счёта распознаны и заполнены', 'success');
      } else {
        showToast('Не удалось распознать автоматически — заполните поля вручную', 'info');
      }
    } catch {
      showToast('Не удалось распознать автоматически — заполните поля вручную', 'info');
    } finally {
      setIsParsingDirectInvoice(false);
    }
  };

  const handleSpecFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const fileArray = Array.from(files);
      setUploadedFiles((prev) => {
        const existingNames = new Set(prev.map((f) => `${f.name}_${f.size}`));
        const uniqueNew = fileArray.filter((f) => !existingNames.has(`${f.name}_${f.size}`));
        return [...prev, ...uniqueNew];
      });
      e.target.value = '';
    }
  };

  const handleParseSpec = async () => {
    if (uploadedFiles.length === 0 && !purchaseFileUrl.trim()) {
      alert('Пожалуйста, вставьте ссылку на Google Диск / Таблицу или прикрепите хотя бы один файл для распознавания');
      return;
    }

    setIsParsingSpec(true);
    setParseProgress('');
    const collectedItems: { name: string; quantity: number; unit: string; price?: number }[] = [];
    const errors: string[] = [];
    const auth = getAuthHeaders();

    try {
      for (let i = 0; i < uploadedFiles.length; i++) {
        const rawFile = uploadedFiles[i];
        const processed = await compressImageIfNeeded(rawFile);
        setParseProgress(`⏳ Файл ${i + 1}/${uploadedFiles.length}: ${rawFile.name.length > 16 ? rawFile.name.slice(0, 14) + '...' : rawFile.name}`);
        try {
          const formData = new FormData();
          formData.append('file', processed, processed.name || rawFile.name);
          const res = await fetch('/api/purchases/parse-spec', {
            method: 'POST',
            headers: {
              'x-auth-password': auth['x-auth-password'] || '',
              'x-auth-login': auth['x-auth-login'] || '',
            },
            body: formData,
          });
          const data = await res.json();
          if (!res.ok) {
            errors.push(`${rawFile.name}: ${data.error || 'Ошибка распознавания'}`);
          } else if (Array.isArray(data.items) && data.items.length > 0) {
            collectedItems.push(...data.items);
          } else {
            errors.push(`${rawFile.name}: позиции не найдены`);
          }
        } catch (fileErr: any) {
          errors.push(`${rawFile.name}: ${fileErr?.message || 'Ошибка сети'}`);
        }
      }

      if (purchaseFileUrl.trim()) {
        setParseProgress('⏳ Читаю ссылку Google Диск...');
        try {
          const res = await fetch('/api/purchases/parse-spec', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-auth-password': auth['x-auth-password'] || '',
              'x-auth-login': auth['x-auth-login'] || '',
            },
            body: JSON.stringify({ googleDriveUrl: purchaseFileUrl.trim() }),
          });
          const data = await res.json();
          if (!res.ok) {
            errors.push(`Ссылка Google Диск: ${data.error || 'Ошибка распознавания'}`);
          } else if (Array.isArray(data.items) && data.items.length > 0) {
            collectedItems.push(...data.items);
          } else {
            errors.push('Ссылка Google Диск: позиции не найдены');
          }
        } catch (urlErr: any) {
          errors.push(`Ссылка Google Диск: ${urlErr?.message || 'Ошибка сети'}`);
        }
      }

      if (collectedItems.length > 0) {
        setPurchaseItems((prev) => [...prev, ...collectedItems]);
        if (!purchaseTitle.trim()) {
          const first = collectedItems[0]?.name || 'Спецификация ТМЦ';
          setPurchaseTitle(collectedItems.length > 1 ? `Закупка: ${first.slice(0, 40)} (+${collectedItems.length - 1} поз.)` : first);
        }
        showToast(`✅ Распознано позиций: ${collectedItems.length}`, 'success');
      } else {
        showToast(errors.length > 0 ? errors.join('\n') : 'Позиции не найдены в загруженных файлах', 'error');
      }
    } finally {
      setIsParsingSpec(false);
      setParseProgress('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isParsingDirectInvoice) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      if (!purchaseProject) {
        alert('Пожалуйста, выберите проект');
        return;
      }
      if (isReimbursement && (receiptFiles.length === 0 || !purchaseAmount || Number(purchaseAmount) <= 0)) {
        showToast('Для возмещения прикрепите хотя бы один проверенный файл чека и укажите сумму', 'error');
        return;
      }
      if ((purchaseType === 'NO_RECEIPT_TRANSFER' || isConfidentialWorks) && (!purchaseAmount || Number(purchaseAmount) <= 0)) {
        showToast(isConfidentialWorks ? 'Укажите сумму оплаты работ' : 'Укажите сумму к переводу на счёт', 'error');
        return;
      }
      const auth = getAuthHeaders();
      const effectiveType = isConfidentialWorks ? confidentialPayMode : purchaseType;
      const effectiveDirectInvoice = isConfidentialWorks || (['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector);
      const res = await fetch('/api/purchases', {
        method: 'POST',
        headers: {
          ...auth,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: effectiveType,
          isConfidential: isConfidentialWorks,
          discipline: purchaseDiscipline,
          title: purchaseTitle,
          amount: purchaseAmount ? Number(purchaseAmount) : 0,
          projectId: purchaseProject,
          fileUrl: isConfidentialWorks ? '' : purchaseFileUrl,
          directToDirector: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector,
          invoiceFileUrl: effectiveDirectInvoice ? (directInvoiceFileUrl || undefined) : undefined,
          supplierName: effectiveDirectInvoice ? (directSupplierName.trim() || undefined) : undefined,
          supplierBin: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector && !isConfidentialWorks ? (directSupplierBin.trim() || undefined) : undefined,
          invoiceNumber: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector && !isConfidentialWorks ? (directInvoiceNumber.trim() || undefined) : undefined,
          invoiceDate: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector && !isConfidentialWorks ? (directInvoiceDate || undefined) : undefined,
          invoiceComment: directInvoiceComment.trim() || undefined,
          expectedDeliveryDate: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector && !isConfidentialWorks ? (directDeliveryDate || undefined) : undefined,
          readinessType: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector && !isConfidentialWorks ? directReadinessType : undefined,
          isFirstTimeSupplier: (isService || isConfidentialWorks) ? false : isFirstTimeSupplier,
          supplierEdoAddress: !(isService || isConfidentialWorks) && (isFirstTimeSupplier || poaDeliveryMethod === 'EDO') ? (supplierEdoAddress.trim() || undefined) : undefined,
          edoEmail: !(isService || isConfidentialWorks) && poaDeliveryMethod === 'EDO' ? (edoEmail.trim() || undefined) : undefined,
          poaEmployeeId: (isService || isConfidentialWorks) ? undefined : (users.find((u: any) => u.name === poaEmployeeName)?.id || undefined),
          poaEmployeeName: (isService || isConfidentialWorks) ? undefined : (poaEmployeeName || undefined),
          poaDeliveryMethod,
          isService: isConfidentialWorks ? true : (isReimbursement ? false : isService),
          department: purchaseDepartment,
          isReimbursement: isConfidentialWorks ? false : isReimbursement,
          receiptFileUrl: (isReimbursement || purchaseType === 'EXPENSE') && !isConfidentialWorks ? (receiptFiles[0]?.url || receiptFileUrl.trim() || undefined) : undefined,
          receiptFileUrls: (isReimbursement || purchaseType === 'EXPENSE') && !isConfidentialWorks && receiptFiles.length > 0 ? receiptFiles.map((r) => r.url) : undefined,
          requesterId: currentUser?.id && currentUser.id > 0 && currentUser.id !== 999 ? currentUser.id : undefined,
          items: (isReimbursement || isConfidentialWorks) ? [] : purchaseItems.filter((item) => item.name.trim().length > 0),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось создать заявку', 'error');
        return;
      }
      resetForm();
      showToast('✅ Заявка успешно создана', 'success');
      onCreated(data);
      onClose();
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при создании заявки', 'error');
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const auth = getAuthHeaders();

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-[1000] bg-black/60 backdrop-blur-xs flex items-end md:items-center justify-center p-0 md:p-4"
    >
      <div
        className="form-card bottom-sheet-modal w-full md:max-w-3xl max-h-[92dvh] rounded-t-3xl md:rounded-2xl flex flex-col overflow-hidden !p-0"
        style={{
          background: 'var(--bg-card)',
          border: '1px solid var(--border-color)',
          boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
        }}
      >
        <div className="md:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600" />
        </div>
        <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)' }}>
            📝 Новая заявка на закупку / расход
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center font-bold border border-slate-200 dark:border-slate-700 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4 flex-1">
          <div className={`grid grid-cols-2 ${canAccessConfidentialWorks(currentUser) ? 'sm:grid-cols-5' : 'sm:grid-cols-4'} gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl mb-4`}>
            <button
              type="button"
              onClick={() => { setPurchaseType('INVOICE'); setIsReimbursement(false); setIsConfidentialWorks(false); }}
              className={`py-2 px-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                purchaseType === 'INVOICE' && !isReimbursement && !isConfidentialWorks
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              🏢 Безнал (Счет)
            </button>
            <button
              type="button"
              onClick={() => { setPurchaseType('EXPENSE'); setIsReimbursement(false); setIsConfidentialWorks(false); }}
              className={`py-2 px-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                purchaseType === 'EXPENSE' && !isReimbursement && !isConfidentialWorks
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              🧾 Подотчет
            </button>
            <button
              type="button"
              onClick={() => {
                setIsReimbursement(true);
                setIsConfidentialWorks(false);
                setPurchaseType('INVOICE');
                setDirectToDirector(false);
              }}
              className={`py-2 px-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                isReimbursement && !isConfidentialWorks
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              💳 За свой счет
            </button>
            <button
              type="button"
              onClick={() => {
                setPurchaseType('NO_RECEIPT_TRANSFER');
                setIsReimbursement(false);
                setIsConfidentialWorks(false);
                setDirectToDirector(false);
                setIsService(false);
                setPurchaseFileUrl('');
              }}
              className={`py-2 px-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                purchaseType === 'NO_RECEIPT_TRANSFER' && !isReimbursement && !isConfidentialWorks
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              💸 На счёт (без чеков)
            </button>
            {canAccessConfidentialWorks(currentUser) && (
              <button
                type="button"
                onClick={() => {
                  setIsConfidentialWorks(true);
                  setIsReimbursement(false);
                  setPurchaseType('INVOICE');
                  setDirectToDirector(false);
                  setIsService(true);
                  setPurchaseFileUrl('');
                }}
                className={`py-2 px-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  isConfidentialWorks
                    ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                🔒 Работы
              </button>
            )}
          </div>

          {isConfidentialWorks && (
            <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-slate-900 text-white dark:bg-slate-800 border border-slate-700 text-xs font-semibold">
              🔒 Конфиденциальная оплата работ. Доступна только Директорам, Главному бухгалтеру и Админу
            </div>
          )}

          {purchaseType === 'NO_RECEIPT_TRANSFER' && !isReimbursement && !isConfidentialWorks && (
            <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-slate-100">
              💸 Выдача средств на личный счёт сотрудника для закупки без закрывающих документов и чеков
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isSubmittingRef.current) e.preventDefault();
            }}
            style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}
          >
            {isConfidentialWorks && (
              <div className="w-full p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 flex flex-col gap-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Способ оплаты</label>
                    <div className="grid grid-cols-2 gap-1.5 bg-slate-200/70 dark:bg-slate-900 p-1 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setConfidentialPayMode('INVOICE')}
                        className={`py-1.5 px-2 rounded-md text-xs font-semibold cursor-pointer ${
                          confidentialPayMode === 'INVOICE'
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        🏢 Безнал (Счёт)
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfidentialPayMode('NO_RECEIPT_TRANSFER')}
                        className={`py-1.5 px-2 rounded-md text-xs font-semibold cursor-pointer ${
                          confidentialPayMode === 'NO_RECEIPT_TRANSFER'
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        💳 На счёт / карту
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Исполнитель / Контрагент</label>
                    <input
                      className="form-input"
                      placeholder="ФИО подрядчика или ТОО / ИП"
                      value={directSupplierName}
                      onChange={(e) => setDirectSupplierName(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Прикрепить счёт / акт (PDF, фото — необязательно)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                    <input
                      type="file"
                      accept=".pdf,image/jpeg,image/png,image/webp"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        await handleDirectInvoiceFileUpload(f);
                      }}
                      className="text-xs text-slate-900 dark:text-slate-100 file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border file:border-slate-300 dark:file:border-slate-600 file:bg-slate-100 dark:file:bg-slate-800 file:text-slate-900 dark:file:text-white file:text-xs file:font-semibold file:cursor-pointer"
                    />
                    <input
                      className="form-input flex-1 text-xs"
                      placeholder="Или ссылка на скан https://..."
                      value={directInvoiceFileUrl}
                      onChange={(e) => setDirectInvoiceFileUrl(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && !isReimbursement && !isConfidentialWorks && (
              <div className="w-full p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 flex flex-col gap-3">
                <label className="flex items-center gap-2.5 cursor-pointer font-bold text-xs sm:text-sm text-slate-900 dark:text-white select-none">
                  <input
                    type="checkbox"
                    checked={directToDirector}
                    onChange={(e) => setDirectToDirector(e.target.checked)}
                    className="w-4 h-4 accent-slate-900 cursor-pointer"
                  />
                  <span>
                    {role === 'ADMIN'
                      ? '⚡ Счёт уже на руках — прикрепить сразу (в оплату / утверждение)'
                      : '⚡ Счёт уже на руках — прикрепить сразу (напрямую Директору, минуя снабжение)'}
                  </span>
                </label>

                {directToDirector && (
                  <div className="flex flex-col gap-3 pt-2 border-t border-slate-200 dark:border-slate-700">
                    {/* ШАГ 1: Загрузка счёта в самом верху (не блокирует остальные поля!) */}
                    <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          1. Загрузите счёт поставщика (PDF, JPG, PNG) — поля заполнятся автоматически
                        </span>
                        {isParsingDirectInvoice && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold">
                            <InlineClockSpinner /> Распознаю данные из счёта...
                          </span>
                        )}
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                        <input
                          type="file"
                          accept=".pdf,image/jpeg,image/png,image/webp"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            await handleDirectInvoiceFileUpload(f);
                          }}
                          className="text-xs text-slate-900 dark:text-slate-100 file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border file:border-slate-300 dark:file:border-slate-600 file:bg-slate-100 dark:file:bg-slate-800 file:text-slate-900 dark:file:text-white file:text-xs file:font-semibold file:cursor-pointer"
                        />
                        <input
                          className="form-input flex-1 text-xs"
                          placeholder="Или вставьте ссылку https://..."
                          value={directInvoiceFileUrl}
                          onChange={(e) => setDirectInvoiceFileUrl(e.target.value)}
                        />
                      </div>
                      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        ⚠️ Фото сжимаются автоматически (до 1600px). Пока идёт распознавание, можно заполнять остальные поля.
                      </div>
                    </div>

                    {/* Автозаполняемые реквизиты */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Поставщик</label>
                        <input
                          className="form-input"
                          list="direct-suppliers-list"
                          placeholder="ТОО / ИП поставщика"
                          value={directSupplierName}
                          onChange={(e) => setDirectSupplierName(e.target.value)}
                        />
                        <datalist id="direct-suppliers-list">
                          {supplierSuggestions.map((sup) => (
                            <option key={sup} value={sup} />
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">БИН / ИИН поставщика</label>
                        <input
                          className="form-input"
                          placeholder="12 цифр (опц.)"
                          value={directSupplierBin}
                          onChange={(e) => setDirectSupplierBin(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Номер счёта</label>
                        <input
                          className="form-input"
                          placeholder="Например: 3565"
                          value={directInvoiceNumber}
                          onChange={(e) => setDirectInvoiceNumber(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Дата счёта</label>
                        <input
                          className="form-input"
                          type="date"
                          value={directInvoiceDate}
                          onChange={(e) => setDirectInvoiceDate(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Сумма счёта (₸) *</label>
                        <input
                          className="form-input"
                          type="number"
                          step="0.01"
                          min="0.01"
                          placeholder="Итого к оплате"
                          value={purchaseAmount}
                          onChange={(e) => setPurchaseAmount(e.target.value)}
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Срок поставки</label>
                        <input
                          className="form-input"
                          type="date"
                          value={directDeliveryDate}
                          onChange={(e) => setDirectDeliveryDate(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Наличие товара</label>
                        <select
                          className="form-select"
                          value={directReadinessType}
                          onChange={(e) => setDirectReadinessType(e.target.value as any)}
                        >
                          <option value="IN_STOCK">В наличии</option>
                          <option value="IN_PRODUCTION">На изготовлении</option>
                          <option value="ON_ORDER">Под заказ</option>
                        </select>
                      </div>
                    </div>

                    {/* Характер заявки */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Характер заявки:</span>
                      <button
                        type="button"
                        onClick={() => setIsService(false)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                          !isService
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                            : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        📦 ТМЦ (Товар)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsService(true);
                          setPoaEmployeeName('');
                          setPoaDeliveryMethod('STANDARD');
                          setSupplierEdoAddress('');
                          setEdoEmail('');
                          setIsFirstTimeSupplier(false);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                          isService
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                            : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        🛠️ Услуга
                      </button>
                    </div>

                    {!isService && (
                      <div className="flex flex-col gap-2.5 pt-2 border-t border-dashed border-slate-300 dark:border-slate-700">
                        <div className="flex flex-wrap gap-2.5 items-center">
                          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                            <input type="checkbox" checked={isFirstTimeSupplier} onChange={(e) => setIsFirstTimeSupplier(e.target.checked)} />
                            Покупка у этого поставщика первый раз
                          </label>
                          <div className="flex gap-1.5 items-center">
                            <button
                              type="button"
                              onClick={() => setPoaDeliveryMethod('STANDARD')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                                poaDeliveryMethod === 'STANDARD'
                                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                                  : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              Бумажная Д-1
                            </button>
                            <button
                              type="button"
                              onClick={() => setPoaDeliveryMethod('EDO')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                                poaDeliveryMethod === 'EDO'
                                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                                  : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              По ЭДО
                            </button>
                          </div>
                        </div>

                        <div className="w-full">
                          <select
                            className="form-select w-full"
                            value={poaEmployeeName}
                            onChange={(e) => setPoaEmployeeName(e.target.value)}
                          >
                            <option value="">-- На кого выписывать доверенность --</option>
                            {users.map((u: any) => (
                              <option key={u.id} value={u.name}>{u.name}</option>
                            ))}
                          </select>
                        </div>

                        {(isFirstTimeSupplier || poaDeliveryMethod === 'EDO') && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              className="form-input w-full"
                              placeholder="Адрес ЭДО поставщика"
                              value={supplierEdoAddress}
                              onChange={(e) => setSupplierEdoAddress(e.target.value)}
                            />
                            {poaDeliveryMethod === 'EDO' && (
                              <input
                                className="form-input w-full"
                                type="email"
                                placeholder="📧 Почта ЭДО (например: edo@company.kz)"
                                value={edoEmail}
                                onChange={(e) => setEdoEmail(e.target.value)}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div style={{ flex: '2 1 300px' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                {purchaseType === 'INVOICE' ? 'Потребность / Спецификация оборудования' : 'Назначение платежа / Купленные расходники'} *
              </label>
              <input
                className="form-input"
                placeholder={purchaseType === 'INVOICE' ? 'Например: Реле Finder 24V - 10 шт, автоматы IEK 16A - 4 шт для шкафа ШУ-1' : 'Например: Крепеж, сверла 6мм на объект'}
                value={purchaseTitle}
                onChange={(e) => setPurchaseTitle(e.target.value)}
                required
              />
            </div>

            <div style={{ flex: '1 1 180px' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                Проект ТОО *
              </label>
              <select className="form-select" value={purchaseProject} onChange={(e) => setPurchaseProject(e.target.value)} required>
                <option value="">-- Выберите проект --</option>
                {projects.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>

            <div style={{ flex: '1 1 220px' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                Направление (для аналитики)
              </label>
              <div style={{ display: 'flex', gap: '4px', background: 'rgba(255,255,255,0.04)', padding: '3px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)', height: '42px', alignItems: 'center' }}>
                {[
                  { key: 'KIP', label: '🎛️ КИПиА', color: '#0ea5e9' },
                  { key: 'ELECTRO', label: '⚡ Электрика', color: '#f59e0b' },
                  { key: 'GENERAL', label: '📦 Общее', color: '#64748b' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setPurchaseDiscipline(opt.key as any)}
                    style={{
                      flex: 1,
                      height: '100%',
                      border: 'none',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      background: purchaseDiscipline === opt.key ? opt.color : 'transparent',
                      color: purchaseDiscipline === opt.key ? '#fff' : 'var(--text-muted)',
                      transition: 'all 0.15s',
                      whiteSpace: 'nowrap',
                      padding: '0 6px',
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ flex: '0 1 200px' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                Раздел согласования *
              </label>
              <select
                className="form-select"
                value={purchaseDepartment}
                onChange={(e) => setPurchaseDepartment(e.target.value as any)}
                required
              >
                <option value="GENERAL">🏢 Общие</option>
                <option value="KIPIA">🔧 КИПиА</option>
                <option value="ELECTRIC">⚡ Электрика</option>
              </select>
            </div>

            {!isReimbursement && purchaseType !== 'NO_RECEIPT_TRANSFER' && !isConfidentialWorks && (
              <div style={{ flex: '0 1 220px' }}>
                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                  Тип заявки
                </label>
                <div style={{ display: 'flex', gap: '4px', background: 'rgba(255,255,255,0.04)', padding: '3px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)', height: '42px', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => setIsService(false)}
                    style={{
                      flex: 1,
                      height: '100%',
                      border: 'none',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      background: !isService ? '#3b82f6' : 'transparent',
                      color: !isService ? '#fff' : 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                      padding: '0 8px',
                    }}
                  >
                    📦 ТМЦ
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsService(true);
                      setPoaEmployeeName('');
                      setPoaDeliveryMethod('STANDARD');
                      setSupplierEdoAddress('');
                      setEdoEmail('');
                      setIsFirstTimeSupplier(false);
                    }}
                    style={{
                      flex: 1,
                      height: '100%',
                      border: 'none',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      background: isService ? '#f59e0b' : 'transparent',
                      color: isService ? '#fff' : 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                      padding: '0 8px',
                    }}
                  >
                    🛠️ Услуга
                  </button>
                </div>
              </div>
            )}

            <div style={{ flex: '1 1 150px' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                {isConfidentialWorks
                  ? 'Сумма (₸) *'
                  : isReimbursement
                  ? 'Сумма по чеку (возмещение) ₸ *'
                  : purchaseType === 'NO_RECEIPT_TRANSFER'
                    ? 'Сумма к переводу (₸) *'
                    : purchaseType === 'INVOICE'
                      ? 'Ориент. сумма ₸ (опц.)'
                      : 'Сумма по чеку ₸ *'}
              </label>
              <input
                className="form-input"
                type="number"
                step="0.01"
                min={isReimbursement || purchaseType === 'NO_RECEIPT_TRANSFER' || isConfidentialWorks ? '0.01' : undefined}
                placeholder={
                  isConfidentialWorks
                    ? 'Сумма оплаты (KZT)'
                    : isReimbursement
                    ? 'Точная сумма по чеку'
                    : purchaseType === 'NO_RECEIPT_TRANSFER'
                      ? 'Сумма к переводу на счёт'
                      : purchaseType === 'INVOICE'
                        ? 'Определит снабженец'
                        : 'Сумма (KZT)'
                }
                value={purchaseAmount}
                onChange={(e) => setPurchaseAmount(e.target.value)}
                required={purchaseType === 'EXPENSE' || purchaseType === 'NO_RECEIPT_TRANSFER' || isReimbursement || isConfidentialWorks}
              />
            </div>

            {(isReimbursement || purchaseType === 'EXPENSE') && !isConfidentialWorks && (
              <div className="w-full p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 flex flex-col gap-2">
                <label className="block text-xs font-bold text-slate-900 dark:text-white">
                  {isReimbursement
                    ? '📎 Прикрепить чек / квитанцию (фото или PDF, обязательно) *'
                    : '📎 Прикрепить чек / квитанцию (фото или PDF)'}
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="file"
                    accept="application/pdf,image/*,.pdf"
                    multiple
                    disabled={isUploadingReceipt}
                    onChange={async (e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length === 0) return;
                      setIsUploadingReceipt(true);
                      setReceiptVerifyError('');
                      try {
                        for (const f of files) {
                          if (isReimbursement) {
                            const processed = await compressImageIfNeeded(f);
                            const fd = new FormData();
                            fd.append('file', processed, processed.name || f.name);
                            const verifyRes = await fetch('/api/receipts/verify', {
                              method: 'POST',
                              headers: {
                                'x-auth-password': auth['x-auth-password'] || '',
                                'x-auth-login': auth['x-auth-login'] || '',
                              },
                              body: fd,
                            });
                            const verifyData = await verifyRes.json().catch(() => ({}));
                            if (!verifyRes.ok || !verifyData.isValidReceipt) {
                              const reason = verifyData.rejectionReason || verifyData.error || 'Файл не распознан как действительный чек об оплате';
                              setReceiptVerifyError(reason);
                              showToast(`❌ Чек отклонен: ${reason}`, 'error');
                              continue;
                            }

                            const url = await uploadFileCompressed(processed, 'receipts', auth);
                            const recAmount = typeof verifyData.amount === 'number' && verifyData.amount > 0 ? verifyData.amount : null;
                            setReceiptFiles((prev) => [...prev, { url, amount: recAmount, merchant: verifyData.merchant || null, documentType: verifyData.documentType || null, name: f.name }]);
                            setReceiptFileUrl((prev) => prev || url);
                            if (recAmount) {
                              setPurchaseAmount((prev) => {
                                const currentVal = Number(prev) || 0;
                                const nextVal = currentVal === 0 ? recAmount : Math.round((currentVal + recAmount) * 100) / 100;
                                return String(nextVal);
                              });
                            }
                            showToast(
                              recAmount
                                ? `✅ Чек подтвержден (${verifyData.documentType || 'чек'}): ${formatMoney(recAmount)}`
                                : `✅ Чек подтвержден (${verifyData.documentType || 'чек'}), проверьте сумму`,
                              'success'
                            );
                          } else {
                            const url = await uploadFileCompressed(f, 'receipts', auth);
                            const isPdf = f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf');
                            setReceiptFiles((prev) => [...prev, { url, amount: null, documentType: isPdf ? 'PDF' : 'Фото', name: f.name }]);
                            setReceiptFileUrl((prev) => prev || url);
                            showToast(`✅ Файл прикреплён: ${f.name}`, 'success');
                          }
                        }
                      } catch {
                        setReceiptVerifyError('Ошибка при загрузке файла чека');
                        showToast('Ошибка загрузки файла чека', 'error');
                      } finally {
                        e.target.value = '';
                        setIsUploadingReceipt(false);
                      }
                    }}
                    className="text-xs text-slate-900 dark:text-slate-100 file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border file:border-slate-300 dark:file:border-slate-600 file:bg-white dark:file:bg-slate-900 file:text-slate-900 dark:file:text-white file:text-xs file:font-semibold file:cursor-pointer"
                  />
                </div>
                <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Можно выбрать несколько файлов (фото сжимаются до 1600px, PDF загружается напрямую в облако).
                </div>
                {isUploadingReceipt && (
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                    <InlineClockSpinner /> {isReimbursement ? 'Проверка чека и загрузка...' : 'Сжатие и загрузка файла...'}
                  </div>
                )}
                {receiptVerifyError && (
                  <div className="p-2 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs">
                    ❌ <strong>Файл отклонен:</strong> {receiptVerifyError}. Пожалуйста, загрузите четкое фото фискального чека или квитанции об оплате.
                  </div>
                )}
                {receiptFiles.length > 0 && (
                  <div className="flex flex-col gap-1.5 mt-1">
                    {receiptFiles.map((rf, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 text-xs text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 rounded-lg">
                        <span className="truncate font-medium">
                          ✅ Чек #{idx + 1}{rf.name ? ` (${rf.name})` : rf.documentType ? ` (${rf.documentType})` : ''}{rf.merchant ? ` • ${rf.merchant}` : ''}{rf.amount ? ` — ${formatMoney(rf.amount)}` : ''}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-white text-[11px] font-semibold cursor-pointer"
                            onClick={() => onPreviewFile({ url: formatTelegramOrFileUrl(rf.url), title: `Чек #${idx + 1}` })}
                          >
                            👁️
                          </button>
                          <button
                            type="button"
                            className="px-2 py-1 rounded bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-[11px] font-semibold cursor-pointer"
                            onClick={() => {
                              const remaining = receiptFiles.filter((_, i) => i !== idx);
                              setReceiptFiles(remaining);
                              setReceiptFileUrl(remaining[0]?.url || '');
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {purchaseType !== 'NO_RECEIPT_TRANSFER' && !isConfidentialWorks && (
            <div style={{ flex: '2 1 320px' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                {purchaseType === 'INVOICE' && !isReimbursement ? 'Ссылка на спецификацию / Google Диск (опц.)' : 'Ссылка на скан/чек (опц.)'}
              </label>
              <input
                className="form-input"
                placeholder={purchaseType === 'INVOICE' && !isReimbursement ? 'https://drive.google.com/... или docs.google.com/...' : 'Google Drive / ссылка'}
                value={purchaseFileUrl}
                onChange={(e) => setPurchaseFileUrl(e.target.value)}
              />
              {purchaseType === 'INVOICE' && !isReimbursement && (
                <div style={{ marginTop: '8px' }}>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      type="file"
                      multiple
                      ref={fileInputRef}
                      style={{ display: 'none' }}
                      accept=".xlsx,.xls,.csv,.docx,.doc,.pdf,image/*,.jpg,.jpeg,.png,.webp,.bmp"
                      onChange={handleSpecFileChange}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-btn"
                      style={{
                        fontSize: '0.75rem',
                        padding: '5px 10px',
                        background: uploadedFiles.length > 0 ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.08)',
                        color: uploadedFiles.length > 0 ? '#34d399' : '#e2e8f0',
                        border: uploadedFiles.length > 0 ? '1px solid #10b981' : '1px solid rgba(255,255,255,0.15)',
                        borderRadius: '6px',
                      }}
                    >
                      {uploadedFiles.length > 0 ? `📎 Добавить ещё файлы (${uploadedFiles.length})` : '📎 Загрузить файлы (Excel / Word / PDF / Фото)'}
                    </button>
                    <button
                      type="button"
                      onClick={handleParseSpec}
                      disabled={isParsingSpec || (uploadedFiles.length === 0 && !purchaseFileUrl.trim())}
                      className="inline-btn"
                      style={{
                        fontSize: '0.75rem',
                        padding: '5px 12px',
                        background: isParsingSpec ? '#475569' : 'linear-gradient(135deg, #7c3aed, #2563eb)',
                        color: '#fff',
                        fontWeight: 600,
                        borderRadius: '6px',
                        opacity: uploadedFiles.length === 0 && !purchaseFileUrl.trim() ? 0.45 : 1,
                        cursor: isParsingSpec || (uploadedFiles.length === 0 && !purchaseFileUrl.trim()) ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {isParsingSpec ? (parseProgress || '⏳ Распознавание ИИ...') : '✨ Заполнить список из файлов'}
                    </button>
                  </div>
                  {uploadedFiles.length > 0 && (
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' }}>
                      {uploadedFiles.map((file, idx) => (
                        <span
                          key={`${file.name}_${file.size}_${idx}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            fontSize: '0.72rem',
                            padding: '3px 8px',
                            borderRadius: '12px',
                            background: 'rgba(16, 185, 129, 0.14)',
                            border: '1px solid rgba(16, 185, 129, 0.35)',
                            color: '#6ee7b7',
                          }}
                        >
                          <span title={file.name}>{file.name.length > 25 ? file.name.slice(0, 22) + '...' : file.name}</span>
                          <button
                            type="button"
                            onClick={() => setUploadedFiles((prev) => prev.filter((_, i) => i !== idx))}
                            style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: '0.8rem', padding: 0, lineHeight: 1 }}
                          >
                            ✕
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Interactive table of PurchaseItem */}
            {purchaseType === 'INVOICE' && (
              <div style={{
                flex: '1 1 100%',
                marginTop: '8px',
                padding: '14px',
                background: 'rgba(15, 23, 42, 0.65)',
                border: '1px solid rgba(148, 163, 184, 0.15)',
                borderRadius: '8px',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>📋 Спецификация позиций ТМЦ</span>
                    <span style={{ fontSize: '0.75rem', background: '#3b82f6', color: '#fff', padding: '2px 8px', borderRadius: '12px', fontWeight: 700 }}>
                      {purchaseItems.length} поз.
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={() => setPurchaseItems((prev) => [...prev, { name: '', quantity: 1, unit: 'шт' }])}
                      className="inline-btn"
                      style={{ fontSize: '0.75rem', padding: '4px 10px', background: '#2563eb', color: '#fff', borderRadius: '6px' }}
                    >
                      ➕ Добавить позицию
                    </button>
                    {purchaseItems.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setPurchaseItems([])}
                        className="inline-btn"
                        style={{ fontSize: '0.75rem', padding: '4px 10px', background: 'rgba(239, 68, 68, 0.15)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '6px' }}
                      >
                        Очистить
                      </button>
                    )}
                  </div>
                </div>

                {purchaseItems.length === 0 ? (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textAlign: 'center', padding: '14px', border: '1px dashed rgba(255,255,255,0.1)', borderRadius: '6px' }}>
                    Список позиций пока пуст. Загрузите счёт выше, файл спецификации, либо добавьте позиции кнопкой «➕ Добавить позицию».
                  </div>
                ) : (
                  <div style={{ overflowX: 'auto', maxHeight: '300px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.12)', color: 'var(--text-muted)', textAlign: 'left' }}>
                          <th style={{ padding: '6px', width: '35px', textAlign: 'center' }}>№</th>
                          <th style={{ padding: '6px' }}>Наименование *</th>
                          <th style={{ padding: '6px', width: '90px', textAlign: 'center' }}>Кол-во *</th>
                          <th style={{ padding: '6px', width: '80px', textAlign: 'center' }}>Ед. изм.</th>
                          <th style={{ padding: '6px', width: '36px' }}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {purchaseItems.map((item, idx) => (
                          <tr key={idx} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.05)' }}>
                            <td style={{ padding: '5px', textAlign: 'center', color: 'var(--text-muted)' }}>{idx + 1}</td>
                            <td style={{ padding: '4px 6px' }}>
                              <input
                                className="form-input"
                                style={{ width: '100%', fontSize: '0.85rem', padding: '5px 8px' }}
                                value={item.name}
                                onChange={(e) => setPurchaseItems((prev) => prev.map((it, i) => (i === idx ? { ...it, name: e.target.value } : it)))}
                                placeholder="Наименование ТМЦ / артикул"
                                required
                              />
                            </td>
                            <td style={{ padding: '4px 6px' }}>
                              <input
                                type="number"
                                step="any"
                                min="0.01"
                                className="form-input"
                                style={{ width: '100%', fontSize: '0.85rem', padding: '5px 6px', textAlign: 'center' }}
                                value={item.quantity}
                                onChange={(e) => setPurchaseItems((prev) => prev.map((it, i) => (i === idx ? { ...it, quantity: parseFloat(e.target.value) || 1 } : it)))}
                                required
                              />
                            </td>
                            <td style={{ padding: '4px 6px' }}>
                              <input
                                className="form-input"
                                style={{ width: '100%', fontSize: '0.85rem', padding: '5px 6px', textAlign: 'center' }}
                                value={item.unit}
                                onChange={(e) => setPurchaseItems((prev) => prev.map((it, i) => (i === idx ? { ...it, unit: e.target.value } : it)))}
                                placeholder="шт"
                              />
                            </td>
                            <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                              <button
                                type="button"
                                onClick={() => setPurchaseItems((prev) => prev.filter((_, i) => i !== idx))}
                                style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '1rem' }}
                              >
                                ✕
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Постоянное поле комментария / примечания к заявке (не перезаписывается парсером счёта) */}
            <div className="w-full">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                💬 Комментарий / Примечание к заявке
              </label>
              <textarea
                rows={2}
                className="form-textarea w-full text-xs sm:text-sm"
                placeholder="Комментарий к заявке (например: по запросу какого сотрудника/отдела, для какого шкафа или объекта, обоснование срочности)"
                value={directInvoiceComment}
                onChange={(e) => setDirectInvoiceComment(e.target.value)}
              />
            </div>

            {/* Sticky Bottom Submit Footer */}
            <div className="sticky bottom-0 z-10 w-full bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 pt-3 pb-1 mt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-semibold border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Отмена
              </button>
              <button
                className="btn-submit !w-auto px-6 rounded-xl"
                type="submit"
                disabled={isSubmitting || isUploadingReceipt || isParsingDirectInvoice || (isReimbursement && receiptFiles.length === 0)}
                style={{
                  height: '42px',
                  background: isSubmitting || isUploadingReceipt || isParsingDirectInvoice || (isReimbursement && receiptFiles.length === 0) ? '#94a3b8' : '#111827',
                  color: '#fff',
                  fontWeight: 700,
                  cursor: isSubmitting || isUploadingReceipt || isParsingDirectInvoice || (isReimbursement && receiptFiles.length === 0) ? 'not-allowed' : 'pointer',
                }}
              >
                {isSubmitting ? '⏳ Создаём заявку...' : isParsingDirectInvoice ? '⏳ Распознаю счёт...' : isReimbursement ? '💳 Отправить на возмещение' : '📤 Отправить заявку'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
});

export default CreatePurchaseModal;
