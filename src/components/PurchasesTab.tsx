import React, { useState, useEffect, useRef } from 'react';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import { ru } from 'date-fns/locale';
import { formatDate, formatDateTime, formatMoney, parseMoney, parseReceiptFileUrls, buildPurchaseTimelineSteps, formatShortDateTime, formatDirectorSignature } from '@/lib/formatters';
import { useReactToPrint } from 'react-to-print';
import { PRINT_PAGE_STYLE } from '@/lib/printStyles';
import PrintPurchaseRequest from './PrintPurchaseRequest';
import { useToast } from './ToastProvider';
import { uploadFileCompressed, compressImageIfNeeded } from '@/lib/imageCompression';
import FilePreviewModal, { formatTelegramOrFileUrl } from './FilePreviewModal';
import WarehousePurchasesView from './WarehousePurchasesView';
import GmailPaginationBar from './GmailPaginationBar';
import { canApproveTripDepartment, isAccountingRole, isChiefAccountingRole, isWarehouseRole, isEligibleForPoa } from '@/lib/tripRules';
import DbLoadingIndicator, { InlineClockSpinner } from './DbLoadingIndicator';

export default function PurchasesTab({ currentUser, projects, users, highlightPurchaseId, initialStatusFilter }: any) {
  const { showToast } = useToast();
  const [purchases, setPurchases] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);

  const [activeHighlightId, setActiveHighlightId] = useState<number | null>(null);

  useEffect(() => {
    if (highlightPurchaseId) {
      setStatusFilter('ALL');
      setDisciplineFilter('ALL');
      setProjectFilter('ALL');
      setFilterProjectId('ALL');
      setFilterEmployeeId('ALL');
      setFilterApprovedById('ALL');
      setSearchQuery('');
      setActiveHighlightId(highlightPurchaseId);
      const scrollTimer = setTimeout(() => {
        const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
        const el =
          document.getElementById(isMobile ? `purchase-mobile-${highlightPurchaseId}` : `purchase-row-${highlightPurchaseId}`) ||
          document.getElementById(`purchase-row-${highlightPurchaseId}`) ||
          document.getElementById(`purchase-mobile-${highlightPurchaseId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 250);
      const clearTimer = setTimeout(() => {
        setActiveHighlightId((prev) => (prev === highlightPurchaseId ? null : prev));
      }, 2250);
      return () => {
        clearTimeout(scrollTimer);
        clearTimeout(clearTimer);
      };
    }
  }, [highlightPurchaseId, purchases.length]);

  // Creation State
  const [purchaseType, setPurchaseType] = useState<'INVOICE' | 'EXPENSE'>('INVOICE');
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
  const [receiptFileUrl, setReceiptFileUrl] = useState('');
  const [receiptFiles, setReceiptFiles] = useState<{ url: string; amount: number | null; merchant?: string | null; documentType?: string | null }[]>([]);
  const [receiptVerifyError, setReceiptVerifyError] = useState('');
  const [isUploadingReceipt, setIsUploadingReceipt] = useState(false);
  const [purchaseDepartment, setPurchaseDepartment] = useState<'KIPIA' | 'ELECTRIC' | 'GENERAL'>(
    currentUser?.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(currentUser?.department || '')
      ? currentUser.department
      : 'GENERAL'
  );
  const [purchaseItems, setPurchaseItems] = useState<{ name: string; quantity: number; unit: string; price?: number }[]>([]);
  const [isParsingSpec, setIsParsingSpec] = useState(false);
  const [parseProgress, setParseProgress] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [replaceOfficeTarget, setReplaceOfficeTarget] = useState<{ kind: 'main' | 'subinvoice'; id: number } | null>(null);
  const replaceOfficeInputRef = useRef<HTMLInputElement>(null);
  const resultsListRef = useRef<HTMLDivElement>(null);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [showMobileExtraFilters, setShowMobileExtraFilters] = useState(false);

  const scrollToResultsOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setTimeout(() => {
        resultsListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  // Convert Cashless -> Cash / Reimbursement Modal State
  const [convertCashModalPurchase, setConvertCashModalPurchase] = useState<any>(null);
  const [cashMode, setCashMode] = useState<'SUPPLY_CASH' | 'REIMBURSEMENT'>('REIMBURSEMENT');
  const [cashAmount, setCashAmount] = useState('');
  const [cashReceiptUrl, setCashReceiptUrl] = useState('');
  const [cashReimburseUserId, setCashReimburseUserId] = useState('');
  const [isUploadingCashReceipt, setIsUploadingCashReceipt] = useState(false);
  const [isSubmittingConvertCash, setIsSubmittingConvertCash] = useState(false);

  const openConvertToCashModal = (p: any) => {
    setConvertCashModalPurchase(p);
    setCashMode(role === 'SUPPLY' ? 'SUPPLY_CASH' : 'REIMBURSEMENT');
    setCashAmount(p.amount && Number(p.amount) > 0 ? String(p.amount) : '');
    setCashReceiptUrl(p.receiptFileUrl || '');
    setCashReimburseUserId(String(p.requesterId || currentUser?.id || ''));
  };

  const handleConvertToCashSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertCashModalPurchase) return;
    if (cashMode === 'REIMBURSEMENT' && (!cashReceiptUrl.trim() || !cashAmount || Number(cashAmount) <= 0)) {
      showToast('Для возмещения за свой счёт прикрепите чек и укажите сумму', 'error');
      return;
    }
    setIsSubmittingConvertCash(true);
    try {
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({
          id: convertCashModalPurchase.id,
          action: 'CONVERT_TO_CASH',
          cashMode,
          amount: cashAmount ? Number(cashAmount) : undefined,
          receiptFileUrl: cashReceiptUrl.trim() || undefined,
          reimburseUserId: cashMode === 'REIMBURSEMENT' && cashReimburseUserId ? Number(cashReimburseUserId) : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось перевести заявку на наличные', 'error');
        return;
      }
      showToast('✅ Заявка переведена в режим «Наличные / Подотчёт»', 'success');
      setConvertCashModalPurchase(null);
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при смене режима', 'error');
    } finally {
      setIsSubmittingConvertCash(false);
    }
  };

  const isOfficeInvoiceUrl = (url?: string | null) =>
    Boolean(url && /\.(xlsx?|docx?)(\?|#|$)/i.test(url.trim()));

  const handleReplaceOfficePdfFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    const target = replaceOfficeTarget;
    e.target.value = '';
    if (!f || !target) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') {
      showToast('Выберите PDF-файл (.pdf)', 'error');
      return;
    }
    const key = `replace_pdf_${target.kind}_${target.id}`;
    setLoadingKey(key);
    try {
      const pdfUrl = await uploadFileCompressed(f, 'invoices', getAuthHeaders());
      const res = await fetch('/api/purchases/replace-office-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ kind: target.kind, id: target.id, fileUrl: pdfUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось заменить файл на PDF', 'error');
        return;
      }
      showToast('✅ Файл заменён на PDF, слепок со штампами сформирован', 'success');
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка загрузки PDF', 'error');
    } finally {
      setLoadingKey(null);
      setReplaceOfficeTarget(null);
    }
  };

  useEffect(() => {
    if (!showCreateModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowCreateModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCreateModal]);

  // Filters State
  const [statusFilter, setStatusFilter] = useState<string>(
    initialStatusFilter || (currentUser?.role === 'SUPPLY' ? 'SUPPLY_ALL' : 'ALL')
  );

  useEffect(() => {
    if (initialStatusFilter) {
      setStatusFilter(initialStatusFilter);
      setPage(1);
    }
  }, [initialStatusFilter]);
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [disciplineFilter, setDisciplineFilter] = useState<string>('ALL');
  const [projectFilter, setProjectFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Supply Processing Modal State
  const [supplyModalPurchase, setSupplyModalPurchase] = useState<any>(null);
  const [supplySupplierName, setSupplySupplierName] = useState('');
  const [supplyInvoiceNumber, setSupplyInvoiceNumber] = useState('');
  const [supplyInvoiceDate, setSupplyInvoiceDate] = useState('');
  const [supplyAmount, setSupplyAmount] = useState('');
  const [supplyDeliveryDate, setSupplyDeliveryDate] = useState('');
  const [supplyComment, setSupplyComment] = useState('');
  const [supplyInvoiceFileUrl, setSupplyInvoiceFileUrl] = useState('');
  const [supplyInvoiceFile, setSupplyInvoiceFile] = useState<File | null>(null);
  const [supplyFirstTime, setSupplyFirstTime] = useState(false);
  const [supplyEdoAddress, setSupplyEdoAddress] = useState('');
  const [supplyEdoEmail, setSupplyEdoEmail] = useState('');
  const [supplyPoaEmployee, setSupplyPoaEmployee] = useState('');
  const [supplyPoaMethod, setSupplyPoaMethod] = useState<'STANDARD' | 'EDO'>('STANDARD');
  const [supplyReadinessType, setSupplyReadinessType] = useState<'IN_STOCK' | 'IN_PRODUCTION' | 'ON_ORDER'>('IN_STOCK');
  const [isParsingInvoice, setIsParsingInvoice] = useState(false);
  const supplyFileInputRef = useRef<HTMLInputElement>(null);

  // Edit State
  const [editingPurchase, setEditingPurchase] = useState<any>(null);

  // POA (Доверенность Д-1) Modal State
  const [poaModalPurchase, setPoaModalPurchase] = useState<any>(null);
  const [poaNumber, setPoaNumber] = useState('');
  const [poaDate, setPoaDate] = useState('');
  const [poaIssuedTo, setPoaIssuedTo] = useState('');
  const [poaFileUrl, setPoaFileUrl] = useState('');
  const [poaIsEdo, setPoaIsEdo] = useState(false);

  // Expanded Items & Multi-Invoice Modal State
  const [expandedPurchaseIds, setExpandedPurchaseIds] = useState<number[]>([]);
  const [multiInvoiceModalPurchase, setMultiInvoiceModalPurchase] = useState<any>(null);
  const [multiInvSupplier, setMultiInvSupplier] = useState('');
  const [multiInvNumber, setMultiInvNumber] = useState('');
  const [multiInvAmount, setMultiInvAmount] = useState('');
  const [multiInvFileUrl, setMultiInvFileUrl] = useState('');
  const [multiInvItemIds, setMultiInvItemIds] = useState<number[]>([]);
  const [multiInvFirstTime, setMultiInvFirstTime] = useState(false);
  const [multiInvEdoAddress, setMultiInvEdoAddress] = useState('');
  const [multiInvEdoEmail, setMultiInvEdoEmail] = useState('');
  const [multiInvPoaEmployee, setMultiInvPoaEmployee] = useState('');
  const [multiInvPoaMethod, setMultiInvPoaMethod] = useState<'STANDARD' | 'EDO'>('STANDARD');
  const [multiInvDeliveryDate, setMultiInvDeliveryDate] = useState('');
  const [multiInvReadinessType, setMultiInvReadinessType] = useState<'IN_STOCK' | 'IN_PRODUCTION' | 'ON_ORDER'>('IN_STOCK');
  const [multiInvComment, setMultiInvComment] = useState('');

  // Warehouse Delivery Note & In-Transit Modals State
  const [deliveryModalPurchase, setDeliveryModalPurchase] = useState<any>(null);
  const [deliveryNoteUrl, setDeliveryNoteUrl] = useState('');
  const [deliveryComment, setDeliveryComment] = useState('');
  const [closingDocFiles, setClosingDocFiles] = useState<Record<number, string>>({});
  const [isUploadingClosingDocId, setIsUploadingClosingDocId] = useState<number | null>(null);
  const [deliveryWaybillNumber, setDeliveryWaybillNumber] = useState('');
  const [deliveryItemQtys, setDeliveryItemQtys] = useState<Record<number, string>>({});
  const [actModalPurchase, setActModalPurchase] = useState<any>(null);
  const [actFileUrl, setActFileUrl] = useState('');
  const [actNumber, setActNumber] = useState('');
  const [actIsEdo, setActIsEdo] = useState(false);
  const [isUploadingAct, setIsUploadingAct] = useState(false);
  const [inTransitModalPurchase, setInTransitModalPurchase] = useState<any>(null);
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [inlineDeliveryDates, setInlineDeliveryDates] = useState<Record<number, string>>({});
  const [replaceInvModal, setReplaceInvModal] = useState<{
    kind: 'main' | 'sub';
    purchaseId: number;
    invoiceId?: number;
    fileUrl: string;
    amount: string;
    supplierName: string;
    invoiceNumber: string;
    comment: string;
    wasApproved: boolean;
  } | null>(null);
  const [isReplacingInvFile, setIsReplacingInvFile] = useState(false);
  const [isSavingReplaceInv, setIsSavingReplaceInv] = useState(false);
  const [previewFile, setPreviewFile] = useState<{
    url: string;
    title: string;
    downloadUrl?: string;
    fallbackUrl?: string;
    approvalStamp?: {
      approvedBy: string;
      date?: string;
      projectName?: string;
      poaEmployeeName?: string | null;
      poaDeliveryMethod?: string | null;
      supplierEdoAddress?: string | null;
    } | null;
  } | null>(null);

  // Print Ref
  const purchasePrintRef = useRef(null);
  const [activePurchaseForPrint, setActivePurchaseForPrint] = useState<any>(null);
  const handlePrintPurchase = useReactToPrint({
    contentRef: purchasePrintRef,
    documentTitle: 'Zayavka_Na_Rashody',
    pageStyle: PRINT_PAGE_STYLE,
  });

  const generatePurchasePDF = (purchase: any) => {
    setActivePurchaseForPrint(purchase);
    setTimeout(() => {
      handlePrintPurchase();
    }, 100);
  };

  const pass = typeof window !== 'undefined' ? localStorage.getItem('ae_admin_password') : '';

  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = Number(localStorage.getItem('ae_purchases_limit'));
      if ([15, 25, 50, 100].includes(saved)) return saved;
      return window.innerWidth < 768 ? 15 : 25;
    }
    return 25;
  });
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [filterProjectId, setFilterProjectId] = useState<string>('ALL');
  const [filterEmployeeId, setFilterEmployeeId] = useState<string>('ALL');
  const [filterApprovedById, setFilterApprovedById] = useState<string>('ALL');
  const [showFullArchive, setShowFullArchive] = useState<boolean>(false);

  const fetchData = async () => {
    if (!pass && !currentUser) { setIsLoading(false); return; }
    setIsLoading(true);
    try {
      const headers = { 
        'x-auth-password': pass || '',
        'x-auth-login': localStorage.getItem('ae_auth_login') || currentUser?.login || ''
      };
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', String(limit));
      if (filterProjectId !== 'ALL') params.set('projectId', filterProjectId);
      if (filterEmployeeId !== 'ALL') params.set('employeeId', filterEmployeeId);
      if (['ADMIN', 'CHIEF_ACCOUNTANT'].includes(role) && filterApprovedById !== 'ALL') {
        params.set('approvedById', filterApprovedById);
      }
      if (searchQuery.trim()) params.set('search', searchQuery.trim());
      if (showFullArchive) params.set('includeArchive', '1');
      if (
        ['SUPPLY_ALL', 'NEW', 'PENDING_GIP', 'SUPPLY', 'IN_SUPPLY', 'GIP_INVOICE', 'PENDING_PAYMENT_APPROVAL', 'ACCOUNTANT', 'APPROVED_FOR_PAYMENT', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'RECEIVED_PENDING_DOCS', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED', 'REJECTED'].includes(
          statusFilter
        )
      ) {
        params.set('status', statusFilter);
      }

      const res = await fetch(`/api/purchases?${params.toString()}`, { headers });
      const pRes = await res.json();

      if (Array.isArray(pRes)) {
        setPurchases(pRes);
        setTotalCount(pRes.length);
        setTotalPages(1);
      } else if (pRes && Array.isArray(pRes.items)) {
        setPurchases(pRes.items);
        setTotalCount(Number(pRes.totalCount) || 0);
        setTotalPages(Number(pRes.totalPages) || 1);
        if (pRes.statusCounts && typeof pRes.statusCounts === 'object') {
          setStatusCounts(pRes.statusCounts);
        }
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    setPage(1);
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    fetchData();
  }, [pass, page, limit, filterProjectId, filterEmployeeId, filterApprovedById, statusFilter, searchQuery, showFullArchive]);

  const handlePurchaseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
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
      const res = await fetch('/api/purchases', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json', 
          'x-auth-password': pass || '', 
          'x-auth-login': localStorage.getItem('ae_auth_login') || currentUser?.login || '' 
        },
        body: JSON.stringify({
          type: purchaseType,
          discipline: purchaseDiscipline,
          title: purchaseTitle,
          amount: purchaseAmount ? Number(purchaseAmount) : 0,
          projectId: purchaseProject,
          fileUrl: purchaseFileUrl,
          directToDirector: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector,
          invoiceFileUrl: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector ? directInvoiceFileUrl : undefined,
          supplierName: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector ? (directSupplierName.trim() || undefined) : undefined,
          supplierBin: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector ? (directSupplierBin.trim() || undefined) : undefined,
          invoiceNumber: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector ? (directInvoiceNumber.trim() || undefined) : undefined,
          invoiceDate: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector ? (directInvoiceDate || undefined) : undefined,
          invoiceComment: directInvoiceComment.trim() || undefined,
          expectedDeliveryDate: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector ? (directDeliveryDate || undefined) : undefined,
          readinessType: ['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && directToDirector ? directReadinessType : undefined,
          isFirstTimeSupplier: isService ? false : isFirstTimeSupplier,
          supplierEdoAddress: !isService && (isFirstTimeSupplier || poaDeliveryMethod === 'EDO') ? (supplierEdoAddress.trim() || undefined) : undefined,
          edoEmail: poaDeliveryMethod === 'EDO' ? (edoEmail.trim() || undefined) : undefined,
          poaEmployeeId: isService ? undefined : (users.find((u: any) => u.name === poaEmployeeName)?.id || undefined),
          poaEmployeeName: isService ? undefined : (poaEmployeeName || undefined),
          poaDeliveryMethod,
          isService: isReimbursement ? false : isService,
          department: purchaseDepartment,
          isReimbursement,
          receiptFileUrl: isReimbursement ? (receiptFiles[0]?.url || receiptFileUrl.trim()) : undefined,
          receiptFileUrls: isReimbursement ? receiptFiles.map(r => r.url) : undefined,
          requesterId: currentUser?.id && currentUser.id > 0 && currentUser.id !== 999 ? currentUser.id : undefined,
          items: isReimbursement ? [] : purchaseItems.filter(item => item.name.trim().length > 0)
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось создать заявку', 'error');
        return;
      }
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
      setReceiptFileUrl('');
      setReceiptFiles([]);
      setReceiptVerifyError('');
      setPurchaseDepartment(
        currentUser?.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(currentUser?.department || '')
          ? currentUser.department
          : 'GENERAL'
      );
      setPurchaseItems([]);
      showToast('✅ Заявка успешно создана', 'success');
      setShowCreateModal(false);
      setUploadedFiles([]);
      setStatusFilter('ALL');
      if (fileInputRef.current) fileInputRef.current.value = '';
      await fetchData();
    } catch (e: any) {
      console.error(e);
      alert('Ошибка сети при создании заявки: ' + (e?.message || 'Неизвестная ошибка'));
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const selected = Array.from(e.target.files);
      setUploadedFiles(prev => {
        const existingKeys = new Set(prev.map(f => `${f.name}_${f.size}`));
        const uniqueNew = selected.filter(f => !existingKeys.has(`${f.name}_${f.size}`));
        return [...prev, ...uniqueNew];
      });
      e.target.value = '';
    }
  };

  const handleRemoveUploadedFile = (idx: number) => {
    setUploadedFiles(prev => prev.filter((_, i) => i !== idx));
  };

  const handleDirectInvoiceFileUpload = async (f: File) => {
    setIsParsingDirectInvoice(true);
    try {
      const url = await uploadFileCompressed(f, 'invoices', getAuthHeaders());
      setDirectInvoiceFileUrl(url);

      const formData = new FormData();
      formData.append('file', f);
      const res = await fetch('/api/purchases/parse-invoice', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: formData,
      });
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

  const handleParseSpec = async () => {
    if (uploadedFiles.length === 0 && !purchaseFileUrl.trim()) {
      alert('Пожалуйста, вставьте ссылку на Google Диск / Таблицу или прикрепите хотя бы один файл для распознавания');
      return;
    }

    setIsParsingSpec(true);
    setParseProgress('');
    const collectedItems: { name: string; quantity: number; unit: string; price?: number }[] = [];
    const errors: string[] = [];

    try {
      // 1. Обрабатываем все выбранные локальные файлы по очереди
      for (let i = 0; i < uploadedFiles.length; i++) {
        const file = uploadedFiles[i];
        setParseProgress(`⏳ Файл ${i + 1}/${uploadedFiles.length}: ${file.name.length > 16 ? file.name.slice(0, 14) + '...' : file.name}`);
        try {
          const formData = new FormData();
          formData.append('file', file);
          const res = await fetch('/api/purchases/parse-spec', {
            method: 'POST',
            headers: {
              'x-auth-password': pass || '',
              'x-auth-login': localStorage.getItem('ae_auth_login') || ''
            },
            body: formData
          });
          const data = await res.json();
          if (!res.ok) {
            errors.push(`${file.name}: ${data.error || 'Ошибка распознавания'}`);
          } else if (Array.isArray(data.items) && data.items.length > 0) {
            collectedItems.push(...data.items);
          } else {
            errors.push(`${file.name}: позиции не найдены`);
          }
        } catch (fileErr: any) {
          errors.push(`${file.name}: ${fileErr?.message || 'Ошибка сети'}`);
        }
      }

      // 2. Если также указана ссылка на Google Диск — обрабатываем и её
      if (purchaseFileUrl.trim()) {
        setParseProgress('⏳ Читаю ссылку Google Диск...');
        try {
          const res = await fetch('/api/purchases/parse-spec', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-auth-password': pass || '',
              'x-auth-login': localStorage.getItem('ae_auth_login') || ''
            },
            body: JSON.stringify({ googleDriveUrl: purchaseFileUrl.trim() })
          });
          const data = await res.json();
          if (!res.ok) {
            errors.push(`Ссылка Google Диск: ${data.error || 'Ошибка распознавания'}`);
          } else if (Array.isArray(data.items) && data.items.length > 0) {
            collectedItems.push(...data.items);
          } else if (uploadedFiles.length === 0) {
            errors.push('По ссылке позиции ТМЦ не найдены');
          }
        } catch (urlErr: any) {
          errors.push(`Ссылка Google Диск: ${urlErr?.message || 'Ошибка сети'}`);
        }
      }

      if (collectedItems.length > 0) {
        setPurchaseItems(prev => [...prev, ...collectedItems]);
        if (!purchaseTitle) {
          const firstItem = collectedItems[0]?.name || 'ТМЦ';
          setPurchaseTitle(`Закупка: ${firstItem.slice(0, 45)}${collectedItems.length > 1 ? ` (+${collectedItems.length - 1} поз.)` : ''}`);
        }
      }

      if (errors.length > 0) {
        alert(
          (collectedItems.length > 0
            ? `Добавлено позиций: ${collectedItems.length}.\n\nНе удалось полностью обработать:\n`
            : 'Не удалось распознать позиции:\n') + errors.join('\n')
        );
      } else if (collectedItems.length === 0) {
        alert('ИИ не обнаружил позиций ТМЦ в документах. Проверьте содержимое файлов.');
      }
    } catch (err: any) {
      console.error('handleParseSpec error:', err);
      alert('Сбой при обращении к сервису распознавания: ' + (err?.message || 'Неизвестная ошибка'));
    } finally {
      setIsParsingSpec(false);
      setParseProgress('');
    }
  };

  const handleAddItemRow = () => {
    setPurchaseItems(prev => [...prev, { name: '', quantity: 1, unit: 'шт' }]);
  };

  const handleUpdateItemRow = (index: number, field: string, val: any) => {
    setPurchaseItems(prev => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: val };
      return next;
    });
  };

  const handleRemoveItemRow = (index: number) => {
    setPurchaseItems(prev => prev.filter((_, i) => i !== index));
  };

  const handleClearItems = () => {
    if (purchaseItems.length === 0 || window.confirm('Очистить все распознанные позиции?')) {
      setPurchaseItems([]);
    }
  };

  const updatePurchaseStatus = async (id: number, status: string, extraData: any = {}, actionKey?: string) => {
    const key = actionKey || `pur_${id}_${status}`;
    if (loadingKey === key) return;

    const isFieldOnlyUpdate =
      key.startsWith('poa_') ||
      key.startsWith('edo_addr_') ||
      key.startsWith('edo_email_') ||
      key.startsWith('delivery_date_');
    if (!isFieldOnlyUpdate && !extraData?.skipConfirm) {
      const statusLabels: Record<string, string> = {
        IN_SUPPLY: 'взять заявку в работу снабжения',
        PENDING_PAYMENT_APPROVAL: 'передать заявку на утверждение Директору',
        APPROVED_FOR_PAYMENT: 'утвердить счет / возмещение к оплате',
        PAID_AND_ORDERED: 'подтвердить оплату / перечисление',
        PAID: 'подтвердить оплату',
        APPROVED_EXPENSE: 'одобрить чек подотчета',
        PAID_EXPENSE: 'подтвердить выплату подотчета',
        IN_TRANSIT: 'перевести заявку в статус «В пути»',
        DELIVERED: 'подтвердить приемку ТМЦ на склад',
        COMPLETED: 'завершить заявку',
        REJECTED: 'отклонить заявку',
      };
      const actionLabel = statusLabels[status] || `перевести заявку в статус ${status}`;
      if (!window.confirm(`Подтвердите действие: ${actionLabel} (Заявка #${id})?`)) {
        return;
      }
    }

    setLoadingKey(key);
    try {
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: { 
          'Content-Type': 'application/json', 
          'x-admin-password': pass || '', 
          'x-auth-password': pass || '', 
          'x-auth-login': localStorage.getItem('ae_auth_login') || '' 
        },
        body: JSON.stringify({ id, ...(isFieldOnlyUpdate ? {} : { status }), ...extraData })
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Ошибка при обновлении статуса', 'error');
        return;
      }
      setConfirmedKey(key);
      showToast('✅ Статус заявки обновлен', 'success');
      setTimeout(() => setConfirmedKey((prev) => (prev === key ? null : prev)), 1800);
      fetchData();
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при обновлении статуса', 'error');
    } finally {
      setLoadingKey(null);
    }
  };

  const handleApproveInvoice = async (p: any) => {
    let pinCode: string | undefined = undefined;
    if (p.amount >= 500000) {
      const enteredPin = window.prompt(`🔒 Крупная сумма счета (${formatMoney(p.amount)} превышает 500 000 ₸).\nВведите ваш персональный 4-значный ПИН-код для подтверждения:`);
      if (!enteredPin) return;
      pinCode = enteredPin.trim();
    }
    await updatePurchaseStatus(p.id, 'APPROVED_FOR_PAYMENT', { pinCode }, `pur_${p.id}_APPROVED_FOR_PAYMENT`);
  };

  // Open Supply Modal
  const openSupplyModal = (p: any) => {
    setSupplyModalPurchase(p);
    setSupplySupplierName(p.supplierName || '');
    setSupplyFirstTime(Boolean(p.isFirstTimeSupplier));
    setSupplyEdoAddress(p.supplierEdoAddress || '');
    setSupplyEdoEmail(p.edoEmail || '');
    setSupplyPoaEmployee(p.poaEmployeeName || '');
    setSupplyPoaMethod(p.poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD');
    setSupplyReadinessType((['IN_STOCK', 'IN_PRODUCTION', 'ON_ORDER'].includes(p.readinessType) ? p.readinessType : 'IN_STOCK') as any);
    setSupplyInvoiceNumber(p.invoiceNumber || '');
    setSupplyInvoiceDate(p.invoiceDate ? p.invoiceDate.split('T')[0] : '');
    setSupplyAmount(p.amount ? String(p.amount) : '');
    setSupplyDeliveryDate(p.plannedDeliveryDate ? p.plannedDeliveryDate.split('T')[0] : '');
    setSupplyComment(p.supplyComment || '');
    setSupplyInvoiceFileUrl(p.invoiceFileUrl || '');
    setSupplyInvoiceFile(null);
    if (supplyFileInputRef.current) supplyFileInputRef.current.value = '';
  };

  const getAuthHeaders = () => ({
    'x-admin-password': pass || '',
    'x-auth-password': pass || '',
    'x-auth-login': localStorage.getItem('ae_auth_login') || currentUser?.login || ''
  });

  const handleSupplyFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const rawFile = e.target.files[0];
      if (/\.(xlsx?|docx?)$/i.test(rawFile.name)) {
        e.target.value = '';
        showToast('Загрузка счетов в формате Excel и Word запрещена. Сохраните счёт в PDF (Файл → Сохранить как PDF) или прикрепите фото/скан', 'error');
        return;
      }
      const file = await compressImageIfNeeded(rawFile);
      setSupplyInvoiceFile(file);
      const uploadedUrl = await uploadFileCompressed(file, 'invoices', getAuthHeaders());
      setSupplyInvoiceFileUrl(uploadedUrl);
      showToast('📎 Счет загружен в облако', 'info');
    }
  };

  const handleParseSupplyInvoice = async () => {
    const hasLink = supplyInvoiceFileUrl.trim() && !supplyInvoiceFileUrl.startsWith('data:');
    if (!supplyInvoiceFile && !hasLink) {
      alert('Прикрепите файл счета (PDF/фото) или вставьте ссылку на Google Диск');
      return;
    }
    setIsParsingInvoice(true);
    try {
      let res: Response;
      if (supplyInvoiceFile) {
        const formData = new FormData();
        formData.append('file', supplyInvoiceFile);
        res = await fetch('/api/purchases/parse-invoice', {
          method: 'POST',
          headers: {
            'x-auth-password': pass || '',
            'x-auth-login': localStorage.getItem('ae_auth_login') || ''
          },
          body: formData
        });
      } else {
        res = await fetch('/api/purchases/parse-invoice', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-auth-password': pass || '',
            'x-auth-login': localStorage.getItem('ae_auth_login') || ''
          },
          body: JSON.stringify({ googleDriveUrl: supplyInvoiceFileUrl.trim() })
        });
      }
      const result = await res.json();
      if (!res.ok) {
        alert(result.error || 'Не удалось распознать счет');
        return;
      }
      const d = result.data || {};
      if (d.supplierName) setSupplySupplierName(d.supplierName);
      if (d.invoiceNumber) setSupplyInvoiceNumber(d.invoiceNumber);
      if (d.invoiceDate) setSupplyInvoiceDate(d.invoiceDate);
      if (d.amount > 0) setSupplyAmount(String(d.amount));
      if (d.comment && !supplyComment) setSupplyComment(d.comment);
    } catch (err: any) {
      alert('Ошибка при распознавании счета: ' + (err?.message || 'Неизвестная ошибка'));
    } finally {
      setIsParsingInvoice(false);
    }
  };

  const handleSupplyModalSubmit = async (targetStatus: string) => {
    if (!supplyModalPurchase) return;
    try {
      await updatePurchaseStatus(supplyModalPurchase.id, targetStatus, {
        supplierName: supplySupplierName,
        isFirstTimeSupplier: supplyModalPurchase.isService ? false : supplyFirstTime,
        supplierEdoAddress: !supplyModalPurchase.isService && (supplyFirstTime || supplyPoaMethod === 'EDO') ? (supplyEdoAddress.trim() || null) : null,
        edoEmail: supplyPoaMethod === 'EDO' ? (supplyEdoEmail.trim() || null) : null,
        poaEmployeeId: supplyModalPurchase.isService ? null : (users.find((u: any) => u.name === supplyPoaEmployee)?.id || null),
        poaEmployeeName: supplyModalPurchase.isService ? null : (supplyPoaEmployee || null),
        poaDeliveryMethod: supplyPoaMethod,
        readinessType: supplyReadinessType,
        invoiceNumber: supplyInvoiceNumber,
        invoiceDate: supplyInvoiceDate || null,
        amount: Number(supplyAmount) || 0,
        plannedDeliveryDate: supplyDeliveryDate || null,
        expectedDeliveryDate: supplyDeliveryDate || null,
        supplyComment: supplyComment,
        invoiceFileUrl: supplyInvoiceFileUrl
      });
      setSupplyModalPurchase(null);
    } catch (e) {
      console.error(e);
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPurchase) return;
    try {
      const poaEmpName = editingPurchase.poaEmployeeName ? String(editingPurchase.poaEmployeeName).trim() : null;
      const poaEmpId = poaEmpName ? (users.find((u: any) => u.name === poaEmpName)?.id || editingPurchase.poaEmployeeId || null) : null;
      const poaMethod = editingPurchase.poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD';
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: { 
          'Content-Type': 'application/json', 
          'x-admin-password': pass || '', 
          'x-auth-password': pass || '', 
          'x-auth-login': localStorage.getItem('ae_auth_login') || '' 
        },
        body: JSON.stringify({ 
          id: editingPurchase.id, 
          title: editingPurchase.title,
          discipline: editingPurchase.discipline || 'GENERAL',
          isService: Boolean(editingPurchase.isService),
          amount: editingPurchase.amount,
          projectId: editingPurchase.projectId || null,
          fileUrl: editingPurchase.fileUrl,
          supplierName: editingPurchase.supplierName,
          invoiceNumber: editingPurchase.invoiceNumber,
          supplyComment: editingPurchase.supplyComment ?? null,
          invoiceComment: editingPurchase.invoiceComment ?? null,
          poaDeliveryMethod: poaMethod,
          edoEmail: poaMethod === 'EDO' ? (editingPurchase.edoEmail ? String(editingPurchase.edoEmail).trim() : null) : null,
          ...(editingPurchase.isService
            ? {}
            : {
                poaEmployeeId: poaEmpId,
                poaEmployeeName: poaEmpName,
                poaIsEdo: poaMethod === 'EDO',
                supplierEdoAddress: poaMethod === 'EDO' ? (editingPurchase.supplierEdoAddress || null) : null,
              }),
          ...(Array.isArray(editingPurchase.items) ? { items: editingPurchase.items } : {}),
          ...(role === 'ADMIN' ? { status: editingPurchase.status, manualStatusOverride: true } : {}),
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось сохранить изменения', 'error');
        return;
      }
      showToast('✅ Заявка обновлена', 'success');
      setEditingPurchase(null);
      fetchData();
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при сохранении заявки', 'error');
    }
  };

  const openPoaModal = (p: any) => {
    setPoaModalPurchase(p);
    setPoaNumber(p.poaNumber || '');
    setPoaDate(p.poaDate ? new Date(p.poaDate).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]);
    setPoaIssuedTo(p.poaIssuedTo || p.poaEmployeeName || p.supplyUser?.name || '');
    setPoaFileUrl(p.poaFileUrl || '');
    setPoaIsEdo(p.poaIsEdo !== undefined && p.poaIsEdo !== null ? Boolean(p.poaIsEdo) : p.poaDeliveryMethod === 'EDO');
  };

  const handlePoaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poaModalPurchase) return;
    if (!poaIsEdo && !poaFileUrl.trim() && !poaNumber.trim()) {
      showToast('Прикрепите скан доверенности Д-1 или укажите номер', 'error');
      return;
    }
    const key = `poa_${poaModalPurchase.id}`;
    if (loadingKey === key) return;
    setLoadingKey(key);
    try {
      const nextStatus = ['PAID', 'PAID_AND_ORDERED'].includes(poaModalPurchase.status)
        ? 'POA_ISSUED'
        : poaModalPurchase.status;
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': pass || '',
          'x-auth-password': pass || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || ''
        },
        body: JSON.stringify({
          id: poaModalPurchase.id,
          status: nextStatus,
          poaNumber: poaNumber.trim() || null,
          poaDate: poaDate || null,
          poaIssuedTo: poaIssuedTo.trim() || null,
          poaFileUrl: poaIsEdo ? null : (poaFileUrl.trim() || null),
          poaIsEdo,
        })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Не удалось сохранить доверенность', 'error');
        return;
      }
      showToast(poaIsEdo ? '📡 Доверенность Д-1 (ЭДО) оформлена' : '📜 Доверенность Д-1 оформлена', 'success');
      setPoaModalPurchase(null);
      fetchData();
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingKey(null);
    }
  };

  const toggleExpandPurchase = (id: number) => {
    setExpandedPurchaseIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleMarkItemFromStock = async (purchaseId: number, itemId: number) => {
    const key = `item_stock_${itemId}`;
    if (loadingKey === key) return;
    setLoadingKey(key);
    try {
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': pass || '',
          'x-auth-password': pass || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || ''
        },
        body: JSON.stringify({ id: purchaseId, action: 'MARK_ITEM_FROM_STOCK', itemId })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Ошибка списания со склада', 'error');
        return;
      }
      showToast('📦 Позиция закрыта со склада', 'success');
      fetchData();
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingKey(null);
    }
  };

  const openMultiInvoiceModal = (p: any) => {
    setMultiInvoiceModalPurchase(p);
    setMultiInvSupplier('');
    setMultiInvNumber('');
    setMultiInvAmount('');
    setMultiInvFileUrl('');
    setMultiInvFirstTime(Boolean(p.isFirstTimeSupplier));
    setMultiInvEdoAddress(p.supplierEdoAddress || '');
    setMultiInvEdoEmail(p.edoEmail || '');
    setMultiInvPoaEmployee(p.poaEmployeeName || '');
    setMultiInvPoaMethod(p.poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD');
    setMultiInvReadinessType((['IN_STOCK', 'IN_PRODUCTION', 'ON_ORDER'].includes(p.readinessType) ? p.readinessType : 'IN_STOCK') as any);
    setMultiInvDeliveryDate(
      p.expectedDeliveryDate
        ? new Date(p.expectedDeliveryDate).toISOString().split('T')[0]
        : (p.plannedDeliveryDate ? new Date(p.plannedDeliveryDate).toISOString().split('T')[0] : '')
    );
    const pendingIds = (p.items || []).filter((it: any) => it.sourceType === 'PENDING').map((it: any) => it.id);
    setMultiInvItemIds(pendingIds);
    setMultiInvComment('');
  };

  const handleCreateMultiInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!multiInvoiceModalPurchase) return;
    const key = `multi_inv_create_${multiInvoiceModalPurchase.id}`;
    if (loadingKey === key) return;
    setLoadingKey(key);
    try {
      const res = await fetch('/api/purchases/invoices', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': pass || '',
          'x-auth-password': pass || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || ''
        },
        body: JSON.stringify({
          purchaseId: multiInvoiceModalPurchase.id,
          supplierName: multiInvSupplier.trim(),
          invoiceNumber: multiInvNumber.trim(),
          amount: Number(multiInvAmount),
          fileUrl: multiInvFileUrl.trim() || null,
          itemIds: multiInvItemIds,
          isFirstTimeSupplier: multiInvoiceModalPurchase.isService ? false : multiInvFirstTime,
          supplierEdoAddress: !multiInvoiceModalPurchase.isService && (multiInvFirstTime || multiInvPoaMethod === 'EDO') ? (multiInvEdoAddress.trim() || null) : null,
        edoEmail: multiInvPoaMethod === 'EDO' ? (multiInvEdoEmail.trim() || null) : null,
          poaEmployeeId: multiInvoiceModalPurchase.isService ? null : (users.find((u: any) => u.name === multiInvPoaEmployee)?.id || null),
          poaEmployeeName: multiInvoiceModalPurchase.isService ? null : (multiInvPoaEmployee || null),
          poaDeliveryMethod: multiInvPoaMethod,
          readinessType: multiInvReadinessType,
          plannedDeliveryDate: multiInvDeliveryDate || null,
          comment: multiInvComment.trim() || null,
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Ошибка добавления счета', 'error');
        return;
      }
      showToast('✅ Счет на оплату добавлен', 'success');
      setMultiInvoiceModalPurchase(null);
      fetchData();
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingKey(null);
    }
  };

  const canCommentInvoice = ['MANAGER', 'SUPPLY', 'ADMIN', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(currentUser?.role || '');

  const handleDeleteInvoice = async (kind: 'main' | 'sub', purchaseId: number, invoiceId?: number) => {
    if (!window.confirm('Удалить ошибочно загруженный счёт? Если это последний счёт, заявка вернётся в работу снабжению.')) return;
    try {
      const res =
        kind === 'sub' && invoiceId
          ? await fetch(`/api/purchases/invoices?invoiceId=${invoiceId}`, {
              method: 'DELETE',
              headers: getAuthHeaders(),
            })
          : await fetch('/api/purchases', {
              method: 'PATCH',
              headers: getAuthHeaders(),
              body: JSON.stringify({ id: purchaseId, action: 'DELETE_MAIN_INVOICE' }),
            });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(d.error || 'Не удалось удалить счёт', 'error');
        return;
      }
      showToast('🗑️ Счёт удалён', 'success');
      fetchData();
    } catch {
      showToast('Ошибка сети при удалении счёта', 'error');
    }
  };

  const handleSubmitReplaceInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replaceInvModal || isSavingReplaceInv) return;
    if (!replaceInvModal.fileUrl.trim()) {
      showToast('Загрузите новый файл счёта', 'error');
      return;
    }
    setIsSavingReplaceInv(true);
    try {
      const res =
        replaceInvModal.kind === 'sub' && replaceInvModal.invoiceId
          ? await fetch('/api/purchases/invoices', {
              method: 'PATCH',
              headers: getAuthHeaders(),
              body: JSON.stringify({
                invoiceId: replaceInvModal.invoiceId,
                action: 'REPLACE',
                fileUrl: replaceInvModal.fileUrl.trim(),
                amount: replaceInvModal.amount,
                supplierName: replaceInvModal.supplierName,
                invoiceNumber: replaceInvModal.invoiceNumber,
                comment: replaceInvModal.comment,
              }),
            })
          : await fetch('/api/purchases', {
              method: 'PATCH',
              headers: getAuthHeaders(),
              body: JSON.stringify({
                id: replaceInvModal.purchaseId,
                action: 'REPLACE_MAIN_INVOICE',
                invoiceFileUrl: replaceInvModal.fileUrl.trim(),
                amount: replaceInvModal.amount,
                supplierName: replaceInvModal.supplierName,
                invoiceNumber: replaceInvModal.invoiceNumber,
                invoiceComment: replaceInvModal.comment,
              }),
            });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(d.error || 'Не удалось заменить счёт', 'error');
        return;
      }
      showToast(
        replaceInvModal.wasApproved
          ? '🔄 Счёт заменён, утверждение директора сброшено'
          : '🔄 Счёт успешно заменён',
        'success'
      );
      setReplaceInvModal(null);
      fetchData();
    } catch {
      showToast('Ошибка сети при замене счёта', 'error');
    } finally {
      setIsSavingReplaceInv(false);
    }
  };

  const handleEditMainInvoiceComment = async (p: any) => {
    const next = window.prompt(`💬 Комментарий к счету (Заявка #${p.id}):`, p.invoiceComment || '');
    if (next === null) return;
    await updatePurchaseStatus(
      p.id,
      p.status,
      { invoiceComment: next.trim() || null, skipConfirm: true },
      `inv_comment_${p.id}`
    );
  };

  const handleEditMultiInvoiceComment = async (inv: any) => {
    const next = window.prompt(`💬 Комментарий к счету #${inv.id} (${inv.supplierName || 'Поставщик'}):`, inv.comment || '');
    if (next === null) return;
    try {
      const res = await fetch('/api/purchases/invoices', {
        method: 'PATCH',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId: inv.id, action: 'UPDATE_COMMENT', comment: next.trim() || null }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        showToast(d.error || 'Не удалось сохранить комментарий к счету', 'error');
        return;
      }
      showToast('💬 Комментарий к счету сохранен', 'success');
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при сохранении комментария', 'error');
    }
  };

  const handleMultiInvoiceAction = async (invoiceId: number, action: 'APPROVE' | 'PAY' | 'REJECT', amount: number) => {
    const actionText =
      action === 'APPROVE' ? 'утвердить счет к оплате' : action === 'PAY' ? 'подтвердить оплату счета' : 'отклонить счет';
    if (!window.confirm(`Подтвердите действие: ${actionText} на сумму ${amount.toLocaleString('ru-RU')} ₸?`)) return;

    let pinCode: string | undefined;
    if (action === 'APPROVE' && amount >= 500000) {
      const entered = window.prompt(`🔒 Сумма счета ${amount.toLocaleString('ru-RU')} ₸ >= 500 000 ₸. Введите 4-значный ПИН-код:`);
      if (!entered) return;
      pinCode = entered.trim();
    }
    const key = `inv_${invoiceId}_${action}`;
    if (loadingKey === key) return;
    setLoadingKey(key);
    try {
      const res = await fetch('/api/purchases/invoices', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': pass || '',
          'x-auth-password': pass || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || ''
        },
        body: JSON.stringify({ invoiceId, action, pinCode })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Ошибка обновления счета', 'error');
        return;
      }
      setConfirmedKey(key);
      showToast(action === 'PAY' ? '💳 Счет оплачен, позиции отмечены' : '✅ Счет обновлен', 'success');
      setTimeout(() => setConfirmedKey((prev) => (prev === key ? null : prev)), 1800);
      fetchData();
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingKey(null);
    }
  };

  const openDeliveryModal = (p: any) => {
    setDeliveryModalPurchase(p);
    setDeliveryNoteUrl('');
    setDeliveryWaybillNumber('');
    const init: Record<number, string> = {};
    for (const it of p.items || []) {
      const rem = Math.max(0, (Number(it.quantity) || 0) - (Number(it.deliveredQty) || 0));
      init[it.id] = String(rem);
    }
    setDeliveryItemQtys(init);
  };

  const handleDeliveryConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deliveryModalPurchase) return;
    if (!window.confirm(`Подтвердите факт приёмки ТМЦ по заявке #${deliveryModalPurchase.id}?`)) return;
    const key = `pur_${deliveryModalPurchase.id}_RECEIVE_DELIVERY`;
    if (loadingKey === key) return;
    setLoadingKey(key);
    try {
      const receivedItems = (deliveryModalPurchase.items || []).map((it: any) => ({
        itemId: it.id,
        qtyReceived: Math.max(0, Number(deliveryItemQtys[it.id]) || 0),
      }));
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: deliveryModalPurchase.id,
          action: 'RECEIVE_DELIVERY',
          waybillNumber: deliveryWaybillNumber.trim() || null,
          fileUrl: deliveryNoteUrl.trim() || null,
          comment: deliveryComment.trim() || undefined,
          receivedItems,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Ошибка при оформлении приемки', 'error');
        return;
      }
      showToast(
        data.status === 'PARTIALLY_DELIVERED'
          ? '📦 Принято частично (ожидается довоз)'
          : '📦 Товар принят по факту — ожидает подтверждения накладной в бухгалтерии',
        'success'
      );
      setDeliveryModalPurchase(null);
      setDeliveryNoteUrl('');
      setDeliveryComment('');
      fetchData();
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingKey(null);
    }
  };

  const handleConfirmClosingDocs = async (purchaseId: number, closingDocType: 'EDO' | 'PAPER_FROM_WAREHOUSE') => {
    const label = closingDocType === 'EDO' ? 'получена по ЭДО' : 'бумажная накладная сдана складовщиком';
    if (!window.confirm(`Подтвердить закрытие накладной по заявке #${purchaseId} (${label})?`)) return;
    const key = `pur_${purchaseId}_CLOSE_${closingDocType}`;
    if (loadingKey === key) return;
    setLoadingKey(key);
    try {
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: purchaseId,
          action: 'CONFIRM_CLOSING_DOCS',
          closingDocType,
          closingDocFileUrl: closingDocFiles[purchaseId] || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось закрыть накладную', 'error');
        return;
      }
      showToast(
        closingDocType === 'EDO' ? '🌐 Закрыто по ЭДО' : '📄 Бумажная накладная подтверждена',
        'success'
      );
      setClosingDocFiles((prev) => {
        const next = { ...prev };
        delete next[purchaseId];
        return next;
      });
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при закрытии документов', 'error');
    } finally {
      setLoadingKey(null);
    }
  };

  const openActModal = (p: any) => {
    setActModalPurchase(p);
    setActFileUrl(p.actFileUrl || '');
    setActNumber(p.actNumber || '');
    setActIsEdo(Boolean(p.actIsEdo));
  };

  const submitServiceAct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actModalPurchase) return;
    if (!actFileUrl.trim() && !actIsEdo) {
      showToast('Прикрепите скан/фото АВР или отметьте «АВР подписан по ЭДО»', 'error');
      return;
    }
    if (!window.confirm(`Подтвердите действие: принять услугу по АВР и закрыть заявку #${actModalPurchase.id}?`)) return;
    const k = `pur_${actModalPurchase.id}_ACCEPT_ACT`;
    setLoadingKey(k);
    try {
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({
          id: actModalPurchase.id,
          action: 'ACCEPT_SERVICE_ACT',
          actFileUrl: actFileUrl.trim() || null,
          actNumber: actNumber.trim() || null,
          actIsEdo,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Ошибка приемки услуги');
      showToast('✅ Услуга принята по АВР!', 'success');
      setActModalPurchase(null);
      setActFileUrl('');
      setActNumber('');
      setActIsEdo(false);
      await fetchData();
    } catch (err: any) {
      showToast(err.message || 'Не удалось подтвердить приемку услуги', 'error');
    } finally {
      setLoadingKey(null);
    }
  };

  const handleDeletePurchase = async (id: number) => {
    if (!window.confirm(`Вы действительно хотите отменить и удалить свою заявку №${id}? Это действие нельзя отменить.`)) return;
    try {
      const res = await fetch(`/api/purchases?id=${id}`, {
        method: 'DELETE',
        headers: { 
          'x-admin-password': pass || '', 
          'x-auth-password': pass || '', 
          'x-auth-login': localStorage.getItem('ae_auth_login') || '' 
        }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Не удалось удалить заявку', 'error');
        return;
      }
      showToast(`🗑️ Заявка №${id} удалена`, 'success');
      fetchData();
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при удалении заявки', 'error');
    }
  };

  // Helper status badge renderer
  const renderStatusBadge = (status: string, purchase?: any) => {
    let text = status;
    let dotColor = '#64748b';

    switch (status) {
      case 'PENDING_DEPARTMENT_HEAD': {
        const dLabel = purchase?.department === 'KIPIA' ? 'КИПиА' : purchase?.department === 'ELECTRIC' ? 'Электрика' : 'Напр.';
        text = `1. ОЖИДАЕТ РУК. НАПРАВЛЕНИЯ (${dLabel.toUpperCase()})`;
        dotColor = '#eab308';
        break;
      }
      case 'NEW':
      case 'PENDING_APPROVAL':
      case 'PENDING':
        text = '1. НОВАЯ ЗАЯВКА';
        dotColor = '#f59e0b';
        break;
      case 'IN_SUPPLY':
      case 'IN_PROCUREMENT':
        text = '2. В РАБОТЕ (СНАБЖЕНИЕ)';
        dotColor = '#3b82f6';
        break;
      case 'PENDING_PAYMENT_APPROVAL':
        text = '3. СЧЕТ ГОТОВ (ЖДЕТ ДИРЕКТОРА)';
        dotColor = '#a855f7';
        break;
      case 'APPROVED_FOR_PAYMENT':
      case 'APPROVED':
        text = '4. НА ОПЛАТЕ';
        dotColor = '#f97316';
        break;
      case 'PAID_AND_ORDERED':
      case 'PAID':
        text = '5. ОПЛАЧЕНО';
        dotColor = '#10b981';
        break;
      case 'IN_PRODUCTION':
        text = '🏭 ИЗГОТОВЛЕНИЕ';
        dotColor = '#f59e0b';
        break;
      case 'ON_ORDER':
        text = '⚙️ В РАБОТЕ (ПОД ЗАКАЗ)';
        dotColor = '#a855f7';
        break;
      case 'AWAITING_ACT':
        text = '5. ОПЛАЧЕНО / ОЖИДАЕТ АВР';
        dotColor = '#f59e0b';
        break;
      case 'COMPLETED':
        text = purchase?.isReimbursement ? '✅ ВОЗМЕЩЕНО СОТРУДНИКУ' : '✅ ПРИНЯТО ПО АВР';
        dotColor = '#10b981';
        break;
      case 'POA_ISSUED':
        text = '5. ДОВЕРЕННОСТЬ Д-1 ВЫДАНА';
        dotColor = '#8b5cf6';
        break;
      case 'IN_TRANSIT':
        text = '6. В ПУТИ';
        dotColor = '#3b82f6';
        break;
      case 'PARTIALLY_DELIVERED':
        text = '6. ЧАСТИЧНО НА СКЛАДЕ';
        dotColor = '#f59e0b';
        break;
      case 'DELIVERED':
        text = '7. ПРИНЯТО НА СКЛАД';
        dotColor = '#14b8a6';
        break;
      case 'RECEIVED_PENDING_DOCS':
        text = '📦 ПРИНЯТ (ЖДЁТ НАКЛАДНУЮ)';
        dotColor = '#f59e0b';
        break;
      case 'PENDING_EXPENSE':
        text = 'ПОДОТЧЕТ (ЖДЕТ ДИРЕКТОРА)';
        dotColor = '#f59e0b';
        break;
      case 'APPROVED_EXPENSE':
        text = 'ПОДОТЧЕТ (К ВЫПЛАТЕ)';
        dotColor = '#f97316';
        break;
      case 'PAID_EXPENSE':
        text = 'ПОДОТЧЕТ ВЫПЛАЧЕН';
        dotColor = '#10b981';
        break;
      case 'REJECTED':
        text = 'ОТКЛОНЕНО';
        dotColor = '#ef4444';
        break;
    }

    return (
      <span
        style={{
          padding: '4px 10px',
          borderRadius: '9999px',
          fontSize: '0.72rem',
          fontWeight: 600,
          background: 'var(--bg-input)',
          color: 'var(--text-primary)',
          border: '1px solid var(--border-color)',
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          whiteSpace: 'nowrap',
        }}
      >
        <span
          style={{
            width: '7px',
            height: '7px',
            borderRadius: '50%',
            background: dotColor,
            flexShrink: 0,
            display: 'inline-block',
          }}
        />
        {text}
      </span>
    );
  };

  // Filtered purchases
  const renderPurchaseDocs = (p: any) => {
    const isDirectorApproved = ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'AWAITING_ACT', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'COMPLETED'].includes(p.status);
    const hasSecondaryDocs =
      Boolean(p.fileUrl) ||
      Boolean(p.receiptFileUrl) ||
      (Boolean(p.invoiceFileUrl) &&
        (canCommentInvoice ||
          (['SUPPLY', 'ADMIN'].includes(role) &&
            !['PAID', 'PAID_AND_ORDERED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED'].includes(p.status)) ||
          (role === 'ADMIN' && isOfficeInvoiceUrl(p.invoiceFileUrl)))) ||
      (!p.isService && Boolean(p.poaFileUrl)) ||
      (!p.isService &&
        !p.poaFileUrl &&
        ['ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'ADMIN'].includes(role) &&
        (role === 'ADMIN' || currentUser?.id !== p.requesterId) &&
        ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'COMPLETED'].includes(p.status)) ||
      (p.waybills && p.waybills.length > 0) ||
      Boolean(p.deliveryNoteUrl) ||
      Boolean(p.actFileUrl) ||
      Boolean(p.actIsEdo);

    const primaryDocBtnCls =
      'h-9 px-3.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-2xs whitespace-nowrap';
    const secondaryDocBtnCls =
      'h-8 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap';

    return (
      <div className="flex flex-col gap-2 items-start text-left">
        {/* Верхний ряд: главные документы для проверки директором */}
        <div className="flex flex-wrap items-center justify-start gap-2">
          {p.invoiceFileUrl && (
            <button
              type="button"
              onClick={() => {
                const rawInvUrl = p.invoiceFileUrl.startsWith('data:')
                  ? `/api/purchases/invoice-file?id=${p.id}`
                  : formatTelegramOrFileUrl(p.invoiceFileUrl);
                const cachedStamped = isDirectorApproved && p.stampedFileUrl ? p.stampedFileUrl : null;
                setPreviewFile({
                  url: cachedStamped || (isDirectorApproved ? `/api/purchases/invoice-stamped/${p.id}` : rawInvUrl),
                  downloadUrl: cachedStamped || (isDirectorApproved ? `/api/purchases/invoice-stamped/${p.id}` : undefined),
                  fallbackUrl: rawInvUrl,
                  title: `📄 Счет поставщика (Заявка #${p.id})`,
                  approvalStamp: isDirectorApproved && !cachedStamped
                    ? {
                        approvedBy: p.approvedByName || 'Быкаев К.Ж.',
                        date: formatDate(p.approvedAt || p.paidAt || p.updatedAt || p.createdAt),
                        projectName: p.project?.name || undefined,
                        poaEmployeeName: p.isService ? null : (p.poaEmployeeName || null),
                        poaDeliveryMethod: p.isService ? null : (p.poaDeliveryMethod || null),
                        supplierEdoAddress: p.isService ? null : (p.supplierEdoAddress || null),
                      }
                    : null,
                });
              }}
              className={primaryDocBtnCls}
            >
              <span>📄 Счет поставщика</span>
              {isDirectorApproved && <span className="text-emerald-600 font-bold">✅</span>}
            </button>
          )}

          <button
            type="button"
            onClick={() => generatePurchasePDF(p)}
            className={primaryDocBtnCls}
          >
            📄 Заявка PDF
          </button>
        </div>

        {/* Нижний ряд: рабочие операции и дополнительные документы */}
        {hasSecondaryDocs && (
          <div className="flex flex-wrap items-center justify-start gap-1.5">
            {p.fileUrl && (
              <button
                type="button"
                onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(p.fileUrl), title: `📎 Чек / Спецификация (Заявка #${p.id})` })}
                className={secondaryDocBtnCls}
              >
                📎 Чек / Спецификация
              </button>
            )}
            {p.receiptFileUrl && parseReceiptFileUrls(p.receiptFileUrl).map((recUrl, rIdx, arr) => (
              <button
                key={rIdx}
                type="button"
                onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(recUrl), title: `🧾 Чек о покупке${arr.length > 1 ? ` #${rIdx + 1}` : ''} (Заявка #${p.id})` })}
                className={secondaryDocBtnCls}
              >
                🧾 Чек о покупке{arr.length > 1 ? ` #${rIdx + 1}` : ''}
              </button>
            ))}

            {p.invoiceFileUrl && canCommentInvoice && (
              <button
                type="button"
                onClick={() => handleEditMainInvoiceComment(p)}
                className={secondaryDocBtnCls}
              >
                💬 Комментарий
              </button>
            )}

            {p.invoiceFileUrl &&
              ['SUPPLY', 'ADMIN'].includes(role) &&
              !['PAID', 'PAID_AND_ORDERED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED'].includes(p.status) && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setReplaceInvModal({
                      kind: 'main',
                      purchaseId: p.id,
                      fileUrl: p.invoiceFileUrl || '',
                      amount: String(p.amount ?? ''),
                      supplierName: p.supplierName || '',
                      invoiceNumber: p.invoiceNumber || '',
                      comment: p.invoiceComment || '',
                      wasApproved: p.status === 'APPROVED_FOR_PAYMENT',
                    })
                  }
                  className={secondaryDocBtnCls}
                >
                  🔄 Заменить счёт
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteInvoice('main', p.id)}
                  className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 text-rose-600 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  🗑️ Удалить
                </button>
              </>
            )}

            {p.invoiceFileUrl && role === 'ADMIN' && isOfficeInvoiceUrl(p.invoiceFileUrl) && (
              <button
                type="button"
                disabled={loadingKey === `replace_pdf_main_${p.id}`}
                onClick={() => {
                  setReplaceOfficeTarget({ kind: 'main', id: p.id });
                  setTimeout(() => replaceOfficeInputRef.current?.click(), 0);
                }}
                className={secondaryDocBtnCls}
                title="Заменить Excel/Word файл на PDF без сброса статуса и печатей"
              >
                {loadingKey === `replace_pdf_main_${p.id}` ? '⏳ Загрузка PDF...' : '📄 Заменить на PDF'}
              </button>
            )}

            {!p.isService && p.poaFileUrl && (
              <button
                type="button"
                onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(p.poaFileUrl), title: `📜 Доверенность Д-1 (Заявка #${p.id})` })}
                className={secondaryDocBtnCls}
              >
                📄 Скачать Д-1
              </button>
            )}

            {!p.isService &&
              !p.poaFileUrl &&
              ['ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'ADMIN'].includes(role) &&
              (role === 'ADMIN' || currentUser?.id !== p.requesterId) &&
              ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'COMPLETED'].includes(p.status) && (
              <button
                type="button"
                onClick={() => openPoaModal(p)}
                className={secondaryDocBtnCls}
                title="Прикрепить доверенность формы Д-1"
              >
                📜 {p.poaNumber ? `Доверенность Д-1 №${p.poaNumber}` : 'Прикрепить Д-1'}
              </button>
            )}

            {(p.waybills && p.waybills.length > 0) ? (
              p.waybills.map((wb: any, idx: number) => (
                <button
                  key={wb.id}
                  type="button"
                  onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(wb.fileUrl), title: `🚚 Накладная ${wb.waybillNumber ? `№${wb.waybillNumber}` : `#${idx + 1}`} (Заявка #${p.id})` })}
                  className={secondaryDocBtnCls}
                >
                  🚚 Накладная {wb.waybillNumber ? `№${wb.waybillNumber}` : `#${idx + 1}`}
                </button>
              ))
            ) : p.deliveryNoteUrl ? (
              <button
                type="button"
                onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(p.deliveryNoteUrl), title: `🚚 Накладная (Заявка #${p.id})` })}
                className={secondaryDocBtnCls}
              >
                🚚 Накладная
              </button>
            ) : null}

            {p.actFileUrl ? (
              <button
                type="button"
                onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(p.actFileUrl), title: `📄 АВР (Услуга #${p.id})${p.actNumber ? ` №${p.actNumber}` : ''}` })}
                className={secondaryDocBtnCls}
              >
                📄 АВР {p.actNumber ? `№${p.actNumber}` : ''}
              </button>
            ) : p.actIsEdo ? (
              <span className="h-8 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center">
                📡 АВР (ЭДО{p.actNumber ? ` №${p.actNumber}` : ''})
              </span>
            ) : null}
          </div>
        )}

        {p.invoiceComment && (
          <div className="text-xs text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1">
            💬 {p.invoiceComment}
          </div>
        )}
      </div>
    );
  };

  const renderPurchaseActions = (p: any) => (
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {p.type !== 'EXPENSE' &&
                        !p.isReimbursement &&
                        ['NEW', 'IN_SUPPLY', 'IN_PROCUREMENT'].includes(p.status) &&
                        !p.paidAt &&
                        ((currentUser?.id && p.requesterId === currentUser.id) || ['SUPPLY', 'ADMIN'].includes(role)) && (
                          <button
                            type="button"
                            onClick={() => openConvertToCashModal(p)}
                            className="inline-btn"
                            style={{ background: 'rgba(245, 158, 11, 0.16)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.4)', fontSize: '0.73rem', fontWeight: 600 }}
                            title="Переключить заявку с безнала на наличные / подотчёт по чеку"
                          >
                            🔄 Перевести на наличные (по чеку)
                          </button>
                      )}
                      
                      {/* 0. DEPARTMENT HEAD APPROVAL (KIPIA / ELECTRIC) */}
                      {p.status === 'PENDING_DEPARTMENT_HEAD' && canApproveTripDepartment(currentUser, p.department) && (
                        <>
                          {(() => {
                            const nextDeptStatus = p.isReimbursement ? 'PENDING_PAYMENT_APPROVAL' : 'IN_SUPPLY';
                            const k = `pur_${p.id}_DEPT_APPROVE`;
                            const isL = loadingKey === k;
                            const dLabel = p.department === 'KIPIA' ? 'КИПиА' : 'Электрика';
                            return (
                              <button
                                disabled={isL}
                                onClick={() => updatePurchaseStatus(p.id, nextDeptStatus, {}, k)}
                                className="inline-btn"
                                style={{ background: '#10b981', color: '#fff', fontWeight: 600 }}
                              >
                                {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : `✅ Согласовать (${dLabel})`}
                              </button>
                            );
                          })()}
                          <button
                            disabled={loadingKey === `pur_${p.id}_REJECTED`}
                            onClick={() => updatePurchaseStatus(p.id, 'REJECTED', {}, `pur_${p.id}_REJECTED`)}
                            className="inline-btn"
                            style={{ background: '#ef4444', color: '#fff' }}
                          >
                            {loadingKey === `pur_${p.id}_REJECTED` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '❌ Отклонить'}
                          </button>
                        </>
                      )}

                      {/* 1. SUPPLY: TAKE NEW PURCHASE INTO WORK */}
                      {(['NEW', 'PENDING_APPROVAL', 'PENDING'].includes(p.status)) && isSupply && (() => {
                        const k = `pur_${p.id}_IN_SUPPLY`;
                        const isL = loadingKey === k;
                        const isC = confirmedKey === k;
                        return (
                          <button
                            disabled={isL}
                            onClick={() => updatePurchaseStatus(p.id, 'IN_SUPPLY', {}, k)}
                            className="inline-btn"
                            style={{ background: '#10b981', color: '#fff', opacity: isL ? 0.7 : 1 }}
                            title="Взять заявку в работу снабжения"
                          >
                            {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : isC ? '✅ Подтверждено' : '⚙️ Взять в работу'}
                          </button>
                        );
                      })()}

                      {/* 2. SUPPLY ACTION: PROCESS INVOICE & MULTI-INVOICE (ONLY IN_SUPPLY / IN_PROCUREMENT) */}
                      {(p.status === 'IN_SUPPLY' || p.status === 'IN_PROCUREMENT') && isSupply && (
                        <>
                          <button 
                            onClick={() => openSupplyModal(p)} 
                            className="inline-btn" 
                            style={{ background: '#3b82f6', color: '#fff' }}
                            title="Внести данные поставщика, счет и сумму"
                          >
                            📝 Внести счет
                          </button>
                          {p.items && p.items.length > 0 && (
                            <button
                              onClick={() => openMultiInvoiceModal(p)}
                              className="inline-btn"
                              style={{ background: '#0ea5e9', color: '#fff' }}
                              title="Добавить отдельный счет и привязать позиции"
                            >
                              + Добавить счет на оплату
                            </button>
                          )}
                        </>
                      )}

                      {/* 3. DIRECTOR (ADMIN ONLY, EXCLUDING ASIYA) APPROVAL OF INVOICE */}
                      {p.status === 'PENDING_PAYMENT_APPROVAL' && role === 'ADMIN' && !Boolean(currentUser && (String(currentUser.login || '').toLowerCase() === 'as.bykayeva' || currentUser.id === 17 || String(currentUser.name || '').toLowerCase().includes('асия'))) && (
                        <>
                          {(() => {
                            const k = `pur_${p.id}_APPROVED_FOR_PAYMENT`;
                            const isL = loadingKey === k;
                            const isC = confirmedKey === k;
                            return (
                              <button
                                disabled={isL}
                                onClick={() => handleApproveInvoice(p)}
                                className="inline-btn"
                                style={{ background: '#10b981', color: '#fff', opacity: isL ? 0.7 : 1 }}
                                title="Утвердить сумму счета и передать на оплату в бухгалтерию"
                              >
                                {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : isC ? '✅ Подтверждено' : '✅ Утвердить счет'}
                              </button>
                            );
                          })()}
                          <button
                            disabled={loadingKey === `pur_${p.id}_REJECTED`}
                            onClick={() => updatePurchaseStatus(p.id, 'REJECTED', {}, `pur_${p.id}_REJECTED`)}
                            className="inline-btn"
                            style={{ background: '#ef4444', color: '#fff' }}
                            title="Отклонить счет"
                          >
                            {loadingKey === `pur_${p.id}_REJECTED` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '❌ Отклонить'}
                          </button>
                        </>
                      )}

                      {/* 4. CHIEF ACCOUNTANT PAYMENT ACTION (STRICTLY AFTER DIRECTOR APPROVAL) */}
                      {p.status === 'APPROVED_FOR_PAYMENT' && (
                        isChiefAccountant ? (() => {
                          const k = `pur_${p.id}_PAID_AND_ORDERED`;
                          const isL = loadingKey === k;
                          const isC = confirmedKey === k;
                          return (
                            <button
                              disabled={isL}
                              onClick={() => updatePurchaseStatus(p.id, 'PAID_AND_ORDERED', {}, k)}
                              className="inline-btn"
                              style={{ background: '#10b981', color: '#fff', fontWeight: 600, opacity: isL ? 0.7 : 1 }}
                              title={p.isReimbursement ? 'Главный бухгалтер: подтвердить перечисление возмещения сотруднику' : 'Главный бухгалтер: подтвердить оплату счета'}
                            >
                              {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : isC ? '✅ Подтверждено' : (p.isReimbursement ? '💳 Возместить / Перечислено сотруднику' : '💳 Подтвердить оплату')}
                            </button>
                          );
                        })() : null
                      )}

                      {/* 4.5 ACCOUNTANT / ADMIN: ISSUE OR ATTACH POA (ДОВЕРЕННОСТЬ Д-1) ONLY AFTER PAYMENT, NOT SERVICE/PETTY CASH */}
                      {(() => {
                        const poaEligible = isEligibleForPoa(p);
                        const canManagePoa =
                          poaEligible &&
                          isAccountant &&
                          (role === 'ADMIN' || currentUser?.id !== p.requesterId);
                        const hasPoa = Boolean(p.poaFileUrl || p.poaNumber);
                        const isPoaStage = [
                          'APPROVED_FOR_PAYMENT',
                          'PAID_AND_ORDERED',
                          'PAID',
                          'IN_PRODUCTION',
                          'ON_ORDER',
                          'POA_ISSUED',
                          'IN_TRANSIT',
                          'PARTIALLY_DELIVERED',
                          'DELIVERED',
                          'COMPLETED',
                        ].includes(p.status);
                        const isAwaitingPoa =
                          poaEligible &&
                          !hasPoa &&
                          ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(p.status);

                        if (canManagePoa && isPoaStage) {
                          return (
                            <button
                              type="button"
                              onClick={() => openPoaModal(p)}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                              title="Прикрепить или заменить доверенность формы Д-1"
                            >
                              {hasPoa ? '📜 Доверенность Д-1 (заменить)' : '📜 Прикрепить Д-1'}
                            </button>
                          );
                        }
                        if (isAwaitingPoa) {
                          return (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-xs font-medium">
                              ⏳ Ожидает оформления Д-1 бухгалтерией
                            </span>
                          );
                        }
                        return null;
                      })()}

                      {/* 5. EXPENSE APPROVAL & PAYMENT */}
                      {p.status === 'PENDING_EXPENSE' && role === 'ADMIN' && (
                        <>
                          {(() => {
                            const k = `pur_${p.id}_APPROVED_EXPENSE`;
                            const isL = loadingKey === k;
                            const isC = confirmedKey === k;
                            return (
                              <button
                                disabled={isL}
                                onClick={() => updatePurchaseStatus(p.id, 'APPROVED_EXPENSE', {}, k)}
                                className="inline-btn"
                                style={{ background: '#10b981', color: '#fff', opacity: isL ? 0.7 : 1 }}
                                title="Одобрить чек подотчета"
                              >
                                {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : isC ? '✅ Подтверждено' : '✅ Одобрить подотчет'}
                              </button>
                            );
                          })()}
                          <button
                            disabled={loadingKey === `pur_${p.id}_REJECTED`}
                            onClick={() => updatePurchaseStatus(p.id, 'REJECTED', {}, `pur_${p.id}_REJECTED`)}
                            className="inline-btn"
                            style={{ background: '#ef4444', color: '#fff' }}
                          >
                            {loadingKey === `pur_${p.id}_REJECTED` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '❌'}
                          </button>
                        </>
                      )}

                      {p.status === 'APPROVED_EXPENSE' && isChiefAccountant && (() => {
                        const k = `pur_${p.id}_PAID_EXPENSE`;
                        const isL = loadingKey === k;
                        const isC = confirmedKey === k;
                        return (
                          <button
                            disabled={isL}
                            onClick={() => updatePurchaseStatus(p.id, 'PAID_EXPENSE', {}, k)}
                            className="inline-btn"
                            style={{ background: '#10b981', color: '#fff', fontWeight: 600, opacity: isL ? 0.7 : 1 }}
                            title="Главный бухгалтер: выплатить подотчет"
                          >
                            {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : isC ? '✅ Подтверждено' : '💳 Выплатить'}
                          </button>
                        );
                      })()}

                      {/* 6. IN TRANSIT (MANAGER if direct by manager, else SUPPLY; + ADMIN) */}
                      {(p.status === 'POA_ISSUED' || p.status === 'PAID_AND_ORDERED' || p.status === 'PAID' || p.status === 'IN_PRODUCTION' || p.status === 'ON_ORDER') &&
                        (p.isDirectByManager ? (role === 'MANAGER' || role === 'ADMIN') : (role === 'SUPPLY' || role === 'ADMIN')) && (
                          <button
                            onClick={() => {
                              setInTransitModalPurchase(p);
                              setExpectedDeliveryDate(
                                p.expectedDeliveryDate
                                  ? new Date(p.expectedDeliveryDate).toISOString().split('T')[0]
                                  : (p.plannedDeliveryDate ? new Date(p.plannedDeliveryDate).toISOString().split('T')[0] : '')
                              );
                            }}
                            className="inline-btn"
                            style={{ background: '#3b82f6', color: '#fff', fontWeight: 600 }}
                            title="Отметить «В пути» и указать предполагаемую дату доставки"
                          >
                            🚚 В пути
                          </button>
                        )}

                      {/* 7. WAREHOUSE / SUPPLY / MANAGER / POA EMPLOYEE / REQUESTER: CONFIRM PHYSICAL RECEIPT WITHOUT MANDATORY WAYBILL */}
                      {!p.isService &&
                        ['IN_TRANSIT', 'PARTIALLY_DELIVERED', 'PAID', 'PAID_AND_ORDERED', 'READY_FOR_PICKUP'].includes(p.status) &&
                        (isWarehouse || isSupply || role === 'ADMIN' || role === 'MANAGER' || (p.poaEmployeeId && currentUser?.id === p.poaEmployeeId) || (p.requesterId && currentUser?.id === p.requesterId)) && (
                        <button
                          type="button"
                          onClick={() => openDeliveryModal(p)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold shadow-sm hover:opacity-90 cursor-pointer transition-opacity"
                          title="Подтвердить фактическое получение товара на склад (бумажный оригинал необязателен)"
                        >
                          📥 Товар принят на склад
                        </button>
                      )}

                      {/* 7.2. ACCOUNTING: CONFIRM CLOSING DOCS ON RECEIVED_PENDING_DOCS */}
                      {p.status === 'RECEIVED_PENDING_DOCS' && isAccountant && (
                        <div className="flex flex-col gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-300 dark:border-slate-700 w-full">
                          <div className="text-xs font-semibold text-slate-900 dark:text-white">
                            📑 Закрытие первичных документов (Бухгалтерия):
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={loadingKey === `pur_${p.id}_CLOSE_EDO`}
                              onClick={() => handleConfirmClosingDocs(p.id, 'EDO')}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold shadow-sm hover:opacity-90 cursor-pointer disabled:opacity-60"
                            >
                              {loadingKey === `pur_${p.id}_CLOSE_EDO` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💻 Подтвердить по ЭДО'}
                            </button>
                            <button
                              type="button"
                              disabled={loadingKey === `pur_${p.id}_CLOSE_PAPER_FROM_WAREHOUSE`}
                              onClick={() => handleConfirmClosingDocs(p.id, 'PAPER_FROM_WAREHOUSE')}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-60"
                            >
                              {loadingKey === `pur_${p.id}_CLOSE_PAPER_FROM_WAREHOUSE` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '📄 Бумажный оригинал получен'}
                            </button>
                            <label className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer">
                              {isUploadingClosingDocId === p.id ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Загрузка...</span> : closingDocFiles[p.id] ? '✅ Скан подшит' : '📎 Подшить скан (опц.)'}
                              <input
                                type="file"
                                accept=".pdf,image/jpeg,image/png,image/webp"
                                style={{ display: 'none' }}
                                onChange={async (e) => {
                                  const f = e.target.files?.[0];
                                  if (!f) return;
                                  setIsUploadingClosingDocId(p.id);
                                  try {
                                    const url = await uploadFileCompressed(f, 'waybills', getAuthHeaders());
                                    setClosingDocFiles((prev) => ({ ...prev, [p.id]: url }));
                                    showToast('📎 Скан накладной прикреплён', 'success');
                                  } catch {
                                    showToast('Ошибка загрузки скана', 'error');
                                  } finally {
                                    setIsUploadingClosingDocId(null);
                                  }
                                }}
                              />
                            </label>
                          </div>
                        </div>
                      )}

                      {p.status === 'COMPLETED' && p.closingDocType && (
                        <span style={{ fontSize: '0.74rem', fontWeight: 600, padding: '4px 8px', borderRadius: '6px', background: 'rgba(16, 185, 129, 0.16)', color: '#6ee7b7', border: '1px solid rgba(16, 185, 129, 0.35)' }}>
                          {p.closingDocType === 'EDO'
                            ? '🌐 Закрыто по ЭДО (подтвердила бухгалтерия)'
                            : '📄 Бумажная накладная сдана в бухгалтерию'}
                        </span>
                      )}

                      {/* 7.5. SERVICE AVR ACCEPTANCE (Strictly requester or ADMIN) */}
                      {p.status === 'AWAITING_ACT' && (
                        (currentUser?.id === p.requesterId || role === 'ADMIN') ? (
                          <button
                            onClick={() => openActModal(p)}
                            className="inline-btn"
                            style={{ background: '#10b981', color: '#fff', fontWeight: 600 }}
                            title="Прикрепить Акт выполненных работ (АВР) или отметить подписание по ЭДО"
                          >
                            📄 Принять услугу (Прикрепить АВР)
                          </button>
                        ) : (
                          <span style={{ fontSize: '0.76rem', color: '#fbbf24', padding: '4px 8px', borderRadius: '6px', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.25)' }}>
                            ⏳ Ожидает подписания АВР заявителем ({p.requester?.name || 'сотрудником'})
                          </span>
                        )
                      )}

                      {/* 8. ADMIN, MANAGER, SUPPLY & REQUESTER CONTROLS */}
                      {(role === 'ADMIN' ||
                        isSupply ||
                        (role === 'MANAGER' && !['COMPLETED', 'REJECTED'].includes(p.status)) ||
                        (currentUser?.id && currentUser.id === p.requesterId && ['NEW', 'PENDING_APPROVAL', 'PENDING', 'IN_SUPPLY', 'IN_PROCUREMENT'].includes(p.status))) && (
                        <button onClick={() => setEditingPurchase(p)} className="inline-flex items-center justify-center px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 text-xs font-semibold cursor-pointer" title="Редактировать заявку">
                          ✏️
                        </button>
                      )}
                      {(['ADMIN', 'DIRECTOR'].includes(role) ||
                        (currentUser?.id &&
                          currentUser.id === p.requesterId &&
                          ['NEW', 'PENDING_DEPARTMENT_HEAD', 'PENDING_APPROVAL', 'PENDING', 'IN_SUPPLY', 'IN_PROCUREMENT', 'PENDING_PAYMENT_APPROVAL', 'REJECTED'].includes(p.status) &&
                          !(p.invoices || []).some((inv: any) => inv.status === 'PAID' || inv.paidAt) &&
                          !p.paidAt)) && (
                        <button onClick={() => handleDeletePurchase(p.id)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 text-rose-600 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 text-xs font-semibold cursor-pointer" title="Отменить и удалить заявку">
                          🗑️ Удалить
                        </button>
                      )}

                    </div>
  );

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredPurchases = purchases.filter(p => {
    if (['ENGINEER', 'ASSEMBLER'].includes(currentUser?.role || '')) {
      const isMine = p.requesterId === currentUser?.id || (p.poaEmployeeId && p.poaEmployeeId === currentUser?.id);
      if (!isMine) return false;
    }
    if (normalizedSearch) {
      const haystack = [
        `#${p.id}`,
        String(p.id),
        p.title,
        p.comment,
        p.project?.name,
        p.requester?.name,
        p.supplierName,
        p.invoiceNumber,
        p.poaEmployeeName,
        ...(p.invoices || []).flatMap((inv: any) => [inv.supplierName, inv.invoiceNumber]),
        ...(p.items || []).flatMap((it: any) => [it.name, it.sku]),
        ...(p.waybills || []).map((wb: any) => wb.waybillNumber),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(normalizedSearch)) return false;
    }

    if (typeFilter !== 'ALL') {
      if (typeFilter === 'INVOICE' && p.type === 'EXPENSE') return false;
      if (typeFilter === 'EXPENSE' && p.type !== 'EXPENSE') return false;
    }

    if (disciplineFilter !== 'ALL') {
      if ((p.discipline || 'GENERAL') !== disciplineFilter) return false;
    }

    if (projectFilter !== 'ALL') {
      if (String(p.projectId) !== projectFilter) return false;
    }

    if (statusFilter === 'ALL') return true;
    if (statusFilter === 'SUPPLY_ALL') {
      return ['NEW', 'IN_SUPPLY', 'IN_PROCUREMENT', 'PAID', 'PAID_AND_ORDERED', 'PARTIALLY_DELIVERED'].includes(p.status);
    }
    if (statusFilter === 'NEW') return p.status === 'NEW';
    if (statusFilter === 'PENDING_GIP' || statusFilter === 'GIP_INVOICE') {
      return ['PENDING_APPROVAL', 'PENDING', 'PENDING_EXPENSE', 'PENDING_PAYMENT_APPROVAL'].includes(p.status);
    }
    if (statusFilter === 'ACCOUNTANT') return ['APPROVED_FOR_PAYMENT', 'APPROVED_EXPENSE'].includes(p.status);
    if (statusFilter === 'POA_ISSUED') return ['PAID_AND_ORDERED', 'PAID', 'POA_ISSUED'].includes(p.status);
    if (statusFilter === 'IN_TRANSIT') return ['IN_TRANSIT', 'POA_ISSUED', 'PAID_AND_ORDERED', 'PAID'].includes(p.status);
    if (statusFilter === 'PARTIALLY_DELIVERED') return p.status === 'PARTIALLY_DELIVERED';
    if (statusFilter === 'RECEIVED_PENDING_DOCS') return p.status === 'RECEIVED_PENDING_DOCS';
    if (statusFilter === 'DELIVERED') return ['DELIVERED', 'RECEIVED_PENDING_DOCS', 'COMPLETED'].includes(p.status);
    if (statusFilter === 'REJECTED') return p.status === 'REJECTED';
    return true;
  });

  // Аналитика затрат по направлениям (исключая отклоненные заявки, в разрезе выбранного проекта)
  const analyticsScope = purchases.filter(p => p.status !== 'REJECTED' && (projectFilter === 'ALL' || String(p.projectId) === projectFilter));
  const analytics = {
    kipSum: analyticsScope.filter(p => p.discipline === 'KIP').reduce((s, p) => s + (p.amount || 0), 0),
    kipCount: analyticsScope.filter(p => p.discipline === 'KIP').length,
    electroSum: analyticsScope.filter(p => p.discipline === 'ELECTRO').reduce((s, p) => s + (p.amount || 0), 0),
    electroCount: analyticsScope.filter(p => p.discipline === 'ELECTRO').length,
    generalSum: analyticsScope.filter(p => !p.discipline || p.discipline === 'GENERAL').reduce((s, p) => s + (p.amount || 0), 0),
    generalCount: analyticsScope.filter(p => !p.discipline || p.discipline === 'GENERAL').length,
  };

  const role = currentUser?.role;
  const isGipOrManager = ['ADMIN', 'MANAGER'].includes(role);
  const isWarehouse = isWarehouseRole(currentUser) || role === 'ADMIN';
  const isSupply = isWarehouseRole(currentUser) || role === 'ADMIN';
  const isChiefAccountant = isChiefAccountingRole(currentUser);
  const isAccountant = isAccountingRole(currentUser) || role === 'ADMIN';

  if (role === 'WAREHOUSE') {
    return (
      <WarehousePurchasesView
        purchases={purchases}
        getAuthHeaders={getAuthHeaders}
        onRefresh={fetchData}
      />
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      
      {/* HEADER & COMPACT CREATE BUTTON */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 className="card-title" style={{ margin: 0 }}>🛒 Снабжение и Закупки ТМЦ</h2>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: '2px' }}>
              ТОО «АзияЭнергоАвтоматика»: Заявки на закупку оборудования, комплектующих и подотчетные расходы
            </div>
          </div>

          {['ADMIN', 'MANAGER', 'SUPPLY', 'ENGINEER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(role) && (
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              style={{
                padding: '10px 18px',
                borderRadius: '12px',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: '0.88rem',
                background: '#111827',
                color: '#ffffff',
                boxShadow: '0 2px 8px rgba(15, 23, 42, 0.16)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              ➕ Создать заявку
            </button>
          )}
        </div>

        {/* CREATE FORM MODAL (hidden by default; ASSEMBLER uses Telegram) */}
        {role === 'ASSEMBLER' ? (
          <div style={{ padding: '10px 14px', borderRadius: '10px', background: 'var(--bg-input)', border: '1px solid var(--border-color)', fontSize: '0.83rem', color: 'var(--text-secondary)', marginBottom: '8px' }}>
            ℹ️ Подача новых заявок для сборщиков выполняется через <strong>Telegram-бот</strong>. Здесь вы можете отслеживать статусы своих заявок, принимать ТМЦ по доверенности Д-1 и закрывать услуги по АВР.
          </div>
        ) : showCreateModal ? (
          <div
            onClick={(e) => { if (e.target === e.currentTarget) setShowCreateModal(false); }}
            className="fixed inset-0 z-[1000] bg-black/60 backdrop-blur-xs flex items-end md:items-center justify-center p-0 md:p-4"
          >
            <div
              className="form-card bottom-sheet-modal w-full md:max-w-3xl max-h-[92dvh] rounded-t-3xl md:rounded-2xl flex flex-col overflow-hidden !p-0"
              style={{
                background: 'var(--bg-card)',
                border: '1px solid var(--border-color)',
              }}
            >
              <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
                <h3 className="m-0 text-base md:text-lg font-bold">➕ Новая заявка на закупку ТМЦ / Услуги</h3>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="inline-btn"
                  style={{ background: 'var(--bg-input)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', padding: '6px 12px', fontSize: '0.82rem', borderRadius: '10px' }}
                >
                  ✕ Закрыть
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4">
              {/* UNIFIED SEGMENTED CONTROL */}
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 mb-4">
                <button
                  type="button"
                  onClick={() => { setPurchaseType('INVOICE'); setIsReimbursement(false); }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition ${
                    purchaseType === 'INVOICE' && !isReimbursement
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  🏢 Безнал (Счет)
                </button>
                <button
                  type="button"
                  onClick={() => { setPurchaseType('EXPENSE'); setIsReimbursement(false); }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition ${
                    purchaseType === 'EXPENSE' && !isReimbursement
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  🧾 Подотчет
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsReimbursement(true);
                    setPurchaseType('INVOICE');
                    setDirectToDirector(false);
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition ${
                    isReimbursement
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  💳 За свой счет
                </button>
              </div>

        <form
          onSubmit={handlePurchaseSubmit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && isSubmittingRef.current) e.preventDefault();
          }}
          style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}
        >
          {['MANAGER', 'SUPPLY', 'ADMIN'].includes(role) && purchaseType === 'INVOICE' && !isReimbursement && (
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
                  {/* ШАГ 1: Загрузка счёта в самом верху */}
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
                        disabled={isParsingDirectInvoice}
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
                      ⚠️ Только PDF или фото (Excel/1С сохраните как PDF).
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
                        {Array.from(new Set(purchases.map((p: any) => p.supplierName).filter(Boolean))).map((sup: any) => (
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
                    <div className="flex flex-wrap gap-2.5 pt-2 border-t border-dashed border-slate-300 dark:border-slate-700 items-center">
                      <label className="flex items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                        <input type="checkbox" checked={isFirstTimeSupplier} onChange={(e) => setIsFirstTimeSupplier(e.target.checked)} />
                        Покупка у этого поставщика первый раз
                      </label>
                      {(isFirstTimeSupplier || poaDeliveryMethod === 'EDO') && (
                        <input
                          className="form-input flex-1 min-w-[180px]"
                          placeholder="Адрес ЭДО поставщика"
                          value={supplierEdoAddress}
                          onChange={(e) => setSupplierEdoAddress(e.target.value)}
                        />
                      )}
                      {poaDeliveryMethod === 'EDO' && (
                        <input
                          className="form-input flex-1 min-w-[200px]"
                          type="email"
                          placeholder="📧 Почта ЭДО (например: edo@company.kz)"
                          value={edoEmail}
                          onChange={(e) => setEdoEmail(e.target.value)}
                        />
                      )}
                      <select className="form-select flex-1 min-w-[180px]" value={poaEmployeeName} onChange={(e) => setPoaEmployeeName(e.target.value)}>
                        <option value="">-- На кого выписывать доверенность --</option>
                        {users.map((u: any) => (
                          <option key={u.id} value={u.name}>{u.name}</option>
                        ))}
                      </select>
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
              onChange={e => setPurchaseTitle(e.target.value)} 
              required 
            />
          </div>

          <div style={{ flex: '1 1 180px' }}>
            <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
              Проект ТОО *
            </label>
            <select className="form-select" value={purchaseProject} onChange={e => setPurchaseProject(e.target.value)} required>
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
              ].map(opt => (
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
                    padding: '0 6px'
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

          {!isReimbursement && (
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
                  padding: '0 8px'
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
                  padding: '0 8px'
                }}
              >
                🛠️ Услуга
              </button>
            </div>
          </div>
          )}

          <div style={{ flex: '1 1 150px' }}>
            <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
              {isReimbursement ? 'Сумма по чеку (возмещение) ₸ *' : (purchaseType === 'INVOICE' ? 'Ориент. сумма ₸ (опц.)' : 'Сумма по чеку ₸ *')}
            </label>
            <input 
              className="form-input" 
              type="number" 
              step="0.01"
              min={isReimbursement ? '0.01' : undefined}
              placeholder={isReimbursement ? 'Точная сумма по чеку' : (purchaseType === 'INVOICE' ? 'Определит снабженец' : 'Сумма (KZT)')} 
              value={purchaseAmount} 
              onChange={e => setPurchaseAmount(e.target.value)} 
              required={purchaseType === 'EXPENSE' || isReimbursement} 
            />
          </div>

          {isReimbursement && (
            <div style={{ flex: '2 1 320px', padding: '10px 12px', borderRadius: '8px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.3)' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', color: '#34d399', fontWeight: 600, marginBottom: '6px' }}>
                📎 Фото или PDF чека о покупке * (автопроверка ИИ, можно несколько чеков)
              </label>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="file"
                  accept=".pdf,image/*"
                  disabled={isUploadingReceipt}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setIsUploadingReceipt(true);
                    setReceiptVerifyError('');
                    try {
                      const fd = new FormData();
                      fd.append('file', f);
                      const verifyRes = await fetch('/api/receipts/verify', {
                        method: 'POST',
                        headers: {
                          'x-auth-password': pass || '',
                          'x-auth-login': localStorage.getItem('ae_auth_login') || currentUser?.login || '',
                        },
                        body: fd,
                      });
                      const verifyData = await verifyRes.json().catch(() => ({}));
                      if (!verifyRes.ok || !verifyData.isValidReceipt) {
                        const reason = verifyData.rejectionReason || verifyData.error || 'Файл не распознан как действительный чек об оплате';
                        setReceiptVerifyError(reason);
                        showToast(`❌ Чек отклонен: ${reason}`, 'error');
                        e.target.value = '';
                        return;
                      }

                      const url = await uploadFileCompressed(f, 'receipts', getAuthHeaders());
                      const recAmount = typeof verifyData.amount === 'number' && verifyData.amount > 0 ? verifyData.amount : null;
                      setReceiptFiles((prev) => [...prev, { url, amount: recAmount, merchant: verifyData.merchant || null, documentType: verifyData.documentType || null }]);
                      setReceiptFileUrl((prev) => prev || url);
                      if (recAmount) {
                        setPurchaseAmount((prev) => {
                          const currentVal = Number(prev) || 0;
                          const nextVal = receiptFiles.length === 0 ? recAmount : Math.round((currentVal + recAmount) * 100) / 100;
                          return String(nextVal);
                        });
                      }
                      showToast(
                        recAmount
                          ? `✅ Чек подтвержден (${verifyData.documentType || 'чек'}): ${formatMoney(recAmount)}`
                          : `✅ Чек подтвержден (${verifyData.documentType || 'чек'}), проверьте сумму`,
                        'success'
                      );
                      e.target.value = '';
                    } catch {
                      setReceiptVerifyError('Ошибка при проверке или загрузке чека');
                      showToast('Ошибка проверки или загрузки чека', 'error');
                    } finally {
                      setIsUploadingReceipt(false);
                    }
                  }}
                />
              </div>
              {isUploadingReceipt && <div style={{ fontSize: '0.75rem', color: '#38bdf8', marginTop: '6px' }}>🤖 Проверка чека через Gemini ИИ и загрузка...</div>}
              {receiptVerifyError && (
                <div style={{ marginTop: '6px', padding: '8px 10px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.45)', color: '#fca5a5', fontSize: '0.78rem' }}>
                  ❌ <strong>Файл отклонен:</strong> {receiptVerifyError}. Пожалуйста, загрузите четкое фото фискального чека или квитанции об оплате.
                </div>
              )}
              {receiptFiles.length > 0 && (
                <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {receiptFiles.map((rf, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '0.76rem', color: '#34d399', background: 'rgba(16, 185, 129, 0.1)', padding: '4px 8px', borderRadius: '6px' }}>
                      <span>
                        ✅ Чек #{idx + 1}{rf.documentType ? ` (${rf.documentType})` : ''}{rf.merchant ? ` • ${rf.merchant}` : ''}{rf.amount ? ` — ${formatMoney(rf.amount)}` : ''}
                      </span>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button
                          type="button"
                          className="inline-btn"
                          style={{ fontSize: '0.7rem', padding: '2px 6px' }}
                          onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(rf.url), title: `Чек #${idx + 1}` })}
                        >
                          👁️
                        </button>
                        <button
                          type="button"
                          className="inline-btn"
                          style={{ fontSize: '0.7rem', padding: '2px 6px', color: '#f87171' }}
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
              {receiptFiles.length === 0 && !isUploadingReceipt && !receiptVerifyError && (
                <div style={{ fontSize: '0.74rem', color: '#fbbf24', marginTop: '6px' }}>
                  ⚠️ Без проверенного чека кнопка отправки заявки заблокирована.
                </div>
              )}
            </div>
          )}

          <div style={{ flex: '2 1 320px' }}>
            <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
              {purchaseType === 'INVOICE' ? 'Ссылка на спецификацию / Google Диск (опц.)' : 'Ссылка на скан/чек (опц.)'}
            </label>
            <input 
              className="form-input" 
              placeholder={purchaseType === 'INVOICE' ? 'https://drive.google.com/... или docs.google.com/...' : 'Google Drive / ссылка'} 
              value={purchaseFileUrl} 
              onChange={e => setPurchaseFileUrl(e.target.value)} 
            />
            {purchaseType === 'INVOICE' && (
              <div style={{ marginTop: '8px' }}>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <input 
                    type="file" 
                    multiple
                    ref={fileInputRef} 
                    style={{ display: 'none' }} 
                    accept=".xlsx,.xls,.csv,.docx,.doc,.pdf,image/*,.jpg,.jpeg,.png,.webp,.bmp" 
                    onChange={handleFileChange} 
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
                      borderRadius: '6px'
                    }}
                    title="Выбрать один или несколько файлов (Excel, Word, PDF или фото) с компьютера/смартфона"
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
                      opacity: (uploadedFiles.length === 0 && !purchaseFileUrl.trim()) ? 0.45 : 1,
                      cursor: (isParsingSpec || (uploadedFiles.length === 0 && !purchaseFileUrl.trim())) ? 'not-allowed' : 'pointer',
                      boxShadow: (uploadedFiles.length === 0 && !purchaseFileUrl.trim()) ? 'none' : '0 2px 8px rgba(124, 58, 237, 0.3)'
                    }}
                    title="Распознать позиции спецификации с помощью ИИ (Gemini)"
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
                        <span title={file.name}>
                          {file.name.length > 25 ? file.name.slice(0, 22) + '...' : file.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveUploadedFile(idx)}
                          style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: '0.8rem', padding: 0, lineHeight: 1 }}
                          title="Удалить файл"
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

          {!isReimbursement && !isService && (
            <div style={{ flex: '1 1 280px', padding: '8px 12px', borderRadius: '8px', background: 'rgba(139, 92, 246, 0.08)', border: '1px solid rgba(139, 92, 246, 0.25)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-primary)', fontWeight: 600 }}>📄 Формат закрытия (ЭДО / Бумага):</span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={() => setPoaDeliveryMethod('STANDARD')}
                    className="inline-btn"
                    style={{ background: poaDeliveryMethod === 'STANDARD' ? '#111827' : 'var(--bg-input)', color: poaDeliveryMethod === 'STANDARD' ? '#fff' : 'var(--text-primary)', border: '1px solid var(--border-color)', fontSize: '0.73rem', padding: '4px 8px' }}
                  >
                    Общепринятый вариант
                  </button>
                  <button
                    type="button"
                    onClick={() => setPoaDeliveryMethod('EDO')}
                    className="inline-btn"
                    style={{ background: poaDeliveryMethod === 'EDO' ? '#111827' : 'var(--bg-input)', color: poaDeliveryMethod === 'EDO' ? '#fff' : 'var(--text-primary)', border: '1px solid var(--border-color)', fontSize: '0.73rem', padding: '4px 8px' }}
                  >
                    📡 ЭДО
                  </button>
                </div>
              </div>
              {poaDeliveryMethod === 'EDO' && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.74rem', color: '#7dd3fc', marginBottom: '3px', fontWeight: 600 }}>
                    📧 Адрес почты ЭДО
                  </label>
                  <input
                    className="form-input"
                    type="email"
                    placeholder="Например: edo@company.kz"
                    value={edoEmail}
                    onChange={(e) => setEdoEmail(e.target.value)}
                    style={{ width: '100%', fontSize: '0.8rem', padding: '6px 10px' }}
                  />
                </div>
              )}
            </div>
          )}



          {/* Interactive table of PurchaseItem */}
          {purchaseType === 'INVOICE' && (
            <div style={{ 
              flex: '1 1 100%', 
              marginTop: '15px', 
              padding: '16px', 
              background: 'rgba(15, 23, 42, 0.65)', 
              border: '1px solid rgba(148, 163, 184, 0.15)', 
              borderRadius: '8px' 
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>📋 Спецификация позиций ТМЦ</span>
                  <span style={{ fontSize: '0.75rem', background: '#3b82f6', color: '#fff', padding: '2px 8px', borderRadius: '12px', fontWeight: 700 }}>
                    {purchaseItems.length} поз.
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={handleAddItemRow}
                    className="inline-btn"
                    style={{ fontSize: '0.75rem', padding: '4px 10px', background: '#2563eb', color: '#fff', borderRadius: '6px' }}
                  >
                    ➕ Добавить позицию
                  </button>
                  {purchaseItems.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearItems}
                      className="inline-btn"
                      style={{ fontSize: '0.75rem', padding: '4px 10px', background: 'rgba(239, 68, 68, 0.15)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '6px' }}
                    >
                      Очистить
                    </button>
                  )}
                </div>
              </div>

              {purchaseItems.length === 0 ? (
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textAlign: 'center', padding: '16px', border: '1px dashed rgba(255,255,255,0.1)', borderRadius: '6px' }}>
                  Список позиций пока пуст. Загрузите файл Excel, Word, PDF или фото документа/чека (либо вставьте ссылку на Google Диск / Таблицу) и нажмите <strong>«✨ Заполнить список из файла»</strong>, либо добавьте позиции кнопкой <strong>«➕ Добавить позицию»</strong>.
                </div>
              ) : (
                <div style={{ overflowX: 'auto', maxHeight: '350px' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.12)', color: 'var(--text-muted)', textAlign: 'left' }}>
                        <th style={{ padding: '8px 6px', width: '35px', textAlign: 'center' }}>№</th>
                        <th style={{ padding: '8px 6px' }}>Наименование и характеристики *</th>
                        <th style={{ padding: '8px 6px', width: '100px', textAlign: 'center' }}>Кол-во *</th>
                        <th style={{ padding: '8px 6px', width: '90px', textAlign: 'center' }}>Ед. изм.</th>
                        <th style={{ padding: '8px 6px', width: '40px', textAlign: 'center' }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {purchaseItems.map((item, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.05)' }}>
                          <td style={{ padding: '6px', textAlign: 'center', color: 'var(--text-muted)' }}>{idx + 1}</td>
                          <td style={{ padding: '4px 6px' }}>
                            <input
                              className="form-input"
                              style={{ width: '100%', fontSize: '0.85rem', padding: '5px 8px' }}
                              value={item.name}
                              onChange={e => handleUpdateItemRow(idx, 'name', e.target.value)}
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
                              onChange={e => handleUpdateItemRow(idx, 'quantity', parseFloat(e.target.value) || 1)}
                              required
                            />
                          </td>
                          <td style={{ padding: '4px 6px' }}>
                            <input
                              className="form-input"
                              style={{ width: '100%', fontSize: '0.85rem', padding: '5px 6px', textAlign: 'center' }}
                              value={item.unit}
                              onChange={e => handleUpdateItemRow(idx, 'unit', e.target.value)}
                              placeholder="шт"
                            />
                          </td>
                          <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleRemoveItemRow(idx)}
                              style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '1rem' }}
                              title="Удалить строку"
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
              onClick={() => setShowCreateModal(false)}
              className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-semibold border border-slate-200 dark:border-slate-700"
            >
              Отмена
            </button>
            <button 
              className="btn-submit !w-auto px-6 rounded-xl" 
              type="submit" 
              disabled={isSubmitting || isUploadingReceipt || isParsingDirectInvoice || (isReimbursement && receiptFiles.length === 0)}
              style={{ 
                height: '42px', 
                background: (isSubmitting || isUploadingReceipt || isParsingDirectInvoice || (isReimbursement && receiptFiles.length === 0))
                  ? '#94a3b8'
                  : '#111827', 
                color: '#fff', 
                fontWeight: 700,
                cursor: (isSubmitting || isUploadingReceipt || (isReimbursement && receiptFiles.length === 0)) ? 'not-allowed' : 'pointer'
              }}
            >
              {isSubmitting
                ? '⏳ Создаём заявку...'
                : isReimbursement
                  ? '💳 Отправить на возмещение'
                  : (purchaseType === 'INVOICE' ? '🚀 В работу' : '💰 На подотчет')}
            </button>
          </div>
        </form>
              </div>
            </div>
          </div>
        ) : null}

        {/* СТРОКА 1: АНАЛИТИКА И ФИЛЬТР ПО НАПРАВЛЕНИЯМ (ТОЛЬКО ДЛЯ ADMIN / MANAGER / CHIEF_ACCOUNTANT) */}
        {['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT'].includes(role) && (
        <div style={{ display: 'flex', gap: '8px', marginTop: '6px', flexWrap: 'wrap', alignItems: 'center', padding: '6px 10px', background: 'var(--bg-input)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>📊 Направления:</span>

          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', flex: 1 }}>
            <button
              type="button"
              onClick={() => { setDisciplineFilter('ALL'); scrollToResultsOnMobile(); }}
              className="inline-btn"
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: disciplineFilter === 'ALL' ? '#111827' : 'var(--bg-card)', color: disciplineFilter === 'ALL' ? '#fff' : 'var(--text-primary)', border: '1px solid var(--border-color)' }}
            >
              Все
            </button>
            <button
              type="button"
              onClick={() => { setDisciplineFilter(disciplineFilter === 'KIP' ? 'ALL' : 'KIP'); scrollToResultsOnMobile(); }}
              className="inline-btn"
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: disciplineFilter === 'KIP' ? '#111827' : 'var(--bg-card)', color: disciplineFilter === 'KIP' ? '#fff' : 'var(--text-primary)', border: '1px solid var(--border-color)' }}
            >
              🎛️ КИПиА ({analytics.kipCount}): <strong>{analytics.kipSum.toLocaleString('ru-RU')} ₸</strong>
            </button>
            <button
              type="button"
              onClick={() => { setDisciplineFilter(disciplineFilter === 'ELECTRO' ? 'ALL' : 'ELECTRO'); scrollToResultsOnMobile(); }}
              className="inline-btn"
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: disciplineFilter === 'ELECTRO' ? '#111827' : 'var(--bg-card)', color: disciplineFilter === 'ELECTRO' ? '#fff' : 'var(--text-primary)', border: '1px solid var(--border-color)' }}
            >
              ⚡ Электрика ({analytics.electroCount}): <strong>{analytics.electroSum.toLocaleString('ru-RU')} ₸</strong>
            </button>
            <button
              type="button"
              onClick={() => { setDisciplineFilter(disciplineFilter === 'GENERAL' ? 'ALL' : 'GENERAL'); scrollToResultsOnMobile(); }}
              className="inline-btn"
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: disciplineFilter === 'GENERAL' ? '#111827' : 'var(--bg-card)', color: disciplineFilter === 'GENERAL' ? '#fff' : 'var(--text-primary)', border: '1px solid var(--border-color)' }}
            >
              📦 Общее ({analytics.generalCount}): <strong>{analytics.generalSum.toLocaleString('ru-RU')} ₸</strong>
            </button>
          </div>
        </div>
        )}

        {/* СТРОКА 2: ПОИСК + ТИП */}
        <div style={{ display: 'flex', gap: '8px', marginTop: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: '1 1 260px', minWidth: '200px' }}>
            <span style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none', fontSize: '0.85rem' }}>
              🔍
            </span>
            <input
              type="text"
              className="form-input"
              placeholder="Поиск заявки: название, проект, поставщик, счёт, позиция, заявитель, #ID..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              style={{
                width: '100%',
                paddingLeft: '32px',
                paddingRight: searchQuery ? '32px' : '10px',
                height: '34px',
                fontSize: '0.84rem',
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                title="Очистить поиск"
                style={{
                  position: 'absolute',
                  right: '6px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  fontSize: '0.9rem',
                  padding: '2px 5px',
                }}
              >
                ✕
              </button>
            )}
          </div>
          {normalizedSearch && (
            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
              Найдено: <strong style={{ color: 'var(--text-primary)' }}>{filteredPurchases.length}</strong>
            </span>
          )}
          <select
            className="form-select"
            style={{ width: '150px', padding: '4px 8px', fontSize: '0.8rem', height: '34px' }}
            value={typeFilter}
            onChange={e => setTypeFilter(e.target.value)}
          >
            <option value="ALL">🏷️ Все типы</option>
            <option value="INVOICE">🏢 Безнал</option>
            <option value="EXPENSE">🧾 Подотчет</option>
          </select>
        </div>

        {/* СТРОКА 3: КНОПКИ СТАТУСОВ СО СЧЁТЧИКАМИ */}
        {(() => {
          const hasServerCounts = Object.keys(statusCounts).length > 0;
          const sumStatuses = (statuses: string[]) =>
            hasServerCounts
              ? statuses.reduce((acc, st) => acc + (statusCounts[st] || 0), 0)
              : purchases.filter((p) => statuses.includes(p.status)).length;
          const cAll = hasServerCounts
            ? Object.values(statusCounts).reduce((a, b) => a + b, 0)
            : purchases.length;
          const cSupplyTodo = sumStatuses(['NEW', 'IN_SUPPLY', 'IN_PROCUREMENT', 'PAID', 'PAID_AND_ORDERED', 'PARTIALLY_DELIVERED']);
          const cPendingGip = sumStatuses(['PENDING_APPROVAL', 'PENDING', 'PENDING_EXPENSE', 'PENDING_PAYMENT_APPROVAL']);
          const cInSupply = sumStatuses(['IN_SUPPLY', 'IN_PROCUREMENT', 'APPROVED']);
          const cAccountant = sumStatuses(['APPROVED_FOR_PAYMENT', 'APPROVED_EXPENSE']);
          const cPoa = sumStatuses(['PAID_AND_ORDERED', 'PAID', 'POA_ISSUED']);
          const cInTransit = sumStatuses(['IN_TRANSIT', 'POA_ISSUED', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER']);
          const cPendingDocs = sumStatuses(['RECEIVED_PENDING_DOCS']);
          const cDelivered = sumStatuses(['DELIVERED', 'RECEIVED_PENDING_DOCS', 'COMPLETED']);

          const selectStatusFilter = (nextStatus: string) => {
            setStatusFilter(nextStatus);
            scrollToResultsOnMobile();
          };

          const pillCls = (isActive: boolean) =>
            `shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer transition ${
              isActive
                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700'
            }`;

          return (
            <div className="flex overflow-x-auto no-scrollbar gap-2 py-1 mt-2 md:flex-wrap items-center">
              {role === 'SUPPLY' && (
                <button
                  type="button"
                  onClick={() => selectStatusFilter('SUPPLY_ALL')}
                  className={pillCls(statusFilter === 'SUPPLY_ALL')}
                >
                  📦 К исполнению ({cSupplyTodo})
                </button>
              )}

              <button
                type="button"
                onClick={() => selectStatusFilter('ALL')}
                className={pillCls(statusFilter === 'ALL')}
              >
                Все ({cAll})
              </button>

              <button
                type="button"
                onClick={() => selectStatusFilter('PENDING_GIP')}
                className={pillCls(statusFilter === 'PENDING_GIP' || statusFilter === 'GIP_INVOICE')}
              >
                ⏳ Ждут Директора ({cPendingGip})
              </button>

              <button
                type="button"
                onClick={() => selectStatusFilter('SUPPLY')}
                className={pillCls(statusFilter === 'SUPPLY')}
              >
                📦 В снабжении ({cInSupply})
              </button>

              <button
                type="button"
                onClick={() => selectStatusFilter('ACCOUNTANT')}
                className={pillCls(statusFilter === 'ACCOUNTANT')}
              >
                💳 На оплате ({cAccountant})
              </button>

              <button
                type="button"
                onClick={() => selectStatusFilter('POA_ISSUED')}
                className={pillCls(statusFilter === 'POA_ISSUED')}
              >
                📜 Д-1 ({cPoa})
              </button>

              <button
                type="button"
                onClick={() => selectStatusFilter('IN_TRANSIT')}
                className={pillCls(statusFilter === 'IN_TRANSIT')}
              >
                🚚 В пути ({cInTransit})
              </button>

              {isAccountant && (
                <button
                  type="button"
                  onClick={() => selectStatusFilter('RECEIVED_PENDING_DOCS')}
                  className={pillCls(statusFilter === 'RECEIVED_PENDING_DOCS')}
                >
                  📄 Ожидают закрытия (ЭДО / Бумага) ({cPendingDocs})
                </button>
              )}

              <button
                type="button"
                onClick={() => selectStatusFilter('DELIVERED')}
                className={pillCls(statusFilter === 'DELIVERED')}
              >
                ✅ На складе ({cDelivered})
              </button>

              <button
                type="button"
                onClick={() => { setShowFullArchive((v) => !v); setPage(1); scrollToResultsOnMobile(); }}
                className={pillCls(showFullArchive)}
                title="По умолчанию загружаются активные заявки и закрытые за последние 30 дней"
              >
                {showFullArchive ? '📦 Скрыть старый архив' : '📦 Весь архив'}
              </button>
            </div>
          );
        })()}

        {/* MOBILE TOGGLE FOR EXTRA FILTERS */}
        <div className="md:hidden mt-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowMobileExtraFilters((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
          >
            <span>⚙️ Ещё фильтры</span>
            {(filterProjectId !== 'ALL' || filterEmployeeId !== 'ALL' || filterApprovedById !== 'ALL') && (
              <span className="w-2 h-2 rounded-full bg-slate-900 dark:bg-white inline-block" />
            )}
            <span className="text-[10px] opacity-70">{showMobileExtraFilters ? '▲' : '▼'}</span>
          </button>
          <span className="text-xs text-slate-500">Найдено: {totalCount}</span>
        </div>

        {/* GMAIL PAGINATION & PROJECT/EMPLOYEE FILTERS (TOP) */}
        <div className={showMobileExtraFilters ? 'block mt-2' : 'hidden md:block mt-2'}>
          <GmailPaginationBar
            projects={projects}
            users={users}
            hideEmployeeFilter={['ENGINEER', 'ASSEMBLER'].includes(role)}
            projectId={filterProjectId}
            onProjectChange={(val) => {
              setFilterProjectId(val);
              setPage(1);
            }}
            employeeId={filterEmployeeId}
            onEmployeeChange={(val) => {
              setFilterEmployeeId(val);
              setPage(1);
            }}
            showApprovedByFilter={['ADMIN', 'CHIEF_ACCOUNTANT'].includes(role)}
            approvedById={filterApprovedById}
            onApprovedByChange={(val) => {
              setFilterApprovedById(val);
              setPage(1);
            }}
            currentUserRole={role}
            hasActiveFilters={filterProjectId !== 'ALL' || filterEmployeeId !== 'ALL' || filterApprovedById !== 'ALL' || statusFilter !== 'ALL' || searchQuery.trim() !== ''}
            onResetFilters={() => {
              setFilterProjectId('ALL');
              setFilterEmployeeId('ALL');
              setFilterApprovedById('ALL');
              setStatusFilter('ALL');
              setSearchQuery('');
              setPage(1);
            }}
            page={page}
            limit={limit}
            totalCount={totalCount}
            totalPages={totalPages}
            onLimitChange={(nextLim) => {
              setLimit(nextLim);
              setPage(1);
              if (typeof window !== 'undefined') localStorage.setItem('ae_purchases_limit', String(nextLim));
            }}
            onPageChange={(nextPage) => setPage(nextPage)}
            showFilters={true}
          />
        </div>

        {isLoading && <DbLoadingIndicator compact={purchases.length > 0} />}

        {/* MOBILE BANK-STYLE PURCHASE CARDS */}
        <div ref={resultsListRef} className="md:hidden flex flex-col gap-3 mt-3 scroll-mt-4">
          {filteredPurchases.map((p) => {
            const totalSum = (p.invoices && p.invoices.length > 0)
              ? p.invoices.reduce((s: number, inv: any) => s + (Number(inv.amount) || 0), 0)
              : (Number(p.amount) || 0);
            return (
              <div
                key={`mob-${p.id}`}
                id={`purchase-mobile-${p.id}`}
                className={`bg-white dark:bg-slate-800 rounded-2xl border border-slate-200/80 dark:border-slate-700 p-4 shadow-xs flex flex-col gap-2.5 transition-all ${
                  activeHighlightId === p.id ? 'ring-2 ring-slate-900 dark:ring-white shadow-md' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs text-slate-500 font-medium">
                    {formatDate(p.createdAt)} · {p.type === 'EXPENSE' ? '🧾 Подотчет' : '🏢 Безнал'}
                  </span>
                  {renderStatusBadge(p.status, p)}
                </div>
                <div className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                  {p.title || 'Без названия'}
                </div>
                <div className="text-xs text-slate-500 flex flex-col gap-0.5">
                  {p.project?.name && <span>📁 {p.project.name}</span>}
                  {p.supplierName && <span>🏭 {p.supplierName}</span>}
                  <span>👤 {p.requester?.name || 'Администрация'}</span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-700">
                  <span className="text-base font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {totalSum > 0 ? `${totalSum.toLocaleString('ru-RU')} ₸` : 'Сумма не указана'}
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-700">
                    {p.discipline === 'KIP' ? '🎛️ КИПиА' : p.discipline === 'ELECTRO' ? '⚡ Электрика' : '📦 Общее'}
                  </span>
                </div>
                {p.approvedByName && p.approvedAt && (
                  <div className="text-[11px] font-semibold text-emerald-600">
                    ✅ Утверждено: {formatDirectorSignature(p.approvedByName)} ({formatShortDateTime(p.approvedAt)})
                  </div>
                )}
                <div
                  className="mobile-card-actions border-t border-slate-100 dark:border-slate-700 pt-3 mt-1 flex flex-col gap-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex flex-wrap gap-2 items-center">
                    {renderPurchaseDocs(p)}
                  </div>
                  <div className="flex flex-wrap gap-2 items-center">
                    {renderPurchaseActions(p)}
                  </div>
                </div>
              </div>
            );
          })}
          {filteredPurchases.length === 0 && (
            <div className="py-8 text-center text-sm text-slate-500 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700">
              Заявок в этой категории не найдено.
            </div>
          )}
        </div>

        {/* PURCHASES TABLE (DESKTOP) */}
        <div className="hidden md:block" style={{ overflowX: 'auto', marginTop: '10px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)' }}>
                <th style={{ padding: '12px 10px', textAlign: 'left' }}>Дата / Тип</th>
                <th style={{ padding: '12px 10px', textAlign: 'left' }}>Заявитель</th>
                <th style={{ padding: '12px 10px', textAlign: 'left' }}>Потребность / Проект / Поставщик</th>
                <th style={{ padding: '12px 10px', textAlign: 'right' }}>Сумма</th>
                <th style={{ padding: '12px 10px', textAlign: 'left' }}>Статус заявки</th>
                <th style={{ padding: '12px 10px', textAlign: 'center' }}>Счет / Док</th>
                <th style={{ padding: '12px 10px', textAlign: 'left' }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {filteredPurchases.map(p => (
                <React.Fragment key={p.id}>
                <tr
                  id={`purchase-row-${p.id}`}
                  className={activeHighlightId === p.id ? 'ring-2 ring-slate-900 dark:ring-white bg-slate-100 dark:bg-slate-800/80 transition-all' : ''}
                  style={{
                    borderBottom: '1px solid var(--border-color)',
                  }}
                >
                  
                  {/* DATE & TYPE */}
                  <td style={{ padding: '12px 10px', verticalAlign: 'top', width: '110px' }}>
                    <div style={{ fontWeight: 500 }}>{formatDate(p.createdAt)}</div>
                    <span style={{ 
                      fontSize: '0.7rem', 
                      fontWeight: 600, 
                      color: p.type === 'EXPENSE' ? '#f59e0b' : '#3b82f6',
                      display: 'inline-block',
                      marginTop: '3px'
                    }}>
                      {p.type === 'EXPENSE' ? '🧾 Подотчет' : '🏢 Безнал'}
                    </span>
                    <div style={{ marginTop: '4px' }}>
                      <span style={{
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        padding: '2px 6px',
                        borderRadius: '4px',
                        background: p.discipline === 'KIP' ? 'rgba(14, 165, 233, 0.15)' : p.discipline === 'ELECTRO' ? 'rgba(245, 158, 11, 0.15)' : 'rgba(148, 163, 184, 0.12)',
                        color: p.discipline === 'KIP' ? '#38bdf8' : p.discipline === 'ELECTRO' ? '#fbbf24' : '#94a3b8',
                        border: p.discipline === 'KIP' ? '1px solid rgba(14, 165, 233, 0.3)' : p.discipline === 'ELECTRO' ? '1px solid rgba(245, 158, 11, 0.3)' : '1px solid rgba(148, 163, 184, 0.2)',
                        display: 'inline-block'
                      }}>
                        {p.discipline === 'KIP' ? '🎛️ КИПиА' : p.discipline === 'ELECTRO' ? '⚡ Электрика' : '📦 Общее'}
                      </span>
                    </div>
                  </td>

                  {/* REQUESTER */}
                  <td style={{ padding: '12px 10px', verticalAlign: 'top', width: '160px' }}>
                    <div style={{ fontWeight: 700 }}>{p.requester?.name || 'Администрация (Мастер-аккаунт)'}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 400, marginTop: '2px' }}>
                      {p.requester?.title || (p.requester?.role ? ({ ADMIN: 'Директор', MANAGER: 'Руководитель', CHIEF_ACCOUNTANT: 'Главный бухгалтер', ACCOUNTANT: 'Бухгалтер', SUPPLY: 'Снабженец', WAREHOUSE: 'Кладовщик', ENGINEER: 'Инженер', ASSEMBLER: 'Сборщик' }[p.requester.role as string] || p.requester.role) : 'ГИП / Руководство')}
                    </div>
                  </td>

                  {/* TITLE, PROJECT & SUPPLIER DETAILS */}
                  <td style={{ padding: '12px 10px', verticalAlign: 'top' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>{p.title}</div>
                    
                    {p.project && (
                      <div style={{ fontSize: '0.8rem', color: '#38bdf8', marginTop: '2px' }}>
                        Проект: {p.project.name}
                      </div>
                    )}

                    {p.items && p.items.length > 0 && (() => {
                      const stockCount = p.items.filter((it: any) => it.sourceType === 'FROM_STOCK').length;
                      const invCount = p.items.filter((it: any) => it.sourceType === 'INVOICE').length;
                      const closedCount = stockCount + invCount;
                      const isAllClosed = closedCount === p.items.length;
                      const isExpanded = expandedPurchaseIds.includes(p.id);
                      return (
                        <div style={{ marginTop: '6px', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                          <span style={{
                            fontSize: '0.74rem',
                            background: isAllClosed ? 'rgba(16, 185, 129, 0.15)' : 'rgba(56, 189, 248, 0.1)',
                            color: isAllClosed ? '#34d399' : '#38bdf8',
                            border: isAllClosed ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(56, 189, 248, 0.25)',
                            padding: '2px 8px',
                            borderRadius: '10px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontWeight: 600
                          }}>
                            {isAllClosed
                              ? `✅ Все позиции закрыты (100% — ${p.items.length} поз.)`
                              : `Закрыто: ${closedCount} из ${p.items.length} поз. (Склад: ${stockCount}, Счета: ${invCount})`}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleExpandPurchase(p.id)}
                            className="inline-btn"
                            style={{ fontSize: '0.72rem', padding: '2px 8px', background: 'rgba(255,255,255,0.08)', color: '#e2e8f0' }}
                          >
                            {isExpanded ? '▲ Скрыть позиции' : '▼ Позиции и счета'}
                          </button>
                        </div>
                      );
                    })()}
                    {(!p.items || p.items.length === 0) && p.invoices && p.invoices.length > 0 && (
                      <div style={{ marginTop: '6px' }}>
                        <button
                          type="button"
                          onClick={() => toggleExpandPurchase(p.id)}
                          className="inline-btn"
                          style={{ fontSize: '0.72rem', padding: '2px 8px', background: 'rgba(255,255,255,0.08)', color: '#e2e8f0' }}
                        >
                          {expandedPurchaseIds.includes(p.id) ? '▲ Скрыть счета' : `▼ Счета (${p.invoices.length})`}
                        </button>
                      </div>
                    )}

                    {/* SUPPLIER CARD INFO IF ENTERED BY SUPPLY */}
                    {p.supplierName && (
                      <div style={{ 
                        marginTop: '8px', 
                        padding: '8px 12px', 
                        background: 'rgba(59, 130, 246, 0.08)', 
                        border: '1px solid rgba(59, 130, 246, 0.2)', 
                        borderRadius: '6px', 
                        fontSize: '0.8rem' 
                      }}>
                        <div style={{ fontWeight: 600, color: 'var(--accent-cyan)' }}>
                          🏢 Поставщик: {p.supplierName}
                        </div>
                        <div style={{ display: 'flex', gap: '15px', marginTop: '3px', color: 'var(--text-muted)', flexWrap: 'wrap' }}>
                          {p.invoiceNumber && <span>Счет: №{p.invoiceNumber} {p.invoiceDate ? `от ${formatDate(p.invoiceDate)}` : ''}</span>}
                          {p.plannedDeliveryDate && <span>🚚 Срок: {formatDate(p.plannedDeliveryDate)}</span>}
                          {p.supplyUser && <span>Снабженец: {p.supplyUser.name}</span>}
                        </div>
                        {p.supplyComment && (
                          <div style={{ fontStyle: 'italic', marginTop: '4px', color: 'var(--text-secondary)' }}>
                            «{p.supplyComment}»
                          </div>
                        )}
                      </div>
                    )}

                    {/* ПРИЗНАК УСЛУГИ ИЛИ ГОТОВНОСТИ */}
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
                      {p.isService ? (
                        <span style={{ fontSize: '0.7rem', padding: '2px 8px', borderRadius: '999px', background: 'rgba(245, 158, 11, 0.16)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.35)', fontWeight: 600 }}>
                          🛠️ Услуга (без Д-1 и склада)
                        </span>
                      ) : p.readinessType === 'IN_PRODUCTION' ? (
                        <span style={{ fontSize: '0.7rem', padding: '2px 8px', borderRadius: '999px', background: 'rgba(245, 158, 11, 0.16)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.35)', fontWeight: 600 }}>
                          🏭 Изготовление
                        </span>
                      ) : p.readinessType === 'ON_ORDER' ? (
                        <span style={{ fontSize: '0.7rem', padding: '2px 8px', borderRadius: '999px', background: 'rgba(168, 85, 247, 0.16)', color: '#c084fc', border: '1px solid rgba(168, 85, 247, 0.35)', fontWeight: 600 }}>
                          ⚙️ В работе (под заказ)
                        </span>
                      ) : p.readinessType === 'IN_STOCK' && ['PENDING_PAYMENT_APPROVAL', 'APPROVED_FOR_PAYMENT', 'IN_TRANSIT'].includes(p.status) ? (
                        <span style={{ fontSize: '0.7rem', padding: '2px 8px', borderRadius: '999px', background: 'rgba(59, 130, 246, 0.16)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.35)', fontWeight: 600 }}>
                          🚚 В наличии → В пути после оплаты
                        </span>
                      ) : null}
                    </div>

                    {/* POA (ДОВЕРЕННОСТЬ Д-1) / EDO INFO */}
                    {!p.isService &&
                      ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(p.status) &&
                      Boolean(p.poaEmployeeName || p.poaDeliveryMethod) && (
                      <div style={{
                        marginTop: '8px',
                        padding: '8px 12px',
                        background: '#3b0764',
                        border: '1px solid #a855f7',
                        borderRadius: '6px',
                        fontSize: '0.78rem',
                        color: '#f3e8ff',
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        flexWrap: 'wrap',
                      }}>
                        <span>
                          {p.poaDeliveryMethod === 'EDO'
                            ? `🟣 Закрытие: ЭДО${p.edoEmail ? ` | Почта ЭДО: ${p.edoEmail}` : ''}${!p.isService && p.poaEmployeeName ? ` | Получатель Д-1: ${p.poaEmployeeName}` : ''}${p.supplierEdoAddress ? ` | ИД ЭДО: ${p.supplierEdoAddress}` : ''}`
                            : `🟣 ${p.poaEmployeeName ? `Доверенность на: ${p.poaEmployeeName}` : 'Доверенность Д-1'} | Общепринятый вариант (бумажный)`}
                        </span>
                        {p.poaDeliveryMethod === 'EDO' && p.edoEmail && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                            onClick={() => {
                              navigator.clipboard?.writeText(p.edoEmail);
                              showToast(`📋 Почта ЭДО скопирована: ${p.edoEmail}`, 'info');
                            }}
                          >
                            📋 Копировать
                          </button>
                        )}
                      </div>
                    )}

                    {/* УТОЧНЕНИЕ ФОРМАТА ЭДО / ПОЧТЫ ЭДО И ПОЛУЧАТЕЛЯ Д-1 (ТОЛЬКО ДЛЯ ТМЦ) */}
                    {!p.isService &&
                      (['MANAGER', 'SUPPLY', 'ADMIN', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(role) ||
                        (currentUser?.id && (p.requesterId === currentUser.id || p.poaEmployeeId === currentUser.id))) &&
                      !p.poaNumber &&
                      !['COMPLETED', 'REJECTED'].includes(p.status) && (
                      <div style={{
                        marginTop: '8px',
                        padding: '8px 10px',
                        background: 'rgba(139, 92, 246, 0.1)',
                        border: '1px solid rgba(139, 92, 246, 0.35)',
                        borderRadius: '6px',
                        fontSize: '0.75rem',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                      }}>
                        <>
                            <div style={{ fontWeight: 600, color: '#ddd6fe' }}>
                              {p.isService ? '📡 Формат закрытия документов (ЭДО / Бумага):' : '📜 Доверенность Д-1 и ЭДО (формат и получатель):'}
                            </div>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                              <button
                                type="button"
                                onClick={() => updatePurchaseStatus(p.id, p.status, { poaDeliveryMethod: 'STANDARD', poaIsEdo: false }, `poa_std_${p.id}`)}
                                className="inline-btn"
                                style={{
                                  fontSize: '0.72rem',
                                  padding: '3px 8px',
                                  background: (p.poaDeliveryMethod || 'STANDARD') === 'STANDARD' ? '#8b5cf6' : 'rgba(255,255,255,0.06)',
                                  color: '#fff',
                                }}
                              >
                                Общепринятый вариант
                              </button>
                              <button
                                type="button"
                                onClick={() => updatePurchaseStatus(p.id, p.status, { poaDeliveryMethod: 'EDO', poaIsEdo: true }, `poa_edo_${p.id}`)}
                                className="inline-btn"
                                style={{
                                  fontSize: '0.72rem',
                                  padding: '3px 8px',
                                  background: p.poaDeliveryMethod === 'EDO' ? '#0ea5e9' : 'rgba(255,255,255,0.06)',
                                  color: '#fff',
                                }}
                              >
                                По ЭДО
                              </button>
                                {!p.isService && (
                                  <select
                                    className="form-select"
                                    style={{ flex: '1 1 150px', fontSize: '0.72rem', padding: '3px 6px', height: '26px' }}
                                    value={p.poaEmployeeName || ''}
                                    onChange={(e) => {
                                      const empName = e.target.value || null;
                                      const empId = users.find((u: any) => u.name === empName)?.id || null;
                                      updatePurchaseStatus(p.id, p.status, { poaEmployeeName: empName, poaEmployeeId: empId }, `poa_emp_${p.id}`);
                                    }}
                                  >
                                    <option value="">-- На кого Д-1 --</option>
                                    {users.map((u: any) => (
                                      <option key={u.id} value={u.name}>{u.name}</option>
                                    ))}
                                  </select>
                                )}
                            </div>
                            {(p.poaDeliveryMethod === 'EDO' || p.isFirstTimeSupplier) && (
                              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                                {p.poaDeliveryMethod === 'EDO' && (
                                  <div style={{ display: 'flex', gap: '4px', alignItems: 'center', flex: '1 1 220px' }}>
                                    <input
                                      id={`edo-email-input-${p.id}`}
                                      className="form-input"
                                      type="email"
                                      placeholder="📧 Почта ЭДО (например: edo@company.kz)"
                                      defaultValue={p.edoEmail || ''}
                                      style={{ flex: 1, fontSize: '0.72rem', padding: '3px 8px', height: '26px' }}
                                      onBlur={(e) => {
                                        const val = e.target.value.trim() || null;
                                        if (val !== (p.edoEmail || null)) {
                                          updatePurchaseStatus(p.id, p.status, { edoEmail: val }, `edo_email_${p.id}`);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="inline-btn"
                                      style={{ fontSize: '0.7rem', padding: '3px 8px', background: '#0284c7', color: '#fff' }}
                                      onClick={() => {
                                        const el = document.getElementById(`edo-email-input-${p.id}`) as HTMLInputElement | null;
                                        const val = el?.value.trim() || null;
                                        updatePurchaseStatus(p.id, p.status, { edoEmail: val }, `edo_email_${p.id}`);
                                      }}
                                    >
                                      💾 Почта
                                    </button>
                                  </div>
                                )}
                                {!p.isService && (
                                  <div style={{ display: 'flex', gap: '4px', alignItems: 'center', flex: '1 1 220px' }}>
                                    <input
                                      id={`edo-input-${p.id}`}
                                      className="form-input"
                                      placeholder="Адрес ЭДО поставщика (БИН/ИИН или ID)"
                                      defaultValue={p.supplierEdoAddress || ''}
                                      style={{ flex: 1, fontSize: '0.72rem', padding: '3px 8px', height: '26px' }}
                                      onBlur={(e) => {
                                        const val = e.target.value.trim() || null;
                                        if (val !== (p.supplierEdoAddress || null)) {
                                          updatePurchaseStatus(p.id, p.status, { supplierEdoAddress: val }, `edo_addr_${p.id}`);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="inline-btn"
                                      style={{ fontSize: '0.7rem', padding: '3px 8px', background: '#0ea5e9', color: '#fff' }}
                                      onClick={() => {
                                        const el = document.getElementById(`edo-input-${p.id}`) as HTMLInputElement | null;
                                        const val = el?.value.trim() || null;
                                        updatePurchaseStatus(p.id, p.status, { supplierEdoAddress: val }, `edo_addr_${p.id}`);
                                      }}
                                    >
                                      💾 ЭДО
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        {(() => {
                          const savedDateStr = p.expectedDeliveryDate
                            ? new Date(p.expectedDeliveryDate).toISOString().split('T')[0]
                            : (p.plannedDeliveryDate ? new Date(p.plannedDeliveryDate).toISOString().split('T')[0] : '');
                          const currentVal = inlineDeliveryDates[p.id] !== undefined ? inlineDeliveryDates[p.id] : savedDateStr;
                          const isValidFullDate = (v: string) => {
                            if (!v) return true;
                            const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
                            if (!m) return false;
                            const yr = Number(m[1]);
                            return yr >= 2024 && yr <= 2035;
                          };
                          const commitDate = (valToSave: string) => {
                            if (valToSave && !isValidFullDate(valToSave)) return;
                            const payloadVal = valToSave || null;
                            if (payloadVal === (savedDateStr || null)) return;
                            setPurchases(prev =>
                              prev.map(item =>
                                item.id === p.id
                                  ? { ...item, plannedDeliveryDate: payloadVal, expectedDeliveryDate: payloadVal }
                                  : item
                              )
                            );
                            updatePurchaseStatus(
                              p.id,
                              p.status,
                              { plannedDeliveryDate: payloadVal, expectedDeliveryDate: payloadVal },
                              `deliv_date_${p.id}`
                            );
                          };
                          return (
                            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                              <span style={{ color: '#bae6fd', fontWeight: 600 }}>🚚 Ожидаемая дата доставки:</span>
                              <input
                                id={`deliv-input-${p.id}`}
                                type="date"
                                min="2024-01-01"
                                max="2035-12-31"
                                className="form-input"
                                style={{ width: 'auto', fontSize: '0.75rem', padding: '2px 8px', height: '28px', colorScheme: 'dark', cursor: 'pointer' }}
                                value={currentVal}
                                onClick={(e) => {
                                  try { (e.currentTarget as any).showPicker?.(); } catch {}
                                }}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setInlineDeliveryDates(prev => ({ ...prev, [p.id]: v }));
                                }}
                                onBlur={() => {
                                  if (currentVal && isValidFullDate(currentVal)) {
                                    commitDate(currentVal);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const el = document.getElementById(`deliv-input-${p.id}`) as any;
                                  if (el) {
                                    el.focus();
                                    try { el.showPicker?.(); } catch {}
                                  }
                                }}
                                className="inline-btn"
                                style={{ fontSize: '0.72rem', padding: '3px 7px', background: 'rgba(56, 189, 248, 0.16)', color: '#38bdf8' }}
                                title="Открыть календарь"
                              >
                                📅
                              </button>
                              {currentVal !== savedDateStr && isValidFullDate(currentVal) && (
                                <button
                                  type="button"
                                  onClick={() => commitDate(currentVal)}
                                  className="inline-btn"
                                  style={{ fontSize: '0.72rem', padding: '3px 8px', background: '#10b981', color: '#fff', fontWeight: 600 }}
                                >
                                  💾 Сохранить
                                </button>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    )}

                    {!p.isService && p.poaNumber && (
                      <div style={{ 
                        marginTop: '8px', 
                        padding: '8px 12px', 
                        background: 'rgba(139, 92, 246, 0.08)', 
                        border: '1px solid rgba(139, 92, 246, 0.25)', 
                        borderRadius: '6px', 
                        fontSize: '0.8rem' 
                      }}>
                        <div style={{ fontWeight: 600, color: '#c4b5fd', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                          <span>📜 Доверенность Д-1 №{p.poaNumber} {p.poaDate ? `от ${formatDate(p.poaDate)}` : ''}</span>
                          {p.poaIsEdo && (
                            <span style={{ fontSize: '0.7rem', padding: '2px 7px', borderRadius: '10px', background: 'rgba(14, 165, 233, 0.2)', color: '#38bdf8', border: '1px solid rgba(14, 165, 233, 0.4)' }}>
                              📡 Отправлено по ЭДО
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: '15px', marginTop: '3px', color: 'var(--text-muted)', flexWrap: 'wrap' }}>
                          {p.poaIssuedTo && <span>Выдана на: <strong>{p.poaIssuedTo}</strong></span>}
                          {!p.isService && p.poaFileUrl && (
                            <a href={p.poaFileUrl} target="_blank" rel="noreferrer" style={{ color: '#93c5fd', textDecoration: 'underline' }}>
                              📥 Скан доверенности
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    {/* ХРОНОЛОГИЧЕСКАЯ ЛЕНТА ЭТАПОВ (ТАЙМЛАЙН — ДЛЯ ВСЕХ РОЛЕЙ) */}
                    {(() => {
                      const steps = buildPurchaseTimelineSteps(p);
                      if (steps.length === 0) return null;
                      return (
                        <div style={{ marginTop: '7px', fontSize: '0.71rem', color: '#94a3b8', lineHeight: 1.4 }}>
                          ⏱️ {steps.join(' → ')}
                          {p.expectedDeliveryDate && (
                            <span style={{ marginLeft: '8px', color: '#fbbf24' }}>
                              (Ожид. доставка: {formatDate(p.expectedDeliveryDate)})
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </td>

                  {/* AMOUNT */}
                  <td className="tabular-nums" style={{ padding: '12px 10px', textAlign: 'right', fontWeight: 'bold', fontSize: '0.95rem', verticalAlign: 'top' }}>
                    {p.amount > 0 ? formatMoney(p.amount) : <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>Не указана</span>}
                  </td>

                  {/* STATUS */}
                  <td style={{ padding: '12px 10px', verticalAlign: 'top' }}>
                    {renderStatusBadge(p.status, p)}
                    {p.approvedByName && p.approvedAt && (
                      <div style={{ marginTop: '4px', fontSize: '0.7rem', color: '#34d399', fontWeight: 600 }}>
                        ✅ Утверждено: {formatDirectorSignature(p.approvedByName)} ({formatShortDateTime(p.approvedAt)})
                      </div>
                    )}
                    {p.isReimbursement && (
                      <div style={{ marginTop: '4px', fontSize: '0.7rem', color: '#34d399', fontWeight: 600 }}>
                        💳 Возмещение по чеку
                      </div>
                    )}
                  </td>

                  {/* FILES & PDF */}
                  <td style={{ padding: '12px 10px', textAlign: 'center', verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                    {renderPurchaseDocs(p)}
                  </td>

                  {/* ACTION BUTTONS ACCORDING TO ROLE & STATUS */}
                  <td style={{ padding: '12px 10px', verticalAlign: 'top' }}>
                    {renderPurchaseActions(p)}
                  </td>

                </tr>
                {expandedPurchaseIds.includes(p.id) && (
                  <tr style={{ background: 'rgba(15, 23, 42, 0.55)', borderBottom: '1px solid var(--border-color)' }}>
                    <td colSpan={6} style={{ padding: '14px 18px' }}>
                      {/* Позиции заявки */}
                      {p.items && p.items.length > 0 && (
                        <div style={{ marginBottom: '14px' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.85rem', marginBottom: '8px', color: '#93c5fd', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>📋 Позиции спецификации ({p.items.length})</span>
                            {isSupply && (p.status === 'IN_SUPPLY' || p.status === 'IN_PROCUREMENT') && (
                              <button
                                type="button"
                                onClick={() => openMultiInvoiceModal(p)}
                                className="inline-btn"
                                style={{ background: '#0ea5e9', color: '#fff', fontSize: '0.75rem', padding: '4px 10px' }}
                              >
                                + Добавить счет на оплату
                              </button>
                            )}
                          </div>
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', background: 'rgba(255,255,255,0.02)', borderRadius: '6px' }}>
                            <thead>
                              <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: 'var(--text-muted)' }}>
                                <th style={{ padding: '6px 8px', textAlign: 'left' }}>Наименование</th>
                                <th style={{ padding: '6px 8px', textAlign: 'center' }}>Кол-во</th>
                                <th style={{ padding: '6px 8px', textAlign: 'left' }}>Обеспечение</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Действие</th>
                              </tr>
                            </thead>
                            <tbody>
                              {p.items.map((it: any) => (
                                <tr key={it.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                                  <td style={{ padding: '6px 8px' }}>{it.name}</td>
                                  <td style={{ padding: '6px 8px', textAlign: 'center' }}>{it.quantity} {it.unit}</td>
                                  <td style={{ padding: '6px 8px' }}>
                                    {it.sourceType === 'FROM_STOCK' ? (
                                      <span style={{ color: '#2dd4bf', fontWeight: 600 }}>📦 Взято со склада</span>
                                    ) : it.sourceType === 'INVOICE' ? (
                                      <span style={{ color: it.isPaid ? '#10b981' : '#a78bfa', fontWeight: 600 }}>
                                        📄 По счету {it.invoice?.invoiceNumber ? `№${it.invoice.invoiceNumber}` : `#${it.invoiceId}`}
                                        {it.isPaid ? ' (💳 Оплачено)' : ' (Ожидает оплаты)'}
                                      </span>
                                    ) : (
                                      <span style={{ color: '#f59e0b' }}>⏳ Не закрыто</span>
                                    )}
                                  </td>
                                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                                    {it.sourceType === 'PENDING' && (p.status === 'IN_SUPPLY' || p.status === 'IN_PROCUREMENT') && (isSupply || isWarehouse) && (
                                      <button
                                        type="button"
                                        disabled={loadingKey === `item_stock_${it.id}`}
                                        onClick={() => handleMarkItemFromStock(p.id, it.id)}
                                        className="inline-btn"
                                        style={{ fontSize: '0.72rem', padding: '3px 8px', background: 'rgba(20, 184, 166, 0.2)', color: '#2dd4bf' }}
                                      >
                                        {loadingKey === `item_stock_${it.id}` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '📦 Взять со склада'}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {/* Счета по заявке (PurchaseInvoice) */}
                      {p.invoices && p.invoices.length > 0 && (
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '0.85rem', marginBottom: '8px', color: '#c4b5fd' }}>
                            📑 Привязанные счета на оплату ({p.invoices.length})
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            {p.invoices.map((inv: any) => (
                              <div key={inv.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '8px 12px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '6px', fontSize: '0.8rem' }}>
                                <div>
                                  <strong>{inv.supplierName || 'Поставщик'}</strong> {inv.invoiceNumber ? `• Счет №${inv.invoiceNumber}` : ''} — <strong className="tabular-nums">{formatMoney(inv.amount)}</strong>
                                  <span style={{ marginLeft: '8px', color: 'var(--text-muted)' }}>({inv.items?.length || 0} поз.)</span>
                                  {inv.fileUrl && (() => {
                                    const isInvApproved = ['APPROVED_FOR_PAYMENT', 'PAID'].includes(inv.status);
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const rawSubUrl = formatTelegramOrFileUrl(inv.fileUrl);
                                          const cachedSubStamped = isInvApproved && inv.stampedFileUrl ? inv.stampedFileUrl : null;
                                          setPreviewFile({
                                            url: cachedSubStamped || (isInvApproved ? `/api/purchases/invoice-stamped/${inv.id}?kind=subinvoice` : rawSubUrl),
                                            downloadUrl: cachedSubStamped || (isInvApproved ? `/api/purchases/invoice-stamped/${inv.id}?kind=subinvoice` : undefined),
                                            fallbackUrl: rawSubUrl,
                                            title: `📄 Счет №${inv.invoiceNumber || inv.id} (${inv.supplierName || 'Поставщик'})`,
                                            approvalStamp: isInvApproved && !cachedSubStamped
                                              ? {
                                                  approvedBy: p.approvedByName || 'Быкаев К.Ж.',
                                                date: formatDate(inv.paidAt || inv.updatedAt || inv.createdAt),
                                                projectName: p.project?.name || undefined,
                                                poaEmployeeName: p.poaEmployeeName || null,
                                                poaDeliveryMethod: p.poaDeliveryMethod || null,
                                                supplierEdoAddress: p.supplierEdoAddress || null,
                                              }
                                              : null,
                                          });
                                        }}
                                        className="inline-btn"
                                        style={{ marginLeft: '10px', color: '#38bdf8', background: 'rgba(56, 189, 248, 0.12)', fontSize: '0.72rem', padding: '2px 7px' }}
                                      >
                                        📎 Файл счета {isInvApproved ? '✅' : ''}
                                      </button>
                                    );
                                  })()}
                                </div>
                                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                  <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 7px', borderRadius: '6px', background: inv.status === 'PAID' ? 'rgba(16,185,129,0.2)' : inv.status === 'APPROVED_FOR_PAYMENT' ? 'rgba(59,130,246,0.2)' : 'rgba(245,158,11,0.2)', color: inv.status === 'PAID' ? '#10b981' : inv.status === 'APPROVED_FOR_PAYMENT' ? '#60a5fa' : '#f59e0b' }}>
                                    {inv.status === 'PAID' ? 'ОПЛАЧЕН' : inv.status === 'APPROVED_FOR_PAYMENT' ? 'УТВЕРЖДЕН' : inv.status === 'REJECTED' ? 'ОТКЛОНЕН' : 'ЖДЕТ ДИРЕКТОРА'}
                                  </span>
                                  {canCommentInvoice && (
                                    <button
                                      type="button"
                                      onClick={() => handleEditMultiInvoiceComment(inv)}
                                      className="inline-btn"
                                      style={{ background: 'rgba(245, 158, 11, 0.14)', color: '#fbbf24', fontSize: '0.71rem', padding: '2px 7px' }}
                                    >
                                      💬 Комментарий к счету
                                    </button>
                                  )}
                                  {['SUPPLY', 'ADMIN'].includes(role) &&
                                    inv.status !== 'PAID' &&
                                    !['PAID', 'PAID_AND_ORDERED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED'].includes(p.status) && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setReplaceInvModal({
                                            kind: 'sub',
                                            purchaseId: p.id,
                                            invoiceId: inv.id,
                                            fileUrl: inv.fileUrl || '',
                                            amount: String(inv.amount ?? ''),
                                            supplierName: inv.supplierName || '',
                                            invoiceNumber: inv.invoiceNumber || '',
                                            comment: inv.comment || '',
                                            wasApproved: inv.status === 'APPROVED_FOR_PAYMENT' || p.status === 'APPROVED_FOR_PAYMENT',
                                          })
                                        }
                                        className="inline-btn"
                                        style={{ background: 'rgba(56, 189, 248, 0.14)', color: '#38bdf8', fontSize: '0.71rem', padding: '2px 7px' }}
                                      >
                                        🔄 Заменить счёт
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteInvoice('sub', p.id, inv.id)}
                                        className="inline-btn"
                                        style={{ background: 'rgba(239, 68, 68, 0.14)', color: '#f87171', fontSize: '0.71rem', padding: '2px 7px' }}
                                      >
                                        🗑️ Удалить
                                      </button>
                                    </>
                                  )}
                                  {role === 'ADMIN' && isOfficeInvoiceUrl(inv.fileUrl) && (
                                    <button
                                      type="button"
                                      disabled={loadingKey === `replace_pdf_subinvoice_${inv.id}`}
                                      onClick={() => {
                                        setReplaceOfficeTarget({ kind: 'subinvoice', id: inv.id });
                                        setTimeout(() => replaceOfficeInputRef.current?.click(), 0);
                                      }}
                                      className="inline-btn"
                                      style={{ background: 'rgba(16, 185, 129, 0.18)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.4)', fontSize: '0.71rem', padding: '2px 7px', fontWeight: 600 }}
                                      title="Заменить Excel/Word файл на PDF без сброса статуса и печатей"
                                    >
                                      {loadingKey === `replace_pdf_subinvoice_${inv.id}` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '📄 Заменить файл на PDF'}
                                    </button>
                                  )}
                                  {inv.status === 'PENDING_APPROVAL' && role === 'ADMIN' && !Boolean(currentUser && (String(currentUser.login || '').toLowerCase() === 'as.bykayeva' || currentUser.id === 17 || String(currentUser.name || '').toLowerCase().includes('асия'))) && (
                                    <>
                                      <button
                                        disabled={loadingKey === `inv_${inv.id}_APPROVE`}
                                        onClick={() => handleMultiInvoiceAction(inv.id, 'APPROVE', inv.amount)}
                                        className="inline-btn"
                                        style={{ background: '#10b981', color: '#fff', fontSize: '0.72rem', padding: '3px 8px' }}
                                      >
                                        {loadingKey === `inv_${inv.id}_APPROVE` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '✅ Утвердить счет'}
                                      </button>
                                      <button
                                        disabled={loadingKey === `inv_${inv.id}_REJECT`}
                                        onClick={() => handleMultiInvoiceAction(inv.id, 'REJECT', inv.amount)}
                                        className="inline-btn"
                                        style={{ background: '#ef4444', color: '#fff', fontSize: '0.72rem', padding: '3px 8px' }}
                                      >
                                        {loadingKey === `inv_${inv.id}_REJECT` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '❌ Отклонить'}
                                      </button>
                                    </>
                                  )}
                                  {inv.status === 'APPROVED_FOR_PAYMENT' && isChiefAccountant && (
                                    <button
                                      disabled={loadingKey === `inv_${inv.id}_PAY`}
                                      onClick={() => handleMultiInvoiceAction(inv.id, 'PAY', inv.amount)}
                                      className="inline-btn"
                                      style={{ background: '#10b981', color: '#fff', fontSize: '0.72rem', padding: '3px 8px' }}
                                    >
                                      {loadingKey === `inv_${inv.id}_PAY` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💳 Подтвердить оплату'}
                                    </button>
                                  )}
                                </div>
                                {inv.comment && (
                                  <div style={{ width: '100%', fontSize: '0.76rem', color: '#fde68a', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.25)', borderRadius: '5px', padding: '4px 8px', marginTop: '2px' }}>
                                    💬 Комментарий: {inv.comment}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </React.Fragment>
              ))}
              {filteredPurchases.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ padding: '30px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    Заявок в этой категории не найдено.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <GmailPaginationBar
          page={page}
          limit={limit}
          totalCount={totalCount}
          totalPages={totalPages}
          onLimitChange={(nextLim) => {
            setLimit(nextLim);
            setPage(1);
            if (typeof window !== 'undefined') localStorage.setItem('ae_purchases_limit', String(nextLim));
          }}
          onPageChange={(nextPage) => setPage(nextPage)}
          showFilters={false}
        />
      </div>

      {/* SUPPLY PROCESSING MODAL */}
      {supplyModalPurchase && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '20px' }}>
          <div className="form-card" style={{ width: '550px', maxWidth: '100%', background: '#131b26', border: '1px solid #1e293b', borderRadius: '12px', padding: '25px' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#fff' }}>📦 Обработка снабжением (Счет на оплату)</h3>
            <div style={{ fontSize: '0.85rem', color: '#94a3b8', marginBottom: '20px' }}>
              Заявка: <strong>{supplyModalPurchase.title}</strong> (Проект: {supplyModalPurchase.project?.name})
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                  Поставщик (наименование ТОО / ИП) *
                </label>
                <input 
                  className="form-input" 
                  placeholder="Например: ТОО «ЭлектроСпецСнаб»" 
                  value={supplySupplierName} 
                  onChange={e => setSupplySupplierName(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                    Номер счета
                  </label>
                  <input 
                    className="form-input" 
                    placeholder="№ 142/АЭА" 
                    value={supplyInvoiceNumber} 
                    onChange={e => setSupplyInvoiceNumber(e.target.value)} 
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                    Дата счета
                  </label>
                  <input 
                    type="date"
                    className="form-input" 
                    value={supplyInvoiceDate} 
                    onChange={e => setSupplyInvoiceDate(e.target.value)} 
                  />
                </div>
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                    Итоговая сумма по счету (₸) *
                  </label>
                  <input 
                    type="number"
                    step="0.01"
                    className="form-input" 
                    placeholder="Сумма (KZT)" 
                    value={supplyAmount} 
                    onChange={e => setSupplyAmount(e.target.value)} 
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                    Плановый срок поставки
                  </label>
                  <input 
                    type="date"
                    className="form-input" 
                    value={supplyDeliveryDate} 
                    onChange={e => setSupplyDeliveryDate(e.target.value)} 
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                  Счет от поставщика (файл PDF/Фото или ссылка на Google Диск)
                </label>
                {supplyInvoiceFileUrl.startsWith('data:') ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.35)', borderRadius: '6px', fontSize: '0.8rem', color: '#6ee7b7' }}>
                    <span>📎 {supplyInvoiceFile ? supplyInvoiceFile.name : 'Файл счета прикреплен'}</span>
                    <button
                      type="button"
                      onClick={() => { setSupplyInvoiceFileUrl(''); setSupplyInvoiceFile(null); if (supplyFileInputRef.current) supplyFileInputRef.current.value = ''; }}
                      style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: '0.9rem' }}
                      title="Удалить файл счета"
                    >
                      ✕
                    </button>
                  </div>
                ) : (
                  <input 
                    className="form-input" 
                    placeholder="Ссылка на Google Drive / облако (или загрузите файл ниже)" 
                    value={supplyInvoiceFileUrl} 
                    onChange={e => setSupplyInvoiceFileUrl(e.target.value)} 
                  />
                )}
                <div style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="file"
                    ref={supplyFileInputRef}
                    style={{ display: 'none' }}
                    accept=".pdf,image/jpeg,image/png,image/webp"
                    onChange={handleSupplyFileChange}
                  />
                  <button
                    type="button"
                    onClick={() => supplyFileInputRef.current?.click()}
                    className="inline-btn"
                    style={{ fontSize: '0.75rem', padding: '5px 10px', background: 'rgba(255,255,255,0.08)', color: '#e2e8f0', border: '1px solid rgba(255,255,255,0.15)', borderRadius: '6px' }}
                  >
                    📎 Загрузить файл счета (PDF / Фото)
                  </button>
                  <div style={{ flex: '1 1 100%', fontSize: '0.72rem', color: '#fbbf24' }}>
                    ⚠️ Только PDF или фото! (В Excel/1С нажмите: Файл → Сохранить как PDF)
                  </div>
                  <button
                    type="button"
                    onClick={handleParseSupplyInvoice}
                    disabled={isParsingInvoice || (!supplyInvoiceFile && (!supplyInvoiceFileUrl.trim() || supplyInvoiceFileUrl.startsWith('data:')))}
                    className="inline-btn"
                    style={{
                      fontSize: '0.75rem',
                      padding: '5px 12px',
                      background: isParsingInvoice ? '#475569' : 'linear-gradient(135deg, #7c3aed, #2563eb)',
                      color: '#fff',
                      fontWeight: 600,
                      borderRadius: '6px',
                      opacity: (!supplyInvoiceFile && (!supplyInvoiceFileUrl.trim() || supplyInvoiceFileUrl.startsWith('data:'))) ? 0.45 : 1,
                      cursor: (isParsingInvoice || (!supplyInvoiceFile && (!supplyInvoiceFileUrl.trim() || supplyInvoiceFileUrl.startsWith('data:')))) ? 'not-allowed' : 'pointer'
                    }}
                    title="Автоматически считать Поставщика, Номер, Дату и Сумму из счета через ИИ"
                  >
                    {isParsingInvoice ? '⏳ Распознаю счет...' : '✨ Распознать реквизиты (ИИ)'}
                  </button>
                </div>
              </div>

              {!supplyModalPurchase.isService && (
              <>
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.25)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>Готовность товара у поставщика:</label>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => setSupplyReadinessType('IN_STOCK')} className="inline-btn" style={{ flex: 1, fontSize: '0.73rem', background: supplyReadinessType === 'IN_STOCK' ? '#3b82f6' : 'rgba(255,255,255,0.06)', color: '#fff' }}>
                    1. В наличии
                  </button>
                  <button type="button" onClick={() => setSupplyReadinessType('IN_PRODUCTION')} className="inline-btn" style={{ flex: 1, fontSize: '0.73rem', background: supplyReadinessType === 'IN_PRODUCTION' ? '#f59e0b' : 'rgba(255,255,255,0.06)', color: '#fff' }}>
                    2. На изготовлении
                  </button>
                  <button type="button" onClick={() => setSupplyReadinessType('ON_ORDER')} className="inline-btn" style={{ flex: 1, fontSize: '0.73rem', background: supplyReadinessType === 'ON_ORDER' ? '#a855f7' : 'rgba(255,255,255,0.06)', color: '#fff' }}>
                    3. Под заказ
                  </button>
                </div>
              </div>
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(139,92,246,0.08)', border: '1px solid rgba(139,92,246,0.25)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={supplyFirstTime} onChange={(e) => setSupplyFirstTime(e.target.checked)} />
                  Покупка у этого поставщика первый раз
                </label>
                {supplyFirstTime || supplyPoaMethod === 'EDO' ? (
                  <input
                    className="form-input"
                    placeholder="Адрес ЭДО поставщика"
                    value={supplyEdoAddress}
                    onChange={(e) => setSupplyEdoAddress(e.target.value)}
                  />
                ) : null}
                {supplyPoaMethod === 'EDO' && (
                  <input
                    className="form-input"
                    type="email"
                    placeholder="📧 Почта ЭДО (например: edo@company.kz)"
                    value={supplyEdoEmail}
                    onChange={(e) => setSupplyEdoEmail(e.target.value)}
                  />
                )}
                <select className="form-select" value={supplyPoaEmployee} onChange={(e) => setSupplyPoaEmployee(e.target.value)}>
                  <option value="">-- На кого выписывать доверенность Д-1 --</option>
                  {users.map((u: any) => (
                    <option key={u.id} value={u.name}>{u.name}</option>
                  ))}
                </select>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button type="button" onClick={() => setSupplyPoaMethod('STANDARD')} className="inline-btn" style={{ flex: 1, background: supplyPoaMethod === 'STANDARD' ? '#8b5cf6' : 'rgba(255,255,255,0.06)', color: '#fff', fontSize: '0.75rem' }}>
                    Общепринятый вариант
                  </button>
                  <button type="button" onClick={() => setSupplyPoaMethod('EDO')} className="inline-btn" style={{ flex: 1, background: supplyPoaMethod === 'EDO' ? '#0ea5e9' : 'rgba(255,255,255,0.06)', color: '#fff', fontSize: '0.75rem' }}>
                    По ЭДО
                  </button>
                </div>
              </div>
              </>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                  Комментарий снабженца / условия (предоплата, доставка)
                </label>
                <input 
                  className="form-input" 
                  placeholder="Например: 100% предоплата, доставка за наш счет, срок 3 дня" 
                  value={supplyComment} 
                  onChange={e => setSupplyComment(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', marginTop: '15px' }}>
                <button 
                  type="button" 
                  className="inline-btn" 
                  onClick={() => setSupplyModalPurchase(null)}
                  style={{ background: 'rgba(255,255,255,0.1)' }}
                >
                  Отмена
                </button>

                <div style={{ display: 'flex', gap: '10px' }}>
                  <button 
                    type="button" 
                    className="inline-btn" 
                    onClick={() => handleSupplyModalSubmit('IN_PROCUREMENT')}
                    style={{ background: '#3b82f6', color: '#fff' }}
                  >
                    💾 Сохранить черновик
                  </button>
                  <button 
                    type="button" 
                    className="btn-submit" 
                    onClick={() => handleSupplyModalSubmit('PENDING_PAYMENT_APPROVAL')}
                    style={{ background: '#10b981', color: '#fff' }}
                  >
                    🚀 Отправить Директору на утверждение
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EDIT MODAL */}
      {editingPurchase && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '20px' }}>
          <div className="form-card" style={{ width: '500px', maxHeight: '90vh', overflowY: 'auto', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '20px' }}>Редактировать заявку #{editingPurchase.id}</h3>
            <form onSubmit={handleEditSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
              <input className="form-input" value={editingPurchase.title} onChange={e => setEditingPurchase({...editingPurchase, title: e.target.value})} required />
              <select className="form-select" value={editingPurchase.discipline || 'GENERAL'} onChange={e => setEditingPurchase({...editingPurchase, discipline: e.target.value})}>
                <option value="KIP">🎛️ Направление: КИПиА</option>
                <option value="ELECTRO">⚡ Направление: Электрика</option>
                <option value="GENERAL">📦 Направление: Общее</option>
              </select>
              <div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '5px' }}>Тип заявки:</div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={() => setEditingPurchase({ ...editingPurchase, isService: false })}
                    className="inline-btn"
                    style={{
                      flex: 1,
                      padding: '7px 10px',
                      background: !editingPurchase.isService ? '#3b82f6' : 'rgba(255,255,255,0.06)',
                      color: '#fff',
                      fontWeight: 600,
                    }}
                  >
                    📦 ТМЦ
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingPurchase({
                        ...editingPurchase,
                        isService: true,
                        poaEmployeeId: null,
                        poaEmployeeName: '',
                        poaNumber: '',
                        poaDate: null,
                        poaDeliveryMethod: 'STANDARD',
                        poaIsEdo: false,
                        supplierEdoAddress: '',
                        edoEmail: '',
                      })
                    }
                    className="inline-btn"
                    style={{
                      flex: 1,
                      padding: '7px 10px',
                      background: editingPurchase.isService ? '#f59e0b' : 'rgba(255,255,255,0.06)',
                      color: '#fff',
                      fontWeight: 600,
                    }}
                  >
                    🛠️ Услуга
                  </button>
                </div>
                {editingPurchase.isService && editingPurchase.paidAt && (
                  <div style={{ fontSize: '0.74rem', color: '#fbbf24', marginTop: '5px' }}>
                    ℹ️ Заявка уже оплачена: при сохранении как «Услуга» поля Д-1 очистятся, а статус сменится на «Оплачено / Ожидает АВР».
                  </div>
                )}
              </div>
              <input className="form-input" type="number" step="0.01" value={editingPurchase.amount} onChange={e => setEditingPurchase({...editingPurchase, amount: e.target.value})} required />
              <select className="form-select" value={editingPurchase.projectId || ''} onChange={e => setEditingPurchase({...editingPurchase, projectId: e.target.value})}>
                <option value="">-- Без проекта --</option>
                {projects.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <input className="form-input" placeholder="Поставщик" value={editingPurchase.supplierName || ''} onChange={e => setEditingPurchase({...editingPurchase, supplierName: e.target.value})} />
              <input className="form-input" placeholder="Номер счета" value={editingPurchase.invoiceNumber || ''} onChange={e => setEditingPurchase({...editingPurchase, invoiceNumber: e.target.value})} />
              <input className="form-input" placeholder="Ссылка на скан" value={editingPurchase.fileUrl || ''} onChange={e => setEditingPurchase({...editingPurchase, fileUrl: e.target.value})} />
              <input className="form-input" placeholder="Комментарий к заявке / доставке" value={editingPurchase.supplyComment || ''} onChange={e => setEditingPurchase({...editingPurchase, supplyComment: e.target.value})} />
              {canCommentInvoice && (
                <input className="form-input" placeholder="💬 Комментарий к счету" value={editingPurchase.invoiceComment || ''} onChange={e => setEditingPurchase({...editingPurchase, invoiceComment: e.target.value})} />
              )}
              {!editingPurchase.isService && (
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(139, 92, 246, 0.1)', border: '1px solid rgba(139, 92, 246, 0.3)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '0.76rem', fontWeight: 600, color: '#ddd6fe' }}>
                  📜 Доверенность Д-1 (получатель и формат):
                </div>
                {!editingPurchase.isService && (
                  <select
                    className="form-select"
                    value={editingPurchase.poaEmployeeName || ''}
                    onChange={(e) => {
                      const name = e.target.value;
                      const empId = users.find((u: any) => u.name === name)?.id || null;
                      setEditingPurchase({ ...editingPurchase, poaEmployeeName: name, poaEmployeeId: empId });
                    }}
                  >
                    <option value="">-- Получатель по Д-1 не выбран --</option>
                    {users.map((u: any) => (
                      <option key={u.id} value={u.name}>{u.name}</option>
                    ))}
                  </select>
                )}
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={() => setEditingPurchase({ ...editingPurchase, poaDeliveryMethod: 'STANDARD', poaIsEdo: false })}
                    className="inline-btn"
                    style={{ flex: 1, fontSize: '0.73rem', background: (editingPurchase.poaDeliveryMethod || 'STANDARD') === 'STANDARD' ? '#8b5cf6' : 'rgba(255,255,255,0.06)', color: '#fff' }}
                  >
                    Общепринятый (бумажный)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingPurchase({ ...editingPurchase, poaDeliveryMethod: 'EDO', poaIsEdo: true })}
                    className="inline-btn"
                    style={{ flex: 1, fontSize: '0.73rem', background: editingPurchase.poaDeliveryMethod === 'EDO' ? '#0ea5e9' : 'rgba(255,255,255,0.06)', color: '#fff' }}
                  >
                    По ЭДО
                  </button>
                </div>
                {editingPurchase.poaDeliveryMethod === 'EDO' && (
                  <>
                    <input
                      className="form-input"
                      type="email"
                      placeholder="📧 Адрес почты ЭДО (например: edo@company.kz)"
                      value={editingPurchase.edoEmail || ''}
                      onChange={(e) => setEditingPurchase({ ...editingPurchase, edoEmail: e.target.value })}
                    />
                    {!editingPurchase.isService && (
                      <input
                        className="form-input"
                        placeholder="Адрес ЭДО поставщика (БИН/ИИН или ID)"
                        value={editingPurchase.supplierEdoAddress || ''}
                        onChange={(e) => setEditingPurchase({ ...editingPurchase, supplierEdoAddress: e.target.value })}
                      />
                    )}
                  </>
                )}
              </div>
              )}
              {Array.isArray(editingPurchase.items) && (
                <div style={{ padding: '8px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '170px', overflowY: 'auto' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)', fontWeight: 600 }}>Позиции ({editingPurchase.items.length}):</span>
                    <button
                      type="button"
                      className="inline-btn"
                      style={{ fontSize: '0.7rem', padding: '2px 7px', background: 'rgba(59, 130, 246, 0.2)', color: '#60a5fa' }}
                      onClick={() =>
                        setEditingPurchase({
                          ...editingPurchase,
                          items: [...editingPurchase.items, { name: '', quantity: 1, unit: 'шт', price: 0, total: 0 }],
                        })
                      }
                    >
                      + Позиция
                    </button>
                  </div>
                  {editingPurchase.items.map((it: any, idx: number) => (
                    <div key={it.id || `new-${idx}`} style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                      <input
                        className="form-input"
                        style={{ flex: 2, fontSize: '0.75rem', padding: '4px 6px' }}
                        placeholder="Наименование"
                        value={it.name || ''}
                        onChange={(e) => {
                          const next = [...editingPurchase.items];
                          next[idx] = { ...next[idx], name: e.target.value };
                          setEditingPurchase({ ...editingPurchase, items: next });
                        }}
                      />
                      <input
                        className="form-input"
                        type="number"
                        step="0.01"
                        style={{ width: '58px', fontSize: '0.75rem', padding: '4px 6px' }}
                        value={it.quantity ?? 1}
                        onChange={(e) => {
                          const next = [...editingPurchase.items];
                          const q = Number(e.target.value) || 0;
                          next[idx] = { ...next[idx], quantity: q, total: q * (Number(next[idx].price) || 0) };
                          setEditingPurchase({ ...editingPurchase, items: next });
                        }}
                      />
                      <input
                        className="form-input"
                        style={{ width: '48px', fontSize: '0.75rem', padding: '4px 6px' }}
                        value={it.unit || 'шт'}
                        onChange={(e) => {
                          const next = [...editingPurchase.items];
                          next[idx] = { ...next[idx], unit: e.target.value };
                          setEditingPurchase({ ...editingPurchase, items: next });
                        }}
                      />
                      <button
                        type="button"
                        className="inline-btn"
                        style={{ padding: '2px 6px', background: 'rgba(239, 68, 68, 0.2)', color: '#ef4444', fontSize: '0.72rem' }}
                        onClick={() => {
                          const next = editingPurchase.items.filter((_: any, i: number) => i !== idx);
                          setEditingPurchase({ ...editingPurchase, items: next });
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {role === 'ADMIN' && (
                <div>
                  <label style={{ fontSize: '0.78rem', color: '#fbbf24', display: 'block', marginBottom: '5px', fontWeight: 600 }}>
                    Текущая стадия / Статус заявки (ADMIN)
                  </label>
                  <select
                    className="form-select"
                    value={editingPurchase.status || 'NEW'}
                    onChange={e => setEditingPurchase({ ...editingPurchase, status: e.target.value })}
                  >
                    <option value="PENDING_DEPARTMENT_HEAD">0. Ожидает рук. направления</option>
                    <option value="NEW">1. Новая</option>
                    <option value="IN_SUPPLY">2. В работе у снабжения</option>
                    <option value="PENDING_PAYMENT_APPROVAL">3. На утверждении Директора</option>
                    <option value="APPROVED_FOR_PAYMENT">4. Утверждено к оплате</option>
                    {editingPurchase.isService ? (
                      <>
                        <option value="AWAITING_ACT">5. Оплачено / Ожидает АВР</option>
                        <option value="COMPLETED">6. Принято по АВР</option>
                      </>
                    ) : (
                      <>
                        <option value="PAID">5. Оплачено</option>
                        <option value="IN_TRANSIT">6. В пути</option>
                        <option value="PARTIALLY_DELIVERED">6.5. Принято частично</option>
                        <option value="DELIVERED">7. Принято на склад</option>
                        {editingPurchase.isReimbursement && (
                          <option value="COMPLETED">7. Возмещено сотруднику</option>
                        )}
                      </>
                    )}
                    <option value="REJECTED">❌ Отклонено</option>
                  </select>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                    При откате стадии назад данные закрытия отменённых этапов (приемка, АВР) сбросятся автоматически.
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <button type="button" className="inline-btn" onClick={() => setEditingPurchase(null)}>Отмена</button>
                <button type="submit" className="btn-submit">Сохранить</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POA (ДОВЕРЕННОСТЬ Д-1) MODAL */}
      {poaModalPurchase && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div className="form-card" style={{ width: '440px', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '6px' }}>📜 Доверенность Д-1 (Заявка #{poaModalPurchase.id})</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '10px' }}>
              {poaModalPurchase.title} {poaModalPurchase.supplierName ? `— ${poaModalPurchase.supplierName}` : ''}
            </p>
            {Boolean(poaModalPurchase.poaEmployeeName || poaModalPurchase.poaDeliveryMethod) && (
              <div style={{ marginBottom: '14px', padding: '7px 10px', borderRadius: '6px', background: '#3b0764', border: '1px solid #a855f7', color: '#f3e8ff', fontSize: '0.78rem', fontWeight: 600 }}>
                🟣 {poaModalPurchase.poaEmployeeName ? `Доверенность на: ${poaModalPurchase.poaEmployeeName}` : 'Доверенность Д-1'} |{' '}
                {poaModalPurchase.poaDeliveryMethod === 'EDO'
                  ? `По ЭДО (${poaModalPurchase.supplierEdoAddress || 'адрес ЭДО не указан'})`
                  : 'Общепринятый вариант (бумажный)'}
              </div>
            )}
            <form onSubmit={handlePoaSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Номер доверенности Д-1 (необязательно при загрузке файла)</label>
                <input
                  className="form-input"
                  placeholder="Например: 145"
                  value={poaNumber}
                  onChange={e => setPoaNumber(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Дата выдачи</label>
                <input
                  className="form-input"
                  type="date"
                  value={poaDate}
                  onChange={e => setPoaDate(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>На кого выдана (ФИО снабженца / экспедитора)</label>
                <input
                  className="form-input"
                  placeholder="ФИО получателя ТМЦ"
                  value={poaIssuedTo}
                  onChange={e => setPoaIssuedTo(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '4px' }}>
                <button
                  type="button"
                  onClick={() => setPoaIsEdo(false)}
                  className="inline-btn"
                  style={{ flex: 1, background: !poaIsEdo ? '#8b5cf6' : 'rgba(255,255,255,0.06)', color: !poaIsEdo ? '#fff' : 'var(--text-muted)' }}
                >
                  📎 Скан документа
                </button>
                <button
                  type="button"
                  onClick={() => setPoaIsEdo(true)}
                  className="inline-btn"
                  style={{ flex: 1, background: poaIsEdo ? '#0ea5e9' : 'rgba(255,255,255,0.06)', color: poaIsEdo ? '#fff' : 'var(--text-muted)' }}
                >
                  📡 Отправлено по ЭДО
                </button>
              </div>
              {!poaIsEdo && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Скан доверенности (ссылка или файл)</label>
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <input
                      className="form-input"
                      placeholder="https://..."
                      value={poaFileUrl}
                      onChange={e => setPoaFileUrl(e.target.value)}
                    />
                    <input
                      type="file"
                      accept=".pdf,image/*"
                      style={{ maxWidth: '140px', fontSize: '0.75rem' }}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        const url = await uploadFileCompressed(f, 'poa', getAuthHeaders());
                        setPoaFileUrl(url);
                        showToast('📎 Скан доверенности сжат и загружен', 'info');
                      }}
                    />
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                <button type="button" className="inline-btn" onClick={() => setPoaModalPurchase(null)}>Отмена</button>
                <button type="submit" disabled={loadingKey === `poa_${poaModalPurchase.id}`} className="btn-submit" style={{ background: poaIsEdo ? '#0ea5e9' : '#8b5cf6' }}>
                  {loadingKey === `poa_${poaModalPurchase.id}` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : poaIsEdo ? '📡 Сохранить (ЭДО)' : '📜 Выдать доверенность'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MULTI-INVOICE MODAL (+ Добавить счет на оплату) */}
      {multiInvoiceModalPurchase && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div className="form-card" style={{ width: '520px', maxHeight: '90vh', overflowY: 'auto', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '6px' }}>📑 Добавить счет на оплату (Заявка #{multiInvoiceModalPurchase.id})</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '14px' }}>
              {multiInvoiceModalPurchase.title}
            </p>
            <form onSubmit={handleCreateMultiInvoice} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <input className="form-input" placeholder="Поставщик (ТОО / ИП) *" value={multiInvSupplier} onChange={e => setMultiInvSupplier(e.target.value)} required />
              <div style={{ display: 'flex', gap: '8px' }}>
                <input className="form-input" placeholder="Номер счета" value={multiInvNumber} onChange={e => setMultiInvNumber(e.target.value)} />
                <input className="form-input" type="number" step="0.01" min="0.01" placeholder="Сумма счета (₸) *" value={multiInvAmount} onChange={e => setMultiInvAmount(e.target.value)} required />
              </div>
              <input
                className="form-input"
                placeholder="💬 Комментарий к счету (для Директора и Бухгалтерии)"
                value={multiInvComment}
                onChange={(e) => setMultiInvComment(e.target.value)}
              />
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Файл счета (PDF / фото) или ссылка</label>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <input className="form-input" placeholder="https://..." value={multiInvFileUrl} onChange={e => setMultiInvFileUrl(e.target.value)} />
                  <input
                    type="file"
                    accept=".pdf,image/jpeg,image/png,image/webp"
                    style={{ maxWidth: '150px', fontSize: '0.75rem' }}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (/\.(xlsx?|docx?)$/i.test(f.name)) {
                        e.target.value = '';
                        showToast('Загрузка счетов в формате Excel и Word запрещена. Сохраните счёт в PDF (Файл → Сохранить как PDF)', 'error');
                        return;
                      }
                      const url = await uploadFileCompressed(f, 'invoices', getAuthHeaders());
                      setMultiInvFileUrl(url);
                      showToast('📎 Файл счета сжат и загружен', 'info');
                    }}
                  />
                </div>
                <div style={{ fontSize: '0.7rem', color: '#fbbf24', marginTop: '3px' }}>
                  ⚠️ Только PDF или фото! (В Excel/1С нажмите: Файл → Сохранить как PDF)
                </div>
              </div>
              {!multiInvoiceModalPurchase.isService && (
              <>
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.25)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>Готовность товара у поставщика:</label>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => setMultiInvReadinessType('IN_STOCK')} className="inline-btn" style={{ flex: 1, fontSize: '0.73rem', background: multiInvReadinessType === 'IN_STOCK' ? '#3b82f6' : 'rgba(255,255,255,0.06)', color: '#fff' }}>
                    1. В наличии
                  </button>
                  <button type="button" onClick={() => setMultiInvReadinessType('IN_PRODUCTION')} className="inline-btn" style={{ flex: 1, fontSize: '0.73rem', background: multiInvReadinessType === 'IN_PRODUCTION' ? '#f59e0b' : 'rgba(255,255,255,0.06)', color: '#fff' }}>
                    2. На изготовлении
                  </button>
                  <button type="button" onClick={() => setMultiInvReadinessType('ON_ORDER')} className="inline-btn" style={{ flex: 1, fontSize: '0.73rem', background: multiInvReadinessType === 'ON_ORDER' ? '#a855f7' : 'rgba(255,255,255,0.06)', color: '#fff' }}>
                    3. Под заказ
                  </button>
                </div>
              </div>
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(139,92,246,0.08)', border: '1px solid rgba(139,92,246,0.25)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={multiInvFirstTime} onChange={(e) => setMultiInvFirstTime(e.target.checked)} />
                  Покупка у этого поставщика первый раз
                </label>
                {(multiInvFirstTime || multiInvPoaMethod === 'EDO') && (
                  <input
                    className="form-input"
                    placeholder="Адрес ЭДО поставщика"
                    value={multiInvEdoAddress}
                    onChange={(e) => setMultiInvEdoAddress(e.target.value)}
                  />
                )}
                {multiInvPoaMethod === 'EDO' && (
                  <input
                    className="form-input"
                    type="email"
                    placeholder="📧 Почта ЭДО (например: edo@company.kz)"
                    value={multiInvEdoEmail}
                    onChange={(e) => setMultiInvEdoEmail(e.target.value)}
                  />
                )}
                <select className="form-select" value={multiInvPoaEmployee} onChange={(e) => setMultiInvPoaEmployee(e.target.value)}>
                  <option value="">-- На кого выписывать доверенность Д-1 --</option>
                  {users.map((u: any) => (
                    <option key={u.id} value={u.name}>{u.name}</option>
                  ))}
                </select>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button type="button" onClick={() => setMultiInvPoaMethod('STANDARD')} className="inline-btn" style={{ flex: 1, background: multiInvPoaMethod === 'STANDARD' ? '#8b5cf6' : 'rgba(255,255,255,0.06)', color: '#fff', fontSize: '0.75rem' }}>
                    Общепринятый вариант
                  </button>
                  <button type="button" onClick={() => setMultiInvPoaMethod('EDO')} className="inline-btn" style={{ flex: 1, background: multiInvPoaMethod === 'EDO' ? '#0ea5e9' : 'rgba(255,255,255,0.06)', color: '#fff', fontSize: '0.75rem' }}>
                    По ЭДО
                  </button>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    🚚 Ожидаемая дата доставки (можно указать до доверенности)
                  </label>
                  <input
                    className="form-input"
                    type="date"
                    value={multiInvDeliveryDate}
                    onChange={(e) => setMultiInvDeliveryDate(e.target.value)}
                  />
                </div>
              </div>
              </>
              )}
              {multiInvoiceModalPurchase.items && multiInvoiceModalPurchase.items.length > 0 && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '6px' }}>Отметьте позиции, входящие в этот счет:</label>
                  <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: '6px', padding: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {multiInvoiceModalPurchase.items.map((it: any) => {
                      const disabled = it.sourceType !== 'PENDING';
                      const checked = multiInvItemIds.includes(it.id);
                      return (
                        <label key={it.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', opacity: disabled ? 0.45 : 1 }}>
                          <input
                            type="checkbox"
                            disabled={disabled}
                            checked={checked}
                            onChange={(e) => {
                              setMultiInvItemIds((prev) =>
                                e.target.checked ? [...prev, it.id] : prev.filter((id) => id !== it.id)
                              );
                            }}
                          />
                          <span>{it.name} ({it.quantity} {it.unit})</span>
                          {disabled && <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>({it.sourceType === 'FROM_STOCK' ? 'Склад' : 'Уже в счете'})</span>}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                <button type="button" className="inline-btn" onClick={() => setMultiInvoiceModalPurchase(null)}>Отмена</button>
                <button type="submit" disabled={loadingKey === `multi_inv_create_${multiInvoiceModalPurchase.id}`} className="btn-submit">
                  {loadingKey === `multi_inv_create_${multiInvoiceModalPurchase.id}` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : 'Сохранить счет'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* IN-TRANSIT MODAL (В пути + Предполагаемая дата доставки) */}
      {inTransitModalPurchase && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div className="form-card" style={{ width: '420px', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '8px' }}>🚚 Отгрузка в пути (Заявка #{inTransitModalPurchase.id})</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '14px' }}>
              {inTransitModalPurchase.title}
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await updatePurchaseStatus(
                  inTransitModalPurchase.id,
                  'IN_TRANSIT',
                  { expectedDeliveryDate },
                  `pur_${inTransitModalPurchase.id}_IN_TRANSIT`
                );
                setInTransitModalPurchase(null);
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
            >
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Предполагаемая дата доставки на склад *
                </label>
                <input
                  className="form-input"
                  type="date"
                  value={expectedDeliveryDate}
                  onChange={(e) => setExpectedDeliveryDate(e.target.value)}
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button type="button" className="inline-btn" onClick={() => setInTransitModalPurchase(null)}>Отмена</button>
                <button type="submit" disabled={loadingKey === `pur_${inTransitModalPurchase.id}_IN_TRANSIT`} className="btn-submit" style={{ background: '#3b82f6' }}>
                  {loadingKey === `pur_${inTransitModalPurchase.id}_IN_TRANSIT` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '🚚 Подтвердить «В пути»'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* WAREHOUSE DELIVERY NOTE MODAL (Частичная или полная приемка на склад) */}
      {deliveryModalPurchase && (() => {
        const isEdoPoa = Boolean(deliveryModalPurchase.poaIsEdo || deliveryModalPurchase.poaDeliveryMethod === 'EDO');
        const waybillMissing = !isEdoPoa && !deliveryNoteUrl.trim();
        const isDirectorApproved = ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(deliveryModalPurchase.status);
        return (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div className="form-card" style={{ width: '540px', maxHeight: '90vh', overflowY: 'auto', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '6px' }}>📥 Приёмка поставки на склад (Заявка #{deliveryModalPurchase.id})</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '10px' }}>
              Укажите фактически принятое количество по позициям и прикрепите фото/PDF накладной.
            </p>
            {deliveryModalPurchase.invoiceFileUrl && (
              <div style={{ marginBottom: '12px' }}>
                <button
                  type="button"
                  onClick={() => setPreviewFile({
                    url: isDirectorApproved
                      ? `/api/purchases/invoice-stamped/${deliveryModalPurchase.id}`
                      : (deliveryModalPurchase.invoiceFileUrl.startsWith('data:') ? `/api/purchases/invoice-file?id=${deliveryModalPurchase.id}` : formatTelegramOrFileUrl(deliveryModalPurchase.invoiceFileUrl)),
                    downloadUrl: isDirectorApproved ? `/api/purchases/invoice-stamped/${deliveryModalPurchase.id}` : undefined,
                    title: `📄 Счет поставщика (Заявка #${deliveryModalPurchase.id})`,
                    approvalStamp: isDirectorApproved
                      ? {
                          approvedBy: 'Быкаев К.Ж.',
                          date: formatDate(deliveryModalPurchase.approvedAt || deliveryModalPurchase.paidAt || deliveryModalPurchase.updatedAt || deliveryModalPurchase.createdAt),
                          projectName: deliveryModalPurchase.project?.name || undefined,
                          poaEmployeeName: deliveryModalPurchase.poaEmployeeName || null,
                          poaDeliveryMethod: deliveryModalPurchase.poaDeliveryMethod || null,
                          supplierEdoAddress: deliveryModalPurchase.supplierEdoAddress || null,
                        }
                      : null,
                  })}
                  className="inline-btn"
                  style={{ background: 'rgba(139, 92, 246, 0.2)', color: '#c4b5fd', border: '1px solid rgba(139, 92, 246, 0.45)', fontWeight: 600, padding: '6px 12px' }}
                >
                  📄 Открыть счет поставщика
                </button>
              </div>
            )}
            <form onSubmit={handleDeliveryConfirm} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {deliveryModalPurchase.items && deliveryModalPurchase.items.length > 0 && (
                <div style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '8px', display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '200px', overflowY: 'auto' }}>
                  {deliveryModalPurchase.items.map((it: any) => {
                    const rem = Math.max(0, (Number(it.quantity) || 0) - (Number(it.deliveredQty) || 0));
                    return (
                      <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '0.8rem' }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 600 }}>{it.name}</div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                            Заказано: {it.quantity} {it.unit} • Принято: {it.deliveredQty || 0} • Осталось: {rem}
                          </div>
                        </div>
                        <input
                          className="form-input"
                          type="number"
                          step="0.01"
                          min="0"
                          style={{ width: '90px' }}
                          value={deliveryItemQtys[it.id] ?? ''}
                          onChange={(e) => setDeliveryItemQtys((prev) => ({ ...prev, [it.id]: e.target.value }))}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
              <input
                className="form-input"
                placeholder="Комментарий при приёмке (необязательно, например: Принято в полном объёме)"
                value={deliveryComment}
                onChange={(e) => setDeliveryComment(e.target.value)}
              />
              <input
                className="form-input"
                placeholder="Номер накладной (необязательно)"
                value={deliveryWaybillNumber}
                onChange={(e) => setDeliveryWaybillNumber(e.target.value)}
              />
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Фото товара / упаковки или скан накладной (необязательно)
                </label>
                <input
                  type="file"
                  accept=".pdf,image/*"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const url = await uploadFileCompressed(f, 'waybills', getAuthHeaders());
                    setDeliveryNoteUrl(url);
                    showToast('📎 Файл сжат и загружен в облако', 'info');
                  }}
                />
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                <button type="button" className="inline-btn" onClick={() => setDeliveryModalPurchase(null)}>Отмена</button>
                <button
                  type="submit"
                  disabled={loadingKey === `pur_${deliveryModalPurchase.id}_RECEIVE_DELIVERY`}
                  className="btn-submit"
                  style={{
                    background: '#14b8a6',
                    cursor: 'pointer',
                  }}
                >
                  {loadingKey === `pur_${deliveryModalPurchase.id}_RECEIVE_DELIVERY` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '📦 Подтвердить приёмку ТМЦ'}
                </button>
              </div>
            </form>
          </div>
        </div>
        );
      })()}

      {/* SERVICE AVR ACCEPTANCE MODAL */}
      {actModalPurchase && (
        <div className="modal-overlay" onClick={() => setActModalPurchase(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <h3 style={{ marginTop: 0 }}>📄 Приемка услуги по АВР (Заявка #{actModalPurchase.id})</h3>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginBottom: '12px' }}>
              {actModalPurchase.title} • {actModalPurchase.project?.name || 'Без проекта'}
            </p>
            <form onSubmit={submitServiceAct} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.86rem', cursor: 'pointer', padding: '8px 10px', borderRadius: '8px', background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.25)' }}>
                <input
                  type="checkbox"
                  checked={actIsEdo}
                  onChange={(e) => setActIsEdo(e.target.checked)}
                />
                📡 АВР подписан по ЭДО
              </label>

              <input
                className="form-input"
                placeholder="Номер и дата АВР (опционально, например: АВР №45 от 01.12.2026)"
                value={actNumber}
                onChange={(e) => setActNumber(e.target.value)}
              />

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Фото или PDF Акта выполненных работ (авто-сжатие изображений)
                </label>
                <input
                  type="file"
                  accept=".pdf,image/*"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setIsUploadingAct(true);
                    try {
                      const url = await uploadFileCompressed(f, 'acts', getAuthHeaders());
                      setActFileUrl(url);
                      showToast('📎 АВР сжат и загружен в облако', 'info');
                    } catch {
                      showToast('Ошибка загрузки файла АВР', 'error');
                    } finally {
                      setIsUploadingAct(false);
                    }
                  }}
                />
                {isUploadingAct && (
                  <div style={{ fontSize: '0.76rem', color: '#38bdf8', marginTop: '4px' }}>⏳ Загрузка файла в облако...</div>
                )}
                {actFileUrl && (
                  <div style={{ fontSize: '0.76rem', color: '#34d399', marginTop: '4px' }}>✅ Файл АВР прикреплен</div>
                )}
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                <button type="button" className="inline-btn" onClick={() => setActModalPurchase(null)}>Отмена</button>
                <button
                  type="submit"
                  disabled={isUploadingAct || loadingKey === `pur_${actModalPurchase.id}_ACCEPT_ACT`}
                  className="btn-submit"
                  style={{ background: '#10b981' }}
                >
                  {loadingKey === `pur_${actModalPurchase.id}_ACCEPT_ACT` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '✅ Подтвердить приемку услуги'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {replaceInvModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '16px' }}>
          <div className="form-card" style={{ width: '480px', maxWidth: '100%', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '8px' }}>
              🔄 Заменить счёт (Заявка #{replaceInvModal.purchaseId})
            </h3>
            {replaceInvModal.wasApproved && (
              <div style={{ marginBottom: '12px', padding: '8px 10px', borderRadius: '6px', background: 'rgba(245, 158, 11, 0.14)', border: '1px solid rgba(245, 158, 11, 0.35)', color: '#fde68a', fontSize: '0.78rem' }}>
                ⚠️ Заявка уже утверждена директором. После замены счёта виза одобрения будет автоматически сброшена, и заявка уйдёт на повторное утверждение.
              </div>
            )}
            <form onSubmit={handleSubmitReplaceInvoice} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Новый файл счёта (PDF / фото) *
                </label>
                <input
                  type="file"
                  accept=".pdf,image/jpeg,image/png,image/webp"
                  disabled={isReplacingInvFile}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    if (/\.(xlsx?|docx?)$/i.test(f.name)) {
                      e.target.value = '';
                      showToast('Загрузка счетов в формате Excel и Word запрещена. Сохраните счёт в PDF (Файл → Сохранить как PDF)', 'error');
                      return;
                    }
                    setIsReplacingInvFile(true);
                    try {
                      const url = await uploadFileCompressed(f, 'invoices', getAuthHeaders());
                      setReplaceInvModal((prev) => (prev ? { ...prev, fileUrl: url } : prev));
                      showToast('📎 Новый файл счёта загружен в Vercel Blob', 'success');
                    } catch {
                      showToast('Ошибка загрузки файла', 'error');
                    } finally {
                      setIsReplacingInvFile(false);
                    }
                  }}
                />
                <div style={{ fontSize: '0.7rem', color: '#fbbf24', marginTop: '3px' }}>
                  ⚠️ Только PDF или фото! (В Excel/1С нажмите: Файл → Сохранить как PDF)
                </div>
                {isReplacingInvFile && <div style={{ fontSize: '0.74rem', color: '#38bdf8', marginTop: '4px' }}>⏳ Загрузка файла...</div>}
                {replaceInvModal.fileUrl && !isReplacingInvFile && (
                  <div style={{ fontSize: '0.74rem', color: '#34d399', marginTop: '4px' }}>✅ Файл прикреплён</div>
                )}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '3px' }}>Сумма (₸) *</label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={replaceInvModal.amount}
                    onChange={(e) => setReplaceInvModal({ ...replaceInvModal, amount: e.target.value })}
                    required
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '3px' }}>Номер счёта</label>
                  <input
                    className="form-input"
                    value={replaceInvModal.invoiceNumber}
                    onChange={(e) => setReplaceInvModal({ ...replaceInvModal, invoiceNumber: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '3px' }}>Поставщик</label>
                <input
                  className="form-input"
                  value={replaceInvModal.supplierName}
                  onChange={(e) => setReplaceInvModal({ ...replaceInvModal, supplierName: e.target.value })}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '3px' }}>Комментарий к замене</label>
                <input
                  className="form-input"
                  placeholder="Причина замены или примечание"
                  value={replaceInvModal.comment}
                  onChange={(e) => setReplaceInvModal({ ...replaceInvModal, comment: e.target.value })}
                />
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button type="button" className="inline-btn" onClick={() => setReplaceInvModal(null)}>Отмена</button>
                <button
                  type="submit"
                  disabled={isReplacingInvFile || isSavingReplaceInv}
                  className="btn-submit"
                  style={{ background: '#0ea5e9', color: '#fff' }}
                >
                  {isSavingReplaceInv ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '🔄 Сохранить замену'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONVERT CASHLESS -> CASH MODAL */}
      {convertCashModalPurchase && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget && !isSubmittingConvertCash) setConvertCashModalPurchase(null); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1050, padding: '16px' }}
        >
          <div className="form-card" style={{ width: 'min(520px, 100%)', maxHeight: '92vh', overflowY: 'auto', background: '#151b26', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '12px', padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <h3 style={{ margin: 0, fontSize: '1.02rem' }}>🔄 Перевести на наличные (Заявка #{convertCashModalPurchase.id})</h3>
              <button
                type="button"
                disabled={isSubmittingConvertCash}
                onClick={() => setConvertCashModalPurchase(null)}
                className="inline-btn"
                style={{ background: 'rgba(255,255,255,0.08)', color: 'var(--text-primary)', padding: '4px 10px' }}
              >
                ✕
              </button>
            </div>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '12px' }}>
              {convertCashModalPurchase.title}
            </p>
            <form onSubmit={handleConvertToCashSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '6px', fontWeight: 600 }}>
                  Тип наличного расчёта:
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={() => setCashMode('SUPPLY_CASH')}
                    className="inline-btn"
                    style={{
                      textAlign: 'left',
                      padding: '8px 12px',
                      background: cashMode === 'SUPPLY_CASH' ? 'rgba(245, 158, 11, 0.22)' : 'rgba(255,255,255,0.05)',
                      color: cashMode === 'SUPPLY_CASH' ? '#fde68a' : 'var(--text-secondary)',
                      border: cashMode === 'SUPPLY_CASH' ? '1px solid #f59e0b' : '1px solid rgba(255,255,255,0.1)',
                      fontWeight: 600,
                    }}
                  >
                    🧾 Из подотчётных наличных снабжения (оплата бухгалтерии не требуется)
                  </button>
                  <button
                    type="button"
                    onClick={() => setCashMode('REIMBURSEMENT')}
                    className="inline-btn"
                    style={{
                      textAlign: 'left',
                      padding: '8px 12px',
                      background: cashMode === 'REIMBURSEMENT' ? 'rgba(16, 185, 129, 0.22)' : 'rgba(255,255,255,0.05)',
                      color: cashMode === 'REIMBURSEMENT' ? '#6ee7b7' : 'var(--text-secondary)',
                      border: cashMode === 'REIMBURSEMENT' ? '1px solid #10b981' : '1px solid rgba(255,255,255,0.1)',
                      fontWeight: 600,
                    }}
                  >
                    💵 За свой счёт (требуется возмещение бухгалтерией)
                  </button>
                </div>
              </div>

              {cashMode === 'REIMBURSEMENT' && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Кому возместить (сотрудник):
                  </label>
                  <select
                    className="form-select"
                    value={cashReimburseUserId}
                    onChange={(e) => setCashReimburseUserId(e.target.value)}
                  >
                    {users.map((u: any) => (
                      <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Фактическая сумма по чеку (₸){cashMode === 'REIMBURSEMENT' ? ' *' : ''}
                </label>
                <input
                  type="number"
                  className="form-input"
                  placeholder="Например: 15400"
                  value={cashAmount}
                  onChange={(e) => setCashAmount(e.target.value)}
                  required={cashMode === 'REIMBURSEMENT'}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Чек (фото JPG/PNG или PDF){cashMode === 'REIMBURSEMENT' ? ' *' : ' (можно прикрепить сейчас или позже)'}
                </label>
                <input
                  type="file"
                  accept=".pdf,image/jpeg,image/png,image/webp"
                  disabled={isUploadingCashReceipt}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setIsUploadingCashReceipt(true);
                    try {
                      const url = await uploadFileCompressed(f, 'receipts', getAuthHeaders());
                      setCashReceiptUrl(url);
                      showToast('📎 Чек загружен в Vercel Blob', 'success');
                    } catch {
                      showToast('Ошибка загрузки чека', 'error');
                    } finally {
                      setIsUploadingCashReceipt(false);
                    }
                  }}
                />
                {isUploadingCashReceipt && <div style={{ fontSize: '0.74rem', color: '#38bdf8', marginTop: '4px' }}>⏳ Загрузка чека...</div>}
                {cashReceiptUrl && !isUploadingCashReceipt && (
                  <div style={{ fontSize: '0.74rem', color: '#34d399', marginTop: '4px' }}>✅ Чек прикреплён</div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
                <button
                  type="button"
                  disabled={isSubmittingConvertCash}
                  onClick={() => setConvertCashModalPurchase(null)}
                  className="inline-btn"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingConvertCash || isUploadingCashReceipt}
                  className="btn-submit"
                  style={{ background: '#f59e0b', color: '#000', fontWeight: 700 }}
                >
                  {isSubmittingConvertCash ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '✅ Перевести на наличные'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* HIDDEN INPUT FOR ADMIN REPLACE OFFICE -> PDF */}
      <input
        type="file"
        ref={replaceOfficeInputRef}
        accept=".pdf,application/pdf"
        style={{ display: 'none' }}
        onChange={handleReplaceOfficePdfFileChange}
      />

      {/* FILE PREVIEW MODAL */}
      <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />

      {/* HIDDEN PRINT COMPONENT */}
      <div style={{ display: 'none' }}>
        <PrintPurchaseRequest ref={purchasePrintRef} purchase={activePurchaseForPrint} />
      </div>

    </div>
  );
}
