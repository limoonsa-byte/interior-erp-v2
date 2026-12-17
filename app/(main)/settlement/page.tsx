"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { estimateListTitle, isAdditionalEstimateTitle, orderEstimateGroup, resolveGroupProjectTitle, withAdditionalPrefix } from "@/lib/projectTitle";
import { vatLabelText } from "@/lib/contractPaymentSchedule";
import { compareImportantFirst } from "@/lib/importantSort";
import { isVisibleInConstructionMenus } from "@/lib/constructionPhase";
import { useAutoSave } from "@/hooks/useAutoSave";
import { AutoSaveStatus } from "@/components/AutoSaveStatus";
import { buildPhasesFromEstimate, extractPaidApprovalEntries } from "@/lib/settlementPhases";

const SETTLEMENT_VAT_PREF_KEY = "settlement-vat-included";

/** 견적서·계약과 동일: VAT 별도 × 1.1 후 만원 단위 절삭 */
function toVatInclusiveManwon(exclusive: number): number {
  return Math.floor((exclusive * 1.1) / 10000) * 10000;
}

function readVatIncludedPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SETTLEMENT_VAT_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

type EstimateItem = {
  processGroup?: string;
  category?: string;
  spec?: string;
  unit?: string;
  qty?: number | string;
  materialUnitPrice?: number | string;
  laborUnitPrice?: number | string;
  unitPrice?: number;
  note?: string;
};

type Estimate = {
  id: number;
  consultationId?: number;
  customerName: string;
  contact: string;
  address: string;
  title: string;
  displayTitle?: string;
  consultationTitle?: string;
  estimateDate?: string;
  note: string;
  items: EstimateItem[];
  processOrder?: string[];
  overheadPercent?: number;
  profitPercent?: number;
};

type Consultation = {
  id: number;
  title?: string;
  status?: string;
  isImportant?: boolean;
};

type PhaseSubItem = {
  amount: number;
  dateUsed: string;
  content: string;
  fromWorkLog?: boolean;
  /** 결제 승인서에서 '결제 확인'한 항목 (승인서가 원본, 정산에는 저장하지 않음) */
  fromApproval?: boolean;
};

type PhaseRow = {
  phaseName: string;
  estimateAmount: number;
  usedAmount: number;
  memo: string;
  subItems: PhaseSubItem[];
};

type CustomerPaymentRow = {
  item: string;
  date: string;
  amount: number;
  memo: string;
};

function customerPaymentRowsFromStoredJson(raw: string): CustomerPaymentRow[] {
  const oneEmpty = (): CustomerPaymentRow[] => [{ item: "", date: "", amount: 0, memo: "" }];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) return oneEmpty();
      return (parsed as { item?: unknown; date?: unknown; amount?: unknown; memo?: unknown }[]).map((r) => ({
        item: typeof r?.item === "string" ? r.item : "",
        date: typeof r?.date === "string" ? r.date.trim().slice(0, 10) : "",
        amount: Number(r?.amount) || 0,
        memo: typeof r?.memo === "string" ? r.memo : "",
      }));
    }
    /** 결제 승인서(approval_v1)는 별도 컬럼으로 분리됨 — 여기서는 배열만 처리 */
  } catch {
    /* ignore */
  }
  return oneEmpty();
}

function formatNum(n: number): string {
  return n.toLocaleString("ko-KR");
}

/** 정산 금액 입력: 앞에 - 하나만 허용 (콤마·기타 문자 제거) */
function sanitizeSignedInteger(value: string): string {
  let s = value.replace(/,/g, "").replace(/[^\d-]/g, "");
  const neg = s.startsWith("-");
  s = s.replace(/-/g, "");
  return (neg ? "-" : "") + s;
}

function parseSignedInteger(raw: string): number {
  if (raw === "" || raw === "-") return 0;
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? 0 : n;
}

/** 직접 입력 하부항목 — 내용·날짜·금액이 모두 비었으면 저장 시 제외 */
function isManualSubItemEmpty(s: PhaseSubItem): boolean {
  if (s.fromWorkLog === true || s.fromApproval === true) return false;
  return (Number(s.amount) || 0) === 0 && !(s.dateUsed || "").trim() && !(s.content || "").trim();
}

/** 작업일지·결제 승인서에서 온 행은 정산 화면에서 수정/삭제하지 않는다 */
function isLockedSub(s: PhaseSubItem): boolean {
  return s.fromWorkLog === true || s.fromApproval === true;
}

function lockedSubTitle(s: PhaseSubItem, field: string): string | undefined {
  if (s.fromWorkLog) return `작업일지 화면에서 ${field}을(를) 수정합니다.`;
  if (s.fromApproval) return `결제 승인서 화면에서 ${field}을(를) 수정합니다.`;
  return undefined;
}

/** 저장용: 빈 직접입력 행 제외 + 결제 승인서 출처 행 제외(승인서에서 다시 합쳐짐) */
function stripEmptyManualSubItems(list: PhaseSubItem[]): PhaseSubItem[] {
  return list.filter((s) => s.fromApproval !== true && (s.fromWorkLog === true || !isManualSubItemEmpty(s)));
}

function formatDateYMD(dateStr: string | undefined): string {
  if (!dateStr || !dateStr.trim()) return "-";
  const d = new Date(dateStr.trim());
  if (Number.isNaN(d.getTime())) return dateStr;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseSettlementSummariesResponse(sumData: unknown): Record<string, number> {
  const summaries =
    sumData != null &&
    typeof sumData === "object" &&
    "summaries" in sumData &&
    typeof (sumData as { summaries?: unknown }).summaries === "object" &&
    (sumData as { summaries: Record<string, unknown> }).summaries !== null
      ? (sumData as { summaries: Record<string, unknown> }).summaries
      : {};
  const next: Record<string, number> = {};
  Object.keys(summaries).forEach((k) => {
    const n = Number((summaries as Record<string, unknown>)[k]);
    if (!Number.isNaN(n)) next[k] = n;
  });
  return next;
}

export default function SettlementPage() {
  const searchParams = useSearchParams();
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [consultations, setConsultations] = useState<Consultation[]>([]);
  const [estimateListLoading, setEstimateListLoading] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  /** true면 합계·정산 총금액을 VAT 포함(×1.1)으로 표시 */
  const [vatIncluded, setVatIncluded] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [settledAt, setSettledAt] = useState("");
  const [phaseRows, setPhaseRows] = useState<PhaseRow[]>([]);
  const [customerPaymentRows, setCustomerPaymentRows] = useState<CustomerPaymentRow[]>([{ item: "", date: "", amount: 0, memo: "" }]);
  /** 금액 입력 중 "-" 등 중간값을 보여 주기 위한 임시 문자열 */
  const [amountDrafts, setAmountDrafts] = useState<Record<string, string>>({});
  /** 결제 승인서에서 확인했지만 이 견적의 공정에 맞는 행이 없어 합쳐지지 못한 항목 */
  const [unmatchedApprovals, setUnmatchedApprovals] = useState<string[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saveLoading, setSaveLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 견적 ID 문자열 → 고객결제상환 합계(원). 정산 행이 없으면 키 없음. */
  const [customerPaymentTotalsByEstimate, setCustomerPaymentTotalsByEstimate] = useState<Record<string, number>>(
    {}
  );
  /** 견적 전환·재요청 시 늦게 도착한 응답이 폼을 덮어쓰지 않도록 */
  const settlementDetailRequestId = useRef(0);

  useEffect(() => {
    setVatIncluded(readVatIncludedPref());
  }, []);

  const setVatIncludedPref = useCallback((next: boolean) => {
    setVatIncluded(next);
    try {
      window.localStorage.setItem(SETTLEMENT_VAT_PREF_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, []);

  const phasesFromEstimate = useMemo(() => {
    if (!estimate) return [];
    return buildPhasesFromEstimate(estimate);
  }, [estimate]);

  /** 프로젝트 선택 목록: 공사진행 상담만. 완료 건 보기 켜면 완료및정산 포함 */
  const filteredEstimates = useMemo(() => {
    return estimates.filter((est) => {
      if (est.consultationId == null) return false;
      const c = consultations.find((x) => x.id === est.consultationId);
      if (!c) return false;
      return isVisibleInConstructionMenus(c.status, showCompleted);
    });
  }, [estimates, consultations, showCompleted]);

  /** 추가 견적 행을 접은 그룹 */
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Record<string, boolean>>({});

  /** 같은 현장끼리 묶고, 그룹 순서는 메인 견적 날짜 기준으로 정렬 */
  const groupedEstimates = useMemo(() => {
    const groups: { key: string; items: Estimate[]; mainDate: string; mainId: number }[] = [];
    const indexByKey = new Map<string, number>();
    filteredEstimates.forEach((est) => {
      const key =
        est.consultationId != null
          ? `consult-${est.consultationId}`
          : `site-${(est.customerName || "").trim()}|${(est.address || "").trim()}`;
      const idx = indexByKey.get(key);
      if (idx == null) {
        indexByKey.set(key, groups.length);
        groups.push({ key, items: [est], mainDate: String(est.estimateDate ?? ""), mainId: est.id });
      } else {
        groups[idx].items.push(est);
      }
    });

    const sorted = groups.map((group) => {
      const ordered = orderEstimateGroup(group.items);
      const main = ordered[0];
      const consultId = ordered.find((x) => x.consultationId != null)?.consultationId;
      const consultTitle =
        consultId != null
          ? (consultations.find((c) => c.id === consultId)?.title ?? "").trim()
          : "";
      const projectTitle = resolveGroupProjectTitle({
        consultationTitle: consultTitle,
        items: ordered,
        isAdditionalTitle: isAdditionalEstimateTitle,
      });
      return {
        key: group.key,
        items: ordered,
        projectTitle,
        mainDate: String(main?.estimateDate ?? ""),
        mainId: main?.id ?? 0,
      };
    });

    return sorted.sort((a, b) => {
      const aConsultId = a.items.find((x) => x.consultationId != null)?.consultationId;
      const bConsultId = b.items.find((x) => x.consultationId != null)?.consultationId;
      const aImp =
        aConsultId != null ? consultations.find((c) => c.id === aConsultId)?.isImportant : false;
      const bImp =
        bConsultId != null ? consultations.find((c) => c.id === bConsultId)?.isImportant : false;
      const impCmp = compareImportantFirst(aImp, bImp);
      if (impCmp !== 0) return impCmp;
      if (a.mainDate !== b.mainDate) return b.mainDate.localeCompare(a.mainDate);
      return b.mainId - a.mainId;
    });
  }, [filteredEstimates, consultations]);

  const titleWithAdditionalMark = (est: {
    id: number;
    displayTitle?: string;
    consultationTitle?: string;
    title?: string;
  }) => {
    const base = (est.displayTitle || est.consultationTitle || est.title || "").trim() || "제목 없음";
    const additional = groupedEstimates.some((g) => g.items.slice(1).some((item) => item.id === est.id));
    return withAdditionalPrefix(base, additional);
  };

  /** 선택된 견적이 필터 목록에 없으면 목록에 포함 (드롭다운 표시용) */
  const estimatesForSelect = useMemo(() => {
    if (selectedId == null) return filteredEstimates;
    if (filteredEstimates.some((e) => e.id === selectedId)) return filteredEstimates;
    const selected = estimates.find((e) => e.id === selectedId);
    return selected ? [selected, ...filteredEstimates] : filteredEstimates;
  }, [filteredEstimates, estimates, selectedId]);

  useEffect(() => {
    setEstimateListLoading(true);
    setError(null);
    Promise.all([
      fetch("/api/estimates", { credentials: "include" }).then((r) => r.json()),
      fetch("/api/consultations", { credentials: "include" }).then((r) => r.json()),
      fetch("/api/company/settlement-summaries", { credentials: "include" }).then((r) =>
        r.ok ? r.json().catch(() => ({})) : {}
      ),
    ])
      .then(([estData, consData, sumData]) => {
        if (Array.isArray(estData)) {
          setEstimates(estData as Estimate[]);
          const list = estData as Estimate[];
          const fromUrl = searchParams.get("estimateId");
          const idFromUrl = fromUrl ? parseInt(fromUrl, 10) : NaN;
          const inList = !Number.isNaN(idFromUrl) && list.some((e) => e.id === idFromUrl);
          if (inList) setSelectedId(idFromUrl);
          // URL에 estimateId가 없으면 기본은 선택 없음 (완료된 항목 보기 체크 후 선택하도록)
        } else {
          setError((estData as { error?: string }).error || "견적 목록을 불러올 수 없습니다.");
        }
        if (Array.isArray(consData)) setConsultations(consData as Consultation[]);
        else setConsultations([]);
        setCustomerPaymentTotalsByEstimate(parseSettlementSummariesResponse(sumData));
      })
      .catch(() => setError("견적 목록을 불러올 수 없습니다."))
      .finally(() => setEstimateListLoading(false));
  }, []);

  const loadDetail = useCallback(() => {
    if (selectedId == null) return;
    const requestId = ++settlementDetailRequestId.current;
    setDetailLoading(true);
    setError(null);
    Promise.all([
      fetch(`/api/estimates/${selectedId}`, { credentials: "include" }).then(async (r) => {
        const data = await r.json().catch(() => ({ error: "응답을 읽을 수 없습니다." }));
        if (!r.ok) return { error: (data as { error?: string }).error || "견적을 불러올 수 없습니다." };
        return data;
      }),
      fetch(`/api/company/settlements/${selectedId}`, { credentials: "include" }).then(async (r) => {
        if (!r.ok) {
          const data = await r.json().catch(() => ({}));
          return { error: (data as { error?: string }).error || "정산 정보를 불러올 수 없습니다." };
        }
        return r.json().catch(() => null);
      }),
      fetch(`/api/company/work-logs?estimateId=${selectedId}`, { credentials: "include" }).then(
        async (r) => (r.ok ? r.json().catch(() => []) : [])
      ),
      /** 결제 승인서에서 '결제 확인'한 항목 → 공정별 하부항목으로 합침 (실패해도 정산은 그대로 열림) */
      fetch(`/api/company/payment-approvals/${selectedId}`, { credentials: "include" }).then(
        async (r) => (r.ok ? ((await r.json().catch(() => ({}))) as { data?: string }) : {})
      ).catch(() => ({} as { data?: string })),
    ])
      .then(([estData, setData, workLogs, approvalRes]) => {
        if (requestId !== settlementDetailRequestId.current) return;
        if ((estData as { error?: string }).error) {
          setError((estData as { error: string }).error);
          setEstimate(null);
          setPhaseRows([]);
          return;
        }
        if (setData != null && typeof setData === "object" && "error" in setData && (setData as { error?: string }).error) {
          setError((setData as { error: string }).error);
          setEstimate(null);
          setPhaseRows([]);
          return;
        }
        const est = estData as Estimate;
        setEstimate(est);
        const phases = buildPhasesFromEstimate(est);
        const phasesWithAmount = phases.filter((p) => p.estimateAmount > 0);
        const savedItems = (setData != null && typeof setData === "object" && "items" in setData && Array.isArray((setData as { items: { amount?: number; memo?: string; subItems?: { amount?: number; dateUsed?: string; content?: string; fromWorkLog?: boolean }[] }[] }).items))
          ? (setData as { items: { amount?: number; memo?: string; subItems?: { amount?: number; dateUsed?: string; content?: string; fromWorkLog?: boolean }[] }[] }).items
          : [];
        const workLogSubItemsByPhase: Record<string, PhaseSubItem[]> = {};
        (Array.isArray(workLogs) ? workLogs : []).forEach((log: { logDate?: string; expenses?: { label?: string; content?: string; amount?: number }[] }) => {
          const logDate = typeof log.logDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(log.logDate.trim().slice(0, 10)) ? log.logDate.trim().slice(0, 10) : "";
          (log.expenses || []).forEach((e) => {
            const label = (e.label || "").trim();
            const amount = Number(e.amount) || 0;
            const content = typeof e.content === "string" ? e.content : "";
            if (label && (amount !== 0 || content)) {
              if (!workLogSubItemsByPhase[label]) workLogSubItemsByPhase[label] = [];
              workLogSubItemsByPhase[label].push({ amount, dateUsed: logDate, content });
            }
          });
        });
        const approvalSubItemsByPhase: Record<string, PhaseSubItem[]> = {};
        const phaseNameSet = new Set(phasesWithAmount.map((p) => p.phaseName));
        const unmatched: string[] = [];
        extractPaidApprovalEntries((approvalRes as { data?: string })?.data).forEach((pe) => {
          if (!phaseNameSet.has(pe.phase)) {
            unmatched.push(`${pe.content} ${pe.amount.toLocaleString("ko-KR")}원 (공정: ${pe.phase})`);
            return;
          }
          if (!approvalSubItemsByPhase[pe.phase]) approvalSubItemsByPhase[pe.phase] = [];
          approvalSubItemsByPhase[pe.phase].push({
            amount: pe.amount,
            dateUsed: pe.date,
            content: pe.content,
            fromApproval: true,
          });
        });
        setUnmatchedApprovals(unmatched);
        setSettledAt(
          typeof (setData as { settledAt?: string })?.settledAt === "string"
            ? (setData as { settledAt: string }).settledAt
            : ""
        );
        {
          const raw = (setData as { customerPayment?: string })?.customerPayment;
          if (typeof raw !== "string" || !raw.trim()) {
            setCustomerPaymentRows([{ item: "", date: "", amount: 0, memo: "" }]);
          } else {
            setCustomerPaymentRows(customerPaymentRowsFromStoredJson(raw));
          }
        }
        setPhaseRows(
          phasesWithAmount.map((p, i) => {
            const originalIndex = phases.findIndex((ph) => ph.phaseName === p.phaseName);
            const saved =
              savedItems.length === phasesWithAmount.length ? savedItems[i] : savedItems[originalIndex];
            const savedSub = saved != null && Array.isArray((saved as { subItems?: PhaseSubItem[] }).subItems) && (saved as { subItems: PhaseSubItem[] }).subItems.length > 0
              ? (saved as { subItems: { amount?: number; dateUsed?: string; content?: string; fromWorkLog?: boolean }[] }).subItems.map((s) => ({
                  amount: Number(s?.amount) || 0,
                  dateUsed: typeof s?.dateUsed === "string" ? s.dateUsed.trim().slice(0, 10) : "",
                  content: typeof s?.content === "string" ? s.content : "",
                  fromWorkLog: typeof (s as { fromWorkLog?: boolean }).fromWorkLog === "boolean" ? (s as { fromWorkLog: boolean }).fromWorkLog : undefined,
                }))
              : [];
            const workLogItems = workLogSubItemsByPhase[p.phaseName] ?? [];
            const workLogKeys = new Set(workLogItems.map((wl) => `${wl.amount}|${wl.dateUsed}|${wl.content}`));
            const mergedSub: PhaseSubItem[] = workLogItems.map((wl) => ({ ...wl, fromWorkLog: true }));
            (approvalSubItemsByPhase[p.phaseName] ?? []).forEach((ap) => mergedSub.push({ ...ap }));
            (savedSub as PhaseSubItem[]).forEach((s) => {
              const key = `${s.amount}|${s.dateUsed}|${s.content}`;
              if (workLogKeys.has(key)) return;
              if (s.fromWorkLog === true) return;
              mergedSub.push(s);
            });
            let subItems = mergedSub;
            /** 작업일지·결제승인 행만 있으면 바로 입력할 수 있도록 빈 직접입력 행 1줄 */
            if (subItems.length > 0 && subItems.every((s) => s.fromWorkLog === true || s.fromApproval === true)) {
              subItems = [...subItems, { amount: 0, dateUsed: "", content: "" }];
            }
            const usedAmount = subItems.reduce((sum, s) => sum + (Number(s.amount) || 0), 0) || (saved != null ? Number((saved as { amount?: number }).amount) || 0 : 0);
            return {
              phaseName: p.phaseName,
              estimateAmount: p.estimateAmount,
              usedAmount,
              memo: saved != null && typeof (saved as { memo?: string }).memo === "string" ? (saved as { memo: string }).memo : "",
              subItems,
            };
          })
        );
      })
      .catch((err) => {
        if (requestId !== settlementDetailRequestId.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg && msg !== "Failed to fetch" ? msg : "견적/정산 정보를 불러올 수 없습니다. 네트워크를 확인한 뒤 다시 시도해 주세요.");
        setEstimate(null);
        setPhaseRows([]);
      })
      .finally(() => {
        if (requestId === settlementDetailRequestId.current) setDetailLoading(false);
      });
  }, [selectedId]);

  useEffect(() => {
    setAmountDrafts({});
    setUnmatchedApprovals([]);
    if (selectedId == null) {
      setEstimate(null);
      setPhaseRows([]);
      setSettledAt("");
      setCustomerPaymentRows([]);
      return;
    }
    loadDetail();
  }, [selectedId, loadDetail]);

  const setPhaseRow = useCallback((index: number, field: keyof PhaseRow, value: number | string) => {
    setPhaseRows((prev) => {
      const next = [...prev];
      if (index < 0 || index >= next.length) return prev;
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  }, []);

  const setPhaseSubItem = useCallback((phaseIndex: number, subIndex: number, field: keyof PhaseSubItem, value: number | string) => {
    setPhaseRows((prev) => {
      const next = prev.map((row, i) => {
        if (i !== phaseIndex || !row.subItems || subIndex < 0 || subIndex >= row.subItems.length) return row;
        const sub = [...row.subItems];
        sub[subIndex] = { ...sub[subIndex], [field]: value };
        const usedAmount = sub.reduce((s, x) => s + (Number(x.amount) || 0), 0);
        return { ...row, subItems: sub, usedAmount };
      });
      return next;
    });
  }, []);

  const addPhaseSubItem = useCallback((phaseIndex: number) => {
    setPhaseRows((prev) => {
      const next = prev.map((row, i) => {
        if (i !== phaseIndex) return row;
        const sub = [...(row.subItems || []), { amount: 0, dateUsed: "", content: "" }];
        return { ...row, subItems: sub, usedAmount: sub.reduce((s, x) => s + (Number(x.amount) || 0), 0) };
      });
      return next;
    });
  }, []);

  const removePhaseSubItem = useCallback((phaseIndex: number, subIndex: number) => {
    setPhaseRows((prev) => {
      const next = prev.map((row, i) => {
        if (i !== phaseIndex || !row.subItems) return row;
        const sub = row.subItems.filter((_, j) => j !== subIndex);
        const usedAmount = sub.reduce((s, x) => s + (Number(x.amount) || 0), 0);
        return { ...row, subItems: sub, usedAmount };
      });
      return next;
    });
  }, []);

  const setCustomerPaymentRow = useCallback((index: number, field: keyof CustomerPaymentRow, value: string | number) => {
    setCustomerPaymentRows((prev) => {
      const next = [...prev];
      if (index < 0 || index >= next.length) return prev;
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  }, []);

  const addCustomerPaymentRow = useCallback(() => {
    setCustomerPaymentRows((prev) => [...prev, { item: "", date: "", amount: 0, memo: "" }]);
  }, []);

  const removeCustomerPaymentRow = useCallback((index: number) => {
    setCustomerPaymentRows((prev) => {
      if (prev.length <= 1) return [{ item: "", date: "", amount: 0, memo: "" }];
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  const handleSave = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (selectedId == null) return false;
      const silent = Boolean(opts?.silent);
      setSaveLoading(true);
      setError(null);
      const items = phaseRows.map((r) => {
        const raw =
          r.subItems && r.subItems.length > 0 ? stripEmptyManualSubItems(r.subItems) : [];
        const subItems = raw.length > 0 ? raw : undefined;
        const amount = subItems ? subItems.reduce((s, x) => s + (Number(x.amount) || 0), 0) : r.usedAmount;
        return { amount, memo: r.memo, ...(subItems ? { subItems } : {}) };
      });
      const payload = {
        items,
        settledAt: settledAt?.trim() || null,
        customerPayment: JSON.stringify(customerPaymentRows),
      };
      try {
        const r = await fetch(`/api/company/settlements/${selectedId}`, {
          method: "PUT",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          if (!silent) alert("저장되었습니다.");
          fetch("/api/company/settlement-summaries", { credentials: "include" })
            .then((res) => (res.ok ? res.json().catch(() => ({})) : {}))
            .then((sumData) => setCustomerPaymentTotalsByEstimate(parseSettlementSummariesResponse(sumData)))
            .catch(() => {});
          return true;
        }
        if (!silent) setError((data as { error?: string }).error || "저장에 실패했습니다.");
        return false;
      } catch {
        if (!silent) setError("저장 중 오류가 발생했습니다.");
        return false;
      } finally {
        setSaveLoading(false);
      }
    },
    [selectedId, phaseRows, settledAt, customerPaymentRows]
  );

  const { markDirty, markClean, autoSaveLabel } = useAutoSave({
    enabled: selectedId != null,
    saving: saveLoading,
    onSave: () => handleSave({ silent: true }),
  });

  const totalEstimate = phaseRows.reduce((s, r) => s + r.estimateAmount, 0);
  const estWithRates = estimate as (Estimate & { overheadPercent?: number; profitPercent?: number }) | null;
  const overheadPercent = estWithRates?.overheadPercent != null ? Number(estWithRates.overheadPercent) : 5;
  const profitPercent = estWithRates?.profitPercent != null ? Number(estWithRates.profitPercent) : 10;
  const overhead = Math.floor(totalEstimate * (overheadPercent / 100));
  const profit = Math.floor(totalEstimate * (profitPercent / 100));
  const settlementTotalAmount = Math.floor((totalEstimate + overhead + profit) / 10000) * 10000;
  const displaySettlementTotal = vatIncluded
    ? toVatInclusiveManwon(settlementTotalAmount)
    : settlementTotalAmount;
  const vatStatusLabel = vatIncluded ? "VAT 포함" : "VAT 별도";
  const totalReceived = customerPaymentRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const totalUsed = phaseRows.reduce((s, r) => {
    const subSum = (r.subItems || []).reduce((a, x) => a + (Number(x.amount) || 0), 0);
    return s + (r.subItems?.length ? subSum : r.usedAmount);
  }, 0);
  const remainingAmount = Math.max(0, displaySettlementTotal - totalUsed);
  const remainingPercent = displaySettlementTotal > 0 ? (remainingAmount / displaySettlementTotal) * 100 : 0;

  const handlePrint = useCallback(() => {
    const prevTitle = document.title;
    const siteName = (estimate?.title ?? "").trim() || "정산";
    const safeName = siteName.replace(/[/\\:*?"<>|]/g, " ").replace(/\s+/g, " ").trim() || "정산";
    document.title = `정산 ${safeName}`;

    const styleId = "settlement-print-style";
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
      @page { size: portrait; margin: 0.25in; }
      @media print {
        body.settlement-print > *:not(#settlement-print-body) { display: none !important; visibility: hidden !important; }
        body.settlement-print > #settlement-print-body { display: block !important; visibility: visible !important; }
      }
    `;

    const printRoot = document.getElementById("settlement-print-root");
    const printOnly = printRoot?.querySelector(".settlement-print-only");
    let wrap: HTMLDivElement | null = null;
    if (printOnly) {
      wrap = document.createElement("div");
      wrap.id = "settlement-print-body";
      wrap.className = "settlement-print-only";
      wrap.appendChild(printOnly.cloneNode(true));
      document.body.appendChild(wrap);
    }

    document.body.classList.add("settlement-print");
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.print();
      });
    });

    const onAfterPrint = () => {
      document.title = prevTitle;
      document.body.classList.remove("settlement-print");
      wrap?.remove();
      const el = document.getElementById("settlement-print-style");
      if (el) el.remove();
    };
    window.addEventListener("afterprint", onAfterPrint, { once: true });
  }, [estimate?.title]);

  useEffect(() => {
    const onAfterPrint = () => {
      document.body.classList.remove("settlement-print");
      const styleEl = document.getElementById("settlement-print-style");
      if (styleEl) styleEl.remove();
    };
    window.addEventListener("afterprint", onAfterPrint);
    return () => window.removeEventListener("afterprint", onAfterPrint);
  }, []);

  return (
    <div
      className="p-4 sm:p-6"
      id="settlement-print-root"
      onInput={() => markDirty()}
      onChange={() => markDirty()}
    >
      <div className="settlement-screen-only">
      <h1 className="text-xl font-semibold text-gray-900 mb-2">정산</h1>
      <p className="text-sm text-gray-600 mb-4 no-print">
        프로젝트(견적)를 선택하면 공정별 견적 금액이 나옵니다. 각 공정마다 실제 사용한 금액(내가 쓴 금액)을 입력하고 저장하세요.
      </p>

      {error && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      )}
      {selectedId != null && unmatchedApprovals.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 no-print">
          <p className="font-medium">결제 승인서에서 확인한 항목 중 정산 공정에 합쳐지지 못한 것이 있습니다.</p>
          <p className="mt-1 text-xs text-amber-800">
            견적의 공정 이름이 바뀌었거나 견적 금액이 0원인 공정입니다. 결제 승인서에서 공정을 다시 선택해 주세요.
          </p>
          <ul className="mt-1 list-disc pl-5 text-xs">
            {unmatchedApprovals.map((t, idx) => (
              <li key={idx}>{t}</li>
            ))}
          </ul>
        </div>
      )}

      {selectedId == null ? (
        <>
          <div className="flex flex-wrap items-center gap-3 mb-3 no-print">
            <label className="flex cursor-pointer items-center gap-1.5 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={showCompleted}
                onChange={(e) => setShowCompleted(e.target.checked)}
                className="rounded border-gray-300"
              />
              완료된 항목 보기
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-sm text-gray-700 select-none">
              <input
                type="checkbox"
                checked={vatIncluded}
                onChange={(e) => setVatIncludedPref(e.target.checked)}
                className="rounded border-gray-300"
              />
              부가세포함
              <span className="text-xs text-gray-500">({vatLabelText(vatIncluded)})</span>
            </label>
          </div>
          <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="w-full min-w-[760px] text-left text-sm [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
              <thead className="border-b border-gray-200 bg-gray-50 text-gray-700">
                <tr>
                  <th className="row-actions-sticky min-w-[10rem] p-2 sm:p-3">프로젝트 제목</th>
                  <th className="p-2 sm:p-3">견적일자</th>
                  <th className="p-2 sm:p-3">고객명</th>
                  <th className="p-2 sm:p-3">연락처</th>
                  <th className="p-2 sm:p-3 text-right">고객결제상환</th>
                  <th className="p-2 sm:p-3 text-right">
                    합계
                    <span className="ml-1 text-xs font-normal text-gray-500">
                      ({vatIncluded ? "VAT포함" : "VAT별도"})
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {estimateListLoading ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-gray-500">불러오는 중…</td>
                  </tr>
                ) : filteredEstimates.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-gray-500">
                      {estimates.length === 0
                        ? "저장된 견적이 없습니다."
                        : "표시할 견적이 없습니다. '완료된 항목 보기'를 켜 보세요."}
                    </td>
                  </tr>
                ) : (
                  groupedEstimates.map((group) => {
                    const childCount = Math.max(0, group.items.length - 1);
                    const collapsed = !!collapsedGroupKeys[group.key];
                    return (
                    <React.Fragment key={group.key}>
                      {group.items.map((est, idxInGroup) => {
                        if (idxInGroup > 0 && collapsed) return null;
                        const subtotal = (est.items || []).reduce(
                          (s, itm) =>
                            s +
                            (Number(itm.qty) || 0) * (Number(itm.materialUnitPrice ?? itm.unitPrice ?? 0) || 0) +
                            (Number(itm.qty) || 0) * (Number(itm.laborUnitPrice ?? 0) || 0),
                          0
                        );
                        const ohRate = (est.overheadPercent != null ? Number(est.overheadPercent) : 5) / 100;
                        const prRate = (est.profitPercent != null ? Number(est.profitPercent) : 10) / 100;
                        const exclusiveTotal =
                          Math.floor(
                            (subtotal + Math.floor(subtotal * ohRate) + Math.floor(subtotal * prRate)) / 10000
                          ) * 10000;
                        const total = vatIncluded ? toVatInclusiveManwon(exclusiveTotal) : exclusiveTotal;
                        const isChild = idxInGroup > 0;
                        const projectTitle = group.projectTitle || "-";
                        const shownTitle = estimateListTitle(projectTitle, isChild);
                        const titleSpan = <span className="text-blue-600 hover:underline">{shownTitle}</span>;
                        return (
                          <tr
                            key={est.id}
                            onClick={() => setSelectedId(est.id)}
                            className={`text-gray-700 hover:bg-gray-50 cursor-pointer ${isChild ? "bg-sky-50" : ""}`}
                          >
                            <td className="row-actions-sticky p-2 align-middle font-medium sm:p-3">
                              <div className="flex items-center gap-1">
                                {childCount > 0 ? (
                                  isChild ? (
                                    <span className="inline-block w-6 shrink-0" aria-hidden />
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setCollapsedGroupKeys((prev) => ({
                                          ...prev,
                                          [group.key]: !prev[group.key],
                                        }));
                                      }}
                                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-xs text-gray-500 hover:bg-gray-200"
                                      aria-expanded={!collapsed}
                                      aria-label={collapsed ? "추가 견적 펼치기" : "추가 견적 접기"}
                                    >
                                      {collapsed ? "▶" : "▼"}
                                    </button>
                                  )
                                ) : null}
                                <div className="max-w-[18rem] truncate" title={shownTitle}>
                                  {titleSpan}
                                  {!isChild && collapsed && childCount > 0 ? (
                                    <span className="ml-2 text-xs font-normal text-sky-700">추가 {childCount}건</span>
                                  ) : null}
                                </div>
                              </div>
                            </td>
                            <td className="p-2 sm:p-3">{formatDateYMD(est.estimateDate)}</td>
                            <td className="p-2 sm:p-3">{est.customerName || "-"}</td>
                            <td className="p-2 sm:p-3">{est.contact || "-"}</td>
                            <td className="p-2 sm:p-3 text-right tabular-nums text-gray-700">
                              {Object.prototype.hasOwnProperty.call(customerPaymentTotalsByEstimate, String(est.id))
                                ? `${formatNum(customerPaymentTotalsByEstimate[String(est.id)] ?? 0)}원`
                                : "-"}
                            </td>
                            <td className="p-2 sm:p-3 text-right tabular-nums">{formatNum(total)}원</td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="mb-4 inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 no-print"
          >
            ← 목록으로
          </button>

          {detailLoading && (
            <p className="py-6 text-sm text-gray-500">견적·정산 정보를 불러오는 중…</p>
          )}

          {!detailLoading && estimate && (
        <div className="space-y-4">
          <div className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 text-sm">
            <p className="font-medium text-gray-900">
              {titleWithAdditionalMark(estimate)}
            </p>
            <p className="mt-1 text-gray-600">
              {estimate.customerName && <span>고객: {estimate.customerName}</span>}
              {estimate.address && <span className="ml-3">주소: {estimate.address}</span>}
            </p>
          </div>

          <div className="rounded-lg border border-gray-200 bg-white p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-gray-800">고객결제 상황</h3>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-gray-700 select-none no-print">
                <input
                  type="checkbox"
                  checked={vatIncluded}
                  onChange={(e) => setVatIncludedPref(e.target.checked)}
                  className="rounded border-gray-300"
                />
                부가세포함
              </label>
            </div>
            <p className="text-sm text-gray-600 mb-3">
              정산 총금액 ({vatStatusLabel}){" "}
              <span className="font-semibold text-gray-900 tabular-nums">{formatNum(displaySettlementTotal)}</span>원
            </p>
            <table className="w-full text-sm border-collapse table-fixed border border-gray-300 settlement-customer-payment-table">
              <colgroup>
                <col style={{ width: "32%" }} />
                <col style={{ width: "130px" }} />
                <col style={{ width: "110px" }} />
                <col />
                <col style={{ width: "56px" }} />
              </colgroup>
              <thead>
                <tr className="border-b-2 border-gray-300 bg-gray-100 text-gray-800">
                  <th className="text-left py-1.5 pr-2 font-medium border-r border-gray-200">항목</th>
                  <th className="text-left py-1.5 pr-2 font-medium border-r border-gray-200">날짜</th>
                  <th className="text-right py-1.5 pr-2 font-medium border-r border-gray-200">금액</th>
                  <th className="text-left py-1.5 pr-2 font-medium border-r border-gray-200">비고</th>
                  <th className="w-14 py-1.5 no-print" />
                </tr>
              </thead>
              <tbody>
                {customerPaymentRows.map((row, i) => (
                  <tr key={i} className="border-b border-gray-200">
                    <td className="py-1 pr-2 border-r border-gray-200">
                      <input
                        type="text"
                        value={row.item}
                        onChange={(e) => setCustomerPaymentRow(i, "item", e.target.value)}
                        placeholder="예: 선금, 중도금, 잔금"
                        className="w-full rounded border border-gray-200 px-2 py-1 text-sm min-h-0"
                      />
                    </td>
                    <td className="py-1 pr-2 border-r border-gray-200">
                      <input
                        type="date"
                        value={row.date}
                        onChange={(e) => setCustomerPaymentRow(i, "date", e.target.value.slice(0, 10))}
                        className="w-full rounded border border-gray-200 px-2 py-1 text-sm min-w-0 min-h-0"
                      />
                    </td>
                    <td className="py-1 pr-2 text-right border-r border-gray-200">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={
                          Object.prototype.hasOwnProperty.call(amountDrafts, `pay-${i}`)
                            ? amountDrafts[`pay-${i}`]
                            : row.amount === 0
                              ? ""
                              : row.amount.toLocaleString("ko-KR")
                        }
                        onChange={(e) => {
                          const raw = sanitizeSignedInteger(e.target.value);
                          setAmountDrafts((prev) => ({ ...prev, [`pay-${i}`]: raw }));
                          setCustomerPaymentRow(i, "amount", parseSignedInteger(raw));
                        }}
                        onBlur={() => {
                          setAmountDrafts((prev) => {
                            if (!Object.prototype.hasOwnProperty.call(prev, `pay-${i}`)) return prev;
                            const next = { ...prev };
                            delete next[`pay-${i}`];
                            return next;
                          });
                        }}
                        placeholder="0"
                        className="w-full min-w-0 rounded border border-gray-200 px-2 py-1 text-right text-sm min-h-0"
                      />
                    </td>
                    <td className="py-1 pr-2 border-r border-gray-200">
                      <input
                        type="text"
                        value={row.memo}
                        onChange={(e) => setCustomerPaymentRow(i, "memo", e.target.value)}
                        placeholder="비고"
                        className="w-full rounded border border-gray-200 px-2 py-1 text-sm min-w-0 min-h-0"
                      />
                    </td>
                    <td className="py-1 text-center no-print">
                      <button
                        type="button"
                        onClick={() => removeCustomerPaymentRow(i)}
                        className="text-red-600 hover:text-red-700 text-xs font-medium"
                      >
                        삭제
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-2">
              <button
                type="button"
                onClick={addCustomerPaymentRow}
                className="rounded border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 no-print"
              >
                + 행 추가
              </button>
            </div>
          </div>

          {phaseRows.length === 0 ? (
            <p className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
              이 견적에는 공정별 항목이 없습니다. 견적서 작성에서 공정(공종)을 넣고 저장한 뒤 다시 선택해 주세요.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="w-full text-sm border-collapse border border-gray-300 min-w-[520px]">
                <colgroup>
                  <col className="w-[18%]" />
                  <col className="w-[14%]" />
                  <col className="w-[14%]" />
                  <col />
                </colgroup>
                <thead className="border-b-2 border-gray-300 bg-gray-100 text-gray-800">
                  <tr>
                    <th className="p-3 font-medium border-b border-gray-300">공정</th>
                    <th className="p-3 text-right font-medium border-b border-gray-300">견적 금액</th>
                    <th className="p-3 text-right font-medium border-b border-gray-300">내가 쓴 금액</th>
                    <th className="p-3 font-medium border-b border-gray-300 min-w-[120px]">비고</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {phaseRows.map((row, i) => {
                    const subSum = (row.subItems || []).reduce((s, x) => s + (Number(x.amount) || 0), 0);
                    const usedDisplay = row.subItems?.length ? subSum : row.usedAmount;
                    return (
                      <React.Fragment key={i}>
                        <tr className="text-gray-800 hover:bg-gray-50/50 border-b border-gray-200">
                          <td className="p-3 font-medium border-b border-gray-200">{row.phaseName}</td>
                          <td className="p-3 text-right tabular-nums border-b border-gray-200">{formatNum(row.estimateAmount)}</td>
                          <td className="p-3 text-right tabular-nums border-b border-gray-200">{formatNum(usedDisplay)}</td>
                          <td className="p-3 border-b border-gray-200">
                            <input
                              type="text"
                              value={row.memo}
                              onChange={(e) => setPhaseRow(i, "memo", e.target.value)}
                              className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
                              placeholder="비고"
                            />
                          </td>
                        </tr>
                        <tr className="border-b border-gray-200">
                          <td colSpan={4} className="bg-gray-50/70 align-top p-0 border-b border-gray-200">
                            <p className="pt-2 pb-1 text-xs font-medium text-gray-500 no-print" style={{ paddingLeft: "32%", paddingRight: "12px" }}>
                              하부항목 (금액 · 쓴날짜 · 내용)
                            </p>
                            <table className="w-full text-sm border-collapse border border-gray-200 m-2" style={{ tableLayout: "fixed" }}>
                              <colgroup>
                                <col style={{ width: "18%" }} />
                                <col style={{ width: "14%" }} />
                                <col style={{ width: "14%" }} />
                                <col style={{ width: "14%" }} />
                                <col />
                                <col style={{ width: "72px" }} />
                              </colgroup>
                              <thead>
                                <tr className="bg-gray-100 border-b border-gray-200 text-gray-600">
                                  <th className="py-1.5 pl-3 font-normal text-left text-xs border-r border-gray-200">출처</th>
                                  <th className="py-1.5 font-normal text-left text-xs border-r border-gray-200" />
                                  <th className="py-1.5 pr-2 text-right font-normal text-xs border-r border-gray-200">금액</th>
                                  <th className="py-1.5 pr-2 font-normal text-xs border-r border-gray-200">쓴날짜</th>
                                  <th className="py-1.5 px-2 font-normal text-left text-xs border-r border-gray-200">내용</th>
                                  <th className="py-1.5 pr-3 text-center font-normal text-xs no-print">삭제</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(row.subItems || [])
                                  .map((sub, origIndex) => ({ sub, origIndex }))
                                  .sort((a, b) => (a.sub.dateUsed || "").localeCompare(b.sub.dateUsed || ""))
                                  .map(({ sub, origIndex }) => (
                                  <tr key={origIndex} className="border-t border-gray-200">
                                    <td className="py-1.5 pl-3 align-top">
                                      {sub.fromWorkLog ? (
                                        <span className="inline-flex items-center rounded bg-blue-100 px-1.5 py-0.5 text-xs font-medium text-blue-800">
                                          작업일지
                                        </span>
                                      ) : sub.fromApproval ? (
                                        <span className="inline-flex items-center rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-medium text-emerald-800">
                                          결제승인
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center rounded bg-zinc-100 px-1.5 py-0.5 text-xs font-medium text-zinc-700">
                                          직접입력
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-1.5 align-top" />
                                    <td className="py-1.5 pr-2 align-top">
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        readOnly={isLockedSub(sub)}
                                        value={
                                          Object.prototype.hasOwnProperty.call(amountDrafts, `phase-${i}-${origIndex}`)
                                            ? amountDrafts[`phase-${i}-${origIndex}`]
                                            : sub.amount === 0
                                              ? ""
                                              : sub.amount.toLocaleString("ko-KR")
                                        }
                                        onChange={(e) => {
                                          const raw = sanitizeSignedInteger(e.target.value);
                                          setAmountDrafts((prev) => ({ ...prev, [`phase-${i}-${origIndex}`]: raw }));
                                          setPhaseSubItem(i, origIndex, "amount", parseSignedInteger(raw));
                                        }}
                                        onBlur={() => {
                                          setAmountDrafts((prev) => {
                                            const key = `phase-${i}-${origIndex}`;
                                            if (!Object.prototype.hasOwnProperty.call(prev, key)) return prev;
                                            const next = { ...prev };
                                            delete next[key];
                                            return next;
                                          });
                                        }}
                                        placeholder="0"
                                        title={lockedSubTitle(sub, "금액")}
                                        className={`w-full rounded border px-2 py-1.5 text-right ${
                                          isLockedSub(sub) ? "border-gray-200 bg-gray-50 text-gray-700 cursor-default" : "border-gray-200"
                                        }`}
                                      />
                                    </td>
                                    <td className="py-1.5 pr-2 align-top">
                                      <input
                                        type="date"
                                        readOnly={isLockedSub(sub)}
                                        value={sub.dateUsed}
                                        onChange={(e) => setPhaseSubItem(i, origIndex, "dateUsed", e.target.value.slice(0, 10))}
                                        title={lockedSubTitle(sub, "날짜")}
                                        className={`w-full rounded border px-2 py-1.5 ${
                                          isLockedSub(sub) ? "border-gray-200 bg-gray-50 cursor-default" : "border-gray-200"
                                        }`}
                                      />
                                    </td>
                                    <td className="py-1.5 px-2 align-top min-w-0">
                                      <input
                                        type="text"
                                        readOnly={isLockedSub(sub)}
                                        value={sub.content}
                                        onChange={(e) => setPhaseSubItem(i, origIndex, "content", e.target.value)}
                                        placeholder="내용"
                                        title={lockedSubTitle(sub, "내용")}
                                        className={`w-full rounded border px-2 py-1.5 ${
                                          isLockedSub(sub) ? "border-gray-200 bg-gray-50 cursor-default" : "border-gray-200"
                                        }`}
                                      />
                                    </td>
                                    <td className="py-1.5 pr-3 align-top text-center whitespace-nowrap no-print">
                                      <button
                                        type="button"
                                        disabled={isLockedSub(sub)}
                                        onClick={() => removePhaseSubItem(i, origIndex)}
                                        title={
                                          sub.fromWorkLog
                                            ? "작업일지에서 해당 지출을 삭제하면 여기서도 빠집니다."
                                            : sub.fromApproval
                                              ? "결제 승인서에서 '확인 취소'하면 여기서도 빠집니다."
                                              : undefined
                                        }
                                        className={`text-xs font-medium no-print ${
                                          isLockedSub(sub)
                                            ? "cursor-not-allowed text-gray-400"
                                            : "text-red-600 hover:text-red-700"
                                        }`}
                                      >
                                        삭제
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            <div className="pb-3 pt-1" style={{ paddingLeft: "32%", paddingRight: "12px" }}>
                              <button
                                type="button"
                                onClick={() => addPhaseSubItem(i)}
                                className="rounded border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 no-print"
                              >
                                + 하부항목 추가
                              </button>
                            </div>
                          </td>
                        </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
                <tfoot className="border-t-2 border-gray-300 bg-gray-100 font-semibold text-gray-900">
                  <tr>
                    <td className="p-3 border-b border-r border-gray-300">견적 금액 합계</td>
                    <td className="p-3 text-right tabular-nums border-b border-r border-gray-300">{formatNum(totalEstimate)}</td>
                    <td className="p-3 text-right tabular-nums border-b border-r border-gray-300">{formatNum(totalUsed)}</td>
                    <td className="p-3 border-b border-gray-300" />
                  </tr>
                  <tr>
                    <td className="p-3 border-b border-r border-gray-300">이윤</td>
                    <td className="p-3 text-right tabular-nums border-b border-r border-gray-300">{formatNum(profit)}</td>
                    <td className="p-3 border-b border-r border-gray-300" />
                    <td className="p-3 border-b border-gray-300" />
                  </tr>
                  <tr>
                    <td className="p-3 border-b border-r border-gray-300">공과잡비</td>
                    <td className="p-3 text-right tabular-nums border-b border-r border-gray-300">{formatNum(overhead)}</td>
                    <td className="p-3 border-b border-r border-gray-300" />
                    <td className="p-3 border-b border-gray-300" />
                  </tr>
                  <tr className="border-t-2 border-gray-400 bg-gray-200">
                    <td className="p-3 border-b border-r border-gray-300 whitespace-nowrap">
                      합계금액 (이윤+공과잡비 포함 · {vatStatusLabel})
                    </td>
                    <td className="p-3 text-right tabular-nums border-b border-r border-gray-300">{formatNum(displaySettlementTotal)}</td>
                    <td className="p-3 text-right tabular-nums border-b border-r border-gray-300">{formatNum(totalUsed)}</td>
                    <td className="p-3 border-b border-gray-300" />
                  </tr>
                  <tr className="bg-amber-100 border-b border-gray-300">
                    <td className="p-3 border-r border-gray-300 whitespace-nowrap">공사 남은금액 (뺀금액)</td>
                    <td className="p-3 text-right tabular-nums font-semibold text-gray-900 border-r border-gray-300">
                      {formatNum(remainingAmount)}원
                    </td>
                    <td className="p-3 text-right tabular-nums font-semibold text-gray-900 border-r border-gray-300">
                      {displaySettlementTotal > 0 ? `${remainingPercent.toFixed(1)}%` : "-"}
                    </td>
                    <td className="p-3" />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          <div className="flex items-center gap-3 flex-wrap no-print">
            {phaseRows.length > 0 && (
              <div className="flex items-center gap-4 py-2 px-3 rounded-lg bg-gray-100 border border-gray-200 text-sm">
                <span>
                  <strong>합계금액</strong> ({vatStatusLabel}) {formatNum(displaySettlementTotal)}원
                </span>
                <span><strong>받은금액</strong> {formatNum(totalReceived)}원</span>
                <span><strong>쓴금액</strong> {formatNum(totalUsed)}원</span>
                <span>
                  <strong>공사 남은금액</strong>{" "}
                  <span className="text-gray-900 font-semibold">{formatNum(remainingAmount)}원</span>
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                void handleSave().then((ok) => {
                  if (ok) markClean();
                });
              }}
              disabled={saveLoading}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 no-print"
            >
              {saveLoading ? "저장 중…" : "저장"}
            </button>
            <AutoSaveStatus label={autoSaveLabel} />
            {estimate && phaseRows.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 no-print"
                >
                  인쇄
                </button>
                <button
                  type="button"
                  onClick={handlePrint}
                  title="인쇄 대화상자에서 대상을 'PDF로 저장'으로 선택하면 PDF 저장 가능"
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 no-print"
                >
                  PDF 저장
                </button>
              </>
            )}
            {totalUsed > 0 && (
              <span className="text-sm text-gray-600">
                내가 쓴 금액 합계 {formatNum(totalUsed)}원
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 no-print"
          >
            ← 목록으로
          </button>
        </div>
      )}

      {!detailLoading && !estimate && estimates.length > 0 && selectedId != null && (
        <div className="py-6 flex flex-col items-start gap-3">
          <p className="text-sm text-gray-500">선택한 견적을 불러올 수 없습니다.</p>
          <button
            type="button"
            onClick={() => loadDetail()}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            다시 불러오기
          </button>
        </div>
      )}
        </>
      )}
      </div>

      {!detailLoading && estimate && phaseRows.length > 0 && (
        <div className="settlement-print-only">
          <header className="settlement-print-header">
            <h1 className="settlement-print-title">정산서</h1>
            <p className="settlement-print-subtitle">
              {titleWithAdditionalMark(estimate)}
            </p>
            <table className="settlement-print-customer">
              <tbody>
                <tr>
                  <th>고객명</th>
                  <td>{estimate.customerName || "-"}</td>
                </tr>
                <tr>
                  <th>주소</th>
                  <td>{estimate.address || "-"}</td>
                </tr>
              </tbody>
            </table>
          </header>

          <section className="settlement-print-section">
            <h2 className="settlement-print-section-title">고객결제 현황</h2>
            <p className="settlement-print-total-line">
              정산 총금액 ({vatStatusLabel}) <strong>{formatNum(displaySettlementTotal)}원</strong>
            </p>
            <table className="settlement-print-table settlement-print-table-dark-header">
              <thead>
                <tr>
                  <th>항목</th>
                  <th>날짜</th>
                  <th className="text-right">금액</th>
                  <th>비고</th>
                </tr>
              </thead>
              <tbody>
                {customerPaymentRows
                  .filter((r) => r.item.trim() || r.amount !== 0 || r.date)
                  .map((row, i) => (
                    <tr key={i}>
                      <td>{row.item || "-"}</td>
                      <td>{row.date || "-"}</td>
                      <td className="text-right tabular-nums">{formatNum(row.amount)}</td>
                      <td>{row.memo || ""}</td>
                    </tr>
                  ))}
                <tr className="settlement-print-row-total">
                  <td>합계</td>
                  <td />
                  <td className="text-right tabular-nums font-semibold">{formatNum(customerPaymentRows.reduce((s, r) => s + r.amount, 0))}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </section>

          <section className="settlement-print-section">
            <h2 className="settlement-print-section-title">공정별 비용 내역</h2>
            <table className="settlement-print-table settlement-print-phase-table settlement-print-table-dark-header">
              <thead>
                <tr>
                  <th>공정</th>
                  <th className="text-right">견적 금액</th>
                  <th className="text-right">실지출 금액</th>
                  <th>날짜</th>
                  <th>내용</th>
                </tr>
              </thead>
              <tbody>
                {phaseRows.map((row, i) => {
                  const subSum = (row.subItems || []).reduce((a, x) => a + (Number(x.amount) || 0), 0);
                  const usedDisplay = row.subItems?.length ? subSum : row.usedAmount;
                  const subs = (row.subItems || [])
                    .filter((s) => s.fromWorkLog === true || !isManualSubItemEmpty(s))
                    .sort((a, b) => (a.dateUsed || "").localeCompare(b.dateUsed || ""));
                  return (
                    <React.Fragment key={i}>
                      <tr>
                        <td className="font-medium">{row.phaseName}</td>
                        <td className="text-right tabular-nums">{formatNum(row.estimateAmount)}</td>
                        <td className="text-right tabular-nums">{subs.length <= 1 ? formatNum(usedDisplay) : ""}</td>
                        <td />
                        <td />
                      </tr>
                      {subs.map((sub, j) => (
                        <tr key={`${i}-${j}`} className="settlement-print-sub-row">
                          <td />
                          <td />
                          <td className="text-right tabular-nums">{formatNum(sub.amount)}</td>
                          <td>{sub.dateUsed || "-"}</td>
                          <td>{sub.content || "-"}</td>
                        </tr>
                      ))}
                      {subs.length > 1 && (
                        <tr className="settlement-print-sub-row">
                          <td />
                          <td />
                          <td className="text-right tabular-nums font-medium">소계: {formatNum(usedDisplay)}</td>
                          <td />
                          <td />
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
                <tr className="settlement-print-row-total">
                  <td className="font-semibold">합계</td>
                  <td className="text-right tabular-nums font-semibold">{formatNum(totalEstimate)}</td>
                  <td className="text-right tabular-nums font-semibold">{formatNum(totalUsed)}</td>
                  <td />
                  <td />
                </tr>
              </tbody>
            </table>
          </section>

          <section className="settlement-print-section">
            <h2 className="settlement-print-section-title">정산 요약</h2>
            <table className="settlement-print-table settlement-print-summary-table">
              <tbody>
                <tr>
                  <td>견적 금액 합계</td>
                  <td className="text-right tabular-nums">{formatNum(totalEstimate)}원</td>
                </tr>
                <tr>
                  <td>이윤</td>
                  <td className="text-right tabular-nums">{formatNum(profit)}원</td>
                </tr>
                <tr>
                  <td>공과잡비</td>
                  <td className="text-right tabular-nums">{formatNum(overhead)}원</td>
                </tr>
                <tr className="settlement-print-row-summary-total">
                  <td className="font-semibold">총금액 (이윤+공과잡비 · {vatStatusLabel})</td>
                  <td className="text-right tabular-nums font-semibold">{formatNum(displaySettlementTotal)}원</td>
                </tr>
                <tr>
                  <td>내가 쓴 금액 합계</td>
                  <td className="text-right tabular-nums">{formatNum(totalUsed)}원</td>
                </tr>
                <tr className="settlement-print-row-remaining">
                  <td className="font-semibold">정산금액 (총금액-지출금액)</td>
                  <td className="text-right tabular-nums font-semibold">
                    {formatNum(remainingAmount)}원
                    {displaySettlementTotal > 0 && (
                      <span className="ml-1">(이윤률 {remainingPercent.toFixed(1)}%)</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}
