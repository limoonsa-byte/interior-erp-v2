"use client";

import React, { useEffect, useLayoutEffect, useMemo, useState, useRef, useCallback } from "react";
import { GripVertical } from "lucide-react";
import { estimateListTitle, orderEstimateGroup, resolveGroupProjectTitle, isAdditionalEstimateTitle } from "@/lib/projectTitle";
import { compareImportantFirst } from "@/lib/importantSort";
import { isCompletedConsultationStatus } from "@/lib/constructionPhase";
import { useAutoSave } from "@/hooks/useAutoSave";
import { AutoSaveStatus } from "@/components/AutoSaveStatus";

/** 도면 보관함 API에서 한 행 형식 (ERP에서 목록 불러올 때) */
type DrawingListRow = {
  siteName?: string;
  savedAt?: string;
  summary?: string;
  data?: { zones?: { name?: string; area?: string }[]; doors?: unknown[]; height?: number };
  현장명?: string;
  저장시각?: string;
  요약?: string;
  데이터?: { zones?: { name?: string; area?: string }[]; doors?: unknown[]; height?: number };
};

/** 도면 JSON → 견적용 payload (ERP에서 불러온 도면 데이터 변환) */
function drawingDataToPayload(
  drawingData: DrawingListRow["data"],
  summary?: string
): SmartFieldEstimatePayload {
  if (!drawingData) return {};
  const zones = drawingData.zones || [];
  const doors = drawingData.doors || [];
  const height = drawingData.height;
  const roomAreas = zones.map((z) => ({ name: z.name || "", area: parseFloat(String(z.area)) || 0 }));
  let totalArea = 0;
  roomAreas.forEach((r) => (totalArea += r.area));
  const dimensions: string[] = [];
  if (height) dimensions.push("천장고 " + (height / 1000).toFixed(1) + "m");
  if (summary) dimensions.push(summary);
  return {
    doorCount: doors.length,
    roomAreas,
    totalArea,
    dimensions: dimensions.join(", "),
  };
}

function getTodayDateLocal(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 명시한 0%는 유지하고, 누락되거나 잘못된 값에만 기본값을 적용한다. */
function normalizeEstimatePercent(value: unknown, fallback: number): number {
  if (value == null || (typeof value === "string" && value.trim() === "")) return fallback;
  if (typeof value !== "number" && typeof value !== "string") return fallback;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(100, Math.max(0, Math.round(numeric))) : fallback;
}

function formatNumber(n: number): string {
  return n.toLocaleString("ko-KR");
}

/** 수량·단가 입력: 음수·소수 허용 (앞에 - 하나, 소수점 하나) */
function sanitizeSignedDecimal(value: string): string {
  let s = value.replace(/[^\d.-]/g, "");
  const neg = s.startsWith("-");
  s = s.replace(/-/g, "");
  s = s.replace(/\.(?=.*\.)/g, "");
  return (neg ? "-" : "") + s;
}

function isNumericDraftString(v: unknown): v is string {
  return typeof v === "string" && (v === "-" || v === "-." || v.endsWith("."));
}

/** 빈값("") vs 0 구분. showZero=true면 0도 "0"으로 표시 (수량용) */
function displayNumericField(v: number | string | undefined | null, showZero = false): string {
  if (v === "" || v === undefined || v === null) return "";
  if (!showZero && v === 0) return "";
  if (isNumericDraftString(v)) return v;
  return String(v);
}

function normalizeNumericField(v: unknown, keepDraft: boolean): number | string {
  if (keepDraft && isNumericDraftString(v)) return v as string;
  if (v === "" || v === null || v === undefined) return "";
  const n = typeof v === "number" ? v : Number(v);
  if (Number.isNaN(n)) return "";
  return n;
}

/** 수량 빈칸만 미리보기 제외. 0·음수·양수는 표시 */
function hasQtyValue(qty: number | string | undefined | null): boolean {
  if (qty === "" || qty === undefined || qty === null) return false;
  if (typeof qty === "string") {
    const t = qty.trim();
    if (t === "" || t === "-" || t === "." || t === "-.") return false;
  }
  return !Number.isNaN(Number(qty));
}

/** 저장용: 빈칸은 null, 입력한 0은 0으로 유지 */
function serializeQty(qty: number | string | undefined | null): number | null {
  if (!hasQtyValue(qty)) return null;
  return Number(qty);
}

/** 불러오기용: null/빈칸 → "", 0은 0 */
function parseQty(qty: unknown): number | string {
  if (qty === "" || qty === null || qty === undefined) return "";
  const n = Number(qty);
  if (Number.isNaN(n)) return "";
  return n;
}

/** 견적일자 표시용 YYYY-MM-DD 형식 */
function formatDateYMD(dateStr: string | undefined): string {
  if (!dateStr || !dateStr.trim()) return "-";
  const d = new Date(dateStr.trim());
  if (Number.isNaN(d.getTime())) return dateStr;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 견적 항목 글자색. 기본 검정, 강조용 빨강/파랑/초록 */
type EstimateItemTextColor = "black" | "red" | "blue" | "green";

const ESTIMATE_ITEM_TEXT_COLORS: { value: EstimateItemTextColor; label: string; hex: string }[] = [
  { value: "black", label: "검정", hex: "#111827" },
  { value: "red", label: "빨강", hex: "#dc2626" },
  { value: "blue", label: "파랑", hex: "#2563eb" },
  { value: "green", label: "초록", hex: "#16a34a" },
];

function normalizeItemTextColor(value: unknown): EstimateItemTextColor {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "red" || v === "blue" || v === "green") return v;
  return "black";
}

function itemTextColorHex(value: unknown): string {
  const color = normalizeItemTextColor(value);
  return ESTIMATE_ITEM_TEXT_COLORS.find((c) => c.value === color)?.hex ?? "#111827";
}

type EstimateItem = {
  processGroup?: string;
  category: string;
  spec: string;
  unit: string;
  qty: number | string;
  /** 재료비 단가 (기존 unitPrice 호환: 없으면 unitPrice 사용) */
  materialUnitPrice?: number | string;
  /** 노무비 단가 */
  laborUnitPrice?: number | string;
  unitPrice?: number;
  note: string;
  /** 항목 글자색 (검정/빨강/파랑/초록) */
  textColor?: EstimateItemTextColor;
};

/** 스마트 현장관리에서 보내는 데이터 형식 (해당 앱에서 postMessage로 전달 시 사용) */
export type SmartFieldEstimatePayload = {
  doorCount?: number;
  roomAreas?: { name: string; area: number }[];
  totalArea?: number;
  dimensions?: string;
  items?: EstimateItem[];
};

type Estimate = {
  id: number;
  consultationId?: number;
  customerName: string;
  contact: string;
  address: string;
  title: string;
  /** API: 상담 프로젝트 제목 → 견적 제목 → 고객명 */
  displayTitle?: string;
  consultationTitle?: string;
  estimateDate?: string;
  note: string;
  items: EstimateItem[];
  processOrder?: string[];
  overheadPercent?: number;
  profitPercent?: number;
  picName?: string;
  createdAt?: string;
};

type ConsultationPreFill = {
  customerName: string;
  contact: string;
  address: string;
  consultationId?: number;
  pic?: string;
  titleSuggestion?: string;
  /** + 추가 견적서 작성으로 연 경우 */
  additional?: boolean;
  /** 목록「복사」: 항목·비율 등까지 새 견적 폼에 채움 */
  copyFrom?: {
    note?: string;
    overheadPercent?: number;
    profitPercent?: number;
    processOrder?: string[];
    items?: EstimateItem[];
  };
};

const emptyItem: EstimateItem = {
  processGroup: "",
  category: "",
  spec: "",
  unit: "식",
  qty: "",
  materialUnitPrice: 0,
  laborUnitPrice: 0,
  note: "",
  textColor: "black",
};

function mapItemsForForm(source: EstimateItem[] | undefined): EstimateItem[] {
  if (!source?.length) return [{ ...emptyItem }];
  return source.map((i) => ({
    ...emptyItem,
    ...i,
    processGroup: i.processGroup ?? "",
    qty: parseQty(i.qty),
    materialUnitPrice: Number(i.materialUnitPrice ?? i.unitPrice ?? 0) || 0,
    laborUnitPrice: Number(i.laborUnitPrice ?? 0) || 0,
    textColor: normalizeItemTextColor(i.textColor),
  }));
}

function processOrderFromItems(items: EstimateItem[] | undefined, saved?: string[]): string[] {
  if (saved && saved.length > 0) return saved;
  const order: string[] = [];
  const seen = new Set<string>();
  (items ?? []).forEach((i) => {
    const g = i.processGroup ?? "";
    if (g && !seen.has(g)) {
      seen.add(g);
      order.push(g);
    }
  });
  return order;
}

const ESTIMATE_ITEM_DND_MIME = "application/x-estimate-item-row";

/** 공정 순서 + 배열 인덱스 기준 화면 표시 순서 */
function getSortedItemIndices(items: EstimateItem[], processOrder: string[]): number[] {
  const orderMap = new Map(processOrder.map((name, idx) => [name, idx]));
  return items
    .map((_, i) => i)
    .sort((a, b) => {
      const pa = items[a].processGroup ?? "";
      const pb = items[b].processGroup ?? "";
      const ia = orderMap.get(pa) ?? processOrder.length;
      const ib = orderMap.get(pb) ?? processOrder.length;
      if (ia !== ib) return ia - ib;
      return a - b;
    });
}

/**
 * fromIndex 항목을 시각적 순서상 toTargetIndex의 앞/뒤로 이동.
 * 다른 공정 행에 놓으면 processGroup도 그 공정으로 맞춘다.
 */
function reorderEstimateItems(
  items: EstimateItem[],
  processOrder: string[],
  fromIndex: number,
  toTargetIndex: number,
  insertBefore: boolean
): EstimateItem[] {
  if (
    fromIndex < 0 ||
    fromIndex >= items.length ||
    toTargetIndex < 0 ||
    toTargetIndex >= items.length
  ) {
    return items;
  }
  const sorted = getSortedItemIndices(items, processOrder);
  const fromPos = sorted.indexOf(fromIndex);
  const toPos = sorted.indexOf(toTargetIndex);
  if (fromPos < 0 || toPos < 0) return items;

  let insertPos = insertBefore ? toPos : toPos + 1;
  if (fromPos === insertPos || fromPos + 1 === insertPos) {
    // 위치는 같고 공정만 다른 경우(드롭 대상 공정으로 맞춤)
    const targetGroup = items[toTargetIndex].processGroup ?? "";
    if ((items[fromIndex].processGroup ?? "") === targetGroup) return items;
    return items.map((it, i) =>
      i === fromIndex ? { ...it, processGroup: targetGroup } : it
    );
  }

  const nextSorted = [...sorted];
  nextSorted.splice(fromPos, 1);
  if (fromPos < insertPos) insertPos -= 1;
  nextSorted.splice(insertPos, 0, fromIndex);

  const newGroup = items[toTargetIndex].processGroup ?? "";
  return nextSorted.map((idx) => {
    const it = items[idx];
    if (idx === fromIndex && (it.processGroup ?? "") !== newGroup) {
      return { ...it, processGroup: newGroup };
    }
    return it;
  });
}

function materialAmount(item: EstimateItem): number {
  const q = Number(item.qty) || 0;
  const p = Number(item.materialUnitPrice ?? item.unitPrice ?? 0) || 0;
  return q * p;
}
function laborAmount(item: EstimateItem): number {
  const q = Number(item.qty) || 0;
  const p = Number(item.laborUnitPrice ?? 0) || 0;
  return q * p;
}
function amount(item: EstimateItem): number {
  return materialAmount(item) + laborAmount(item);
}

/** 미리보기/인쇄용 *특이사항 블록 (note에 내용이 있을 때만 표시, 없으면 아무것도 안 함) */
function EstimatePreviewSpecialNotes({ note }: { note: string }) {
  const trimmed = note.trim();
  if (!trimmed) return null;
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length === 0) return null;
  return (
    <div className="mt-4 pt-3 border-t-2 border-gray-800">
      <p className="font-bold text-gray-900 mb-2">*특이사항</p>
      <ul className="list-none space-y-1 text-red-600 text-xs">
        {lines.map((line, i) => (
          <li key={i} className="flex gap-2"><span className="text-gray-400">○</span> {line.trim()}</li>
        ))}
      </ul>
    </div>
  );
}

/** 스마트 현장관리 페이로드 → 견적 항목으로 변환 (치수/문 개수/방면적 등). 추후 도면 보관함 연동 시 사용 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function smartFieldPayloadToItems(payload: SmartFieldEstimatePayload): EstimateItem[] {
  const result: EstimateItem[] = [];
  if (payload.items && payload.items.length > 0) {
    payload.items.forEach((it) =>
      result.push({
        processGroup: (it as EstimateItem).processGroup ?? "",
        category: it.category || "",
        spec: it.spec || "",
        unit: it.unit || "식",
        qty: Number(it.qty) || 0,
        materialUnitPrice: Number((it as EstimateItem).materialUnitPrice ?? it.unitPrice ?? 0) || 0,
        laborUnitPrice: Number((it as EstimateItem).laborUnitPrice ?? 0) || 0,
        note: it.note || "",
      })
    );
    return result;
  }
  if (payload.doorCount != null && payload.doorCount > 0) {
    result.push({
      processGroup: "",
      category: "문",
      spec: "문 개수",
      unit: "개",
      qty: Number(payload.doorCount),
      materialUnitPrice: 0,
      laborUnitPrice: 0,
      note: "",
    });
  }
  if (payload.roomAreas && payload.roomAreas.length > 0) {
    payload.roomAreas.forEach((r) => {
      result.push({
        processGroup: "",
        category: "방면적",
        spec: r.name || "",
        unit: "m²",
        qty: Number(r.area) || 0,
        materialUnitPrice: 0,
        laborUnitPrice: 0,
        note: "",
      });
    });
  }
  if (payload.totalArea != null && payload.totalArea > 0 && result.every((i) => i.category !== "전체면적")) {
    result.unshift({
      processGroup: "",
      category: "전체면적",
      spec: "계",
      unit: "m²",
      qty: Number(payload.totalArea),
      materialUnitPrice: 0,
      laborUnitPrice: 0,
      note: payload.dimensions || "",
    });
  } else if (payload.dimensions) {
    if (result.length > 0) result[0].note = payload.dimensions;
  }
  return result;
}

function EstimateForm({
  estimate,
  consultationPreFill,
  isAdditional = false,
  onCreateAdditional,
  onSave,
  onCancel,
}: {
  estimate: Estimate | null;
  consultationPreFill: ConsultationPreFill | null;
  /** 메인 아래 추가 견적. 프로젝트 제목은 공유하고, 화면에는 (추가)만 붙인다. */
  isAdditional?: boolean;
  onCreateAdditional?: (prefill: ConsultationPreFill) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const isEdit = estimate !== null;
  const isCopy = !isEdit && !!consultationPreFill?.copyFrom;
  const showAdditionalMark = isAdditional || (!isEdit && !!consultationPreFill?.additional);
  const [customerName, setCustomerName] = useState(estimate?.customerName ?? consultationPreFill?.customerName ?? "");
  const [contact, setContact] = useState(estimate?.contact ?? consultationPreFill?.contact ?? "");
  const [address, setAddress] = useState(estimate?.address ?? consultationPreFill?.address ?? "");
  const [title, setTitle] = useState(
    estimate?.consultationTitle || estimate?.title || consultationPreFill?.titleSuggestion || ""
  );
  const labeledProjectTitle = showAdditionalMark
    ? `(추가) ${title.trim() || "-"}`
    : title.trim() || "-";
  const [estimateDate, setEstimateDate] = useState(() => {
    // 복사는 오늘 날짜로 새 견적 작성. 수정만 원본 견적일자 유지
    if (isEdit) {
      const from = estimate?.estimateDate;
      return typeof from === "string" && from.trim() ? from.trim() : getTodayDateLocal();
    }
    return getTodayDateLocal();
  });
  const [note, setNote] = useState(estimate?.note ?? consultationPreFill?.copyFrom?.note ?? "");
  const [overheadPercent, setOverheadPercent] = useState(
    normalizeEstimatePercent(estimate?.overheadPercent ?? consultationPreFill?.copyFrom?.overheadPercent, 5)
  );
  const [profitPercent, setProfitPercent] = useState(
    normalizeEstimatePercent(estimate?.profitPercent ?? consultationPreFill?.copyFrom?.profitPercent, 10)
  );
  const [items, setItems] = useState<EstimateItem[]>(() =>
    mapItemsForForm(estimate?.items?.length ? estimate.items : consultationPreFill?.copyFrom?.items)
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (consultationPreFill && !isEdit) {
      setCustomerName(consultationPreFill.customerName);
      setContact(consultationPreFill.contact);
      setAddress(consultationPreFill.address);
      setConsultationPic(consultationPreFill.pic ?? "");
      setTitle(consultationPreFill.titleSuggestion ?? "");
    } else if (!isEdit) {
      setConsultationPic("");
    }
  }, [consultationPreFill, isEdit]);

  useEffect(() => {
    if (estimate?.picName !== undefined) setConsultationPic(estimate.picName ?? "");
  }, [estimate?.id, estimate?.picName]);

  useEffect(() => {
    if (estimate != null) {
      setOverheadPercent(normalizeEstimatePercent(estimate.overheadPercent, 5));
      setProfitPercent(normalizeEstimatePercent(estimate.profitPercent, 10));
    }
  }, [estimate?.id, estimate?.overheadPercent, estimate?.profitPercent]);

  useEffect(() => {
    if (estimate != null) {
      setTitle(estimate.consultationTitle || estimate.title || "");
    }
  }, [estimate?.id, estimate?.consultationTitle, estimate?.title]);

  const consultationId = estimate?.consultationId ?? consultationPreFill?.consultationId ?? null;
  useEffect(() => {
    if (!consultationId || consultationPreFill?.pic) return;
    fetch("/api/consultations")
      .then((res) => res.json())
      .then((list) => {
        const c = Array.isArray(list) ? list.find((x: { id: number }) => x.id === consultationId) : null;
        if (c && (c as { pic?: string }).pic) setConsultationPic((c as { pic: string }).pic);
      })
      .catch(() => {});
  }, [consultationId, consultationPreFill?.pic]);

  useEffect(() => {
    fetch("/api/company/pics")
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) setPicList(data);
      })
      .catch(() => setPicList([]));
  }, []);

  const [smartFieldModalOpen, setSmartFieldModalOpen] = useState(false);
  const [smartFieldListUrl, setSmartFieldListUrl] = useState("");
  const [smartFieldList, setSmartFieldList] = useState<DrawingListRow[] | null>(null);
  const [smartFieldLoading, setSmartFieldLoading] = useState(false);
  /** 도면에서 불러온 참조값 (항목에 넣지 않고 상단 표로만 표시) */
  const [drawingReference, setDrawingReference] = useState<SmartFieldEstimatePayload | null>(null);
  /** 한글 등 IME 조합 중일 때 임시 값 (조합 완료 시에만 state 반영해서 포커스/선택 유지) */
  const [composition, setComposition] = useState<{ key: string; value: string } | null>(null);
  /** 공정 표시 순서 (맨 아래 추가·순서변경용). 저장된 값 또는 items에서 유지 순서로 추출 */
  const [processOrder, setProcessOrder] = useState<string[]>(() => {
    if (estimate != null) {
      return processOrderFromItems(estimate.items, estimate.processOrder);
    }
    return processOrderFromItems(
      consultationPreFill?.copyFrom?.items,
      consultationPreFill?.copyFrom?.processOrder
    );
  });
  const [processOrderModalOpen, setProcessOrderModalOpen] = useState(false);
  /** 공정 순서 ref - addNewSection에서 항상 맨 뒤에 추가되도록 최신값 참조 */
  const processOrderRef = useRef<string[]>([]);
  processOrderRef.current = processOrder;
  /** 현재 items ref - addNewSection에서 순서를 items 기준으로 계산해 새 공정을 맨 뒤에 붙이기 위함 */
  const itemsRef = useRef<EstimateItem[]>([]);
  itemsRef.current = items;
  /** 공정 섹션 접기 상태: key = processGroup 이름, true면 접힌 상태 */
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  /** 항목 행 드래그 순서 변경 */
  const [draggingItemIndex, setDraggingItemIndex] = useState<number | null>(null);
  const [dragOverItem, setDragOverItem] = useState<{ index: number; before: boolean } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  /** 정산에서 입력한 공정 금액 (견적서 미리보기용, 저장된 견적만 해당) */
  const [settlementPhaseAmount, setSettlementPhaseAmount] = useState<number | null>(null);
  const previewPrintRef = React.useRef<HTMLDivElement>(null);
  const estimateFormRef = React.useRef<HTMLFormElement>(null);
  const [companyName, setCompanyName] = useState("");
  /** 상담에서 선택한 담당자명 → 미리보기 '담 당 자'에 표시 */
  const [consultationPic, setConsultationPic] = useState(estimate?.picName ?? "");
  /** 관리 > 담당자 설정 목록(이름+전화번호) → 담당자 전화번호 표시용 */
  const [picList, setPicList] = useState<{ id: number; name: string; phone?: string }[]>([]);
  /** 인쇄: 견적 내용만 body 직계로 복사해 그 부분만 출력(73페이지처럼 전체 화면 잡히는 것 방지). PDF 저장 시 제안 파일명 = document.title */
  const printEstimate = () => {
    const el = document.getElementById("estimate-preview-print");
    const printRootId = "estimate-print-only";
    if (el) {
      const wrap = document.createElement("div");
      wrap.id = printRootId;
      wrap.className = "estimate-print-only-root";
      wrap.innerHTML = el.innerHTML;
      document.body.appendChild(wrap);
      document.body.classList.add("printing");
    }
    const prevTitle = document.title;
    const safeName = (labeledProjectTitle || "제목없음").trim().replace(/[/\\:*?"<>|]/g, " ").replace(/\s+/g, " ").trim() || "제목없음";
    document.title = `견적서 ${safeName}`;
    window.print();
    const cleanup = () => {
      document.title = prevTitle;
      document.body.classList.remove("printing");
      const root = document.getElementById(printRootId);
      if (root) root.remove();
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    setTimeout(cleanup, 2000);
  };
  const excelInputRef = useRef<HTMLInputElement>(null);

  /** 템플릿 불러오기 / 템플릿으로 저장 */
  type EstimateTemplateRow = { id: number; title: string; items: EstimateItem[]; processOrder?: string[] };
  const [customTemplateModalOpen, setCustomTemplateModalOpen] = useState(false);
  const [customTemplateList, setCustomTemplateList] = useState<EstimateTemplateRow[]>([]);
  const [defaultTemplateList, setDefaultTemplateList] = useState<EstimateTemplateRow[]>([]);
  const [customTemplateLoading, setCustomTemplateLoading] = useState(false);
  const [saveTemplateModalOpen, setSaveTemplateModalOpen] = useState(false);
  const [saveTemplateList, setSaveTemplateList] = useState<{ id: number; title: string }[]>([]);
  const [saveTemplateTargetId, setSaveTemplateTargetId] = useState<number | null>(null);
  const [saveAsNewTitle, setSaveAsNewTitle] = useState("");
  const [saveTemplateLoading, setSaveTemplateLoading] = useState(false);

  useEffect(() => {
    if (processOrder.length === 0 && items.length > 0) {
      const order: string[] = [];
      const seen = new Set<string>();
      items.forEach((i) => {
        const g = i.processGroup ?? "";
        if (g && !seen.has(g)) {
          seen.add(g);
          order.push(g);
        }
      });
      if (order.length > 0) setProcessOrder(order);
    }
  }, [items, processOrder.length]);

  /** 공정 그룹 이름 목록 (전체접기/전체 펼치기용) */
  const processGroupNames = useMemo(() => {
    const orderMap = new Map(processOrder.map((name, idx) => [name, idx]));
    const sortedIndices = items
      .map((_, i) => i)
      .sort((a, b) => {
        const pa = items[a].processGroup ?? "";
        const pb = items[b].processGroup ?? "";
        const ia = orderMap.get(pa) ?? processOrder.length;
        const ib = orderMap.get(pb) ?? processOrder.length;
        if (ia !== ib) return ia - ib;
        return a - b;
      });
    const groups: string[] = [];
    let currentName = "";
    let currentIndices: number[] = [];
    sortedIndices.forEach((idx) => {
      const name = items[idx].processGroup ?? "";
      if (name !== currentName) {
        if (currentIndices.length > 0) groups.push(currentName);
        currentName = name;
        currentIndices = [idx];
      } else {
        currentIndices.push(idx);
      }
    });
    if (currentIndices.length > 0) groups.push(currentName);
    return groups;
  }, [items, processOrder]);

  // 회사 정보에서 API URL·회사명 가져오기
  useEffect(() => {
    fetch("/api/company")
      .then((res) => res.json())
      .then((data) => {
        if (data?.drawingListApiUrl) setSmartFieldListUrl(data.drawingListApiUrl);
        if (data?.name) setCompanyName(data.name);
      })
      .catch(() => {});
  }, []);

  /** 미리보기 열릴 때 저장된 견적이면 정산 공정금액 불러오기 */
  useEffect(() => {
    if (!previewOpen || !estimate?.id) {
      if (!previewOpen) setSettlementPhaseAmount(null);
      return;
    }
    fetch(`/api/company/settlements/${estimate.id}`)
      .then((r) => r.json())
      .then((data) => {
        if (data && Array.isArray(data.items) && data.items.length > 0) {
          const total = (data.items as { amount?: number }[]).reduce(
            (sum, x) => sum + (Number(x?.amount) || 0),
            0
          );
          setSettlementPhaseAmount(total > 0 ? total : null);
        } else {
          setSettlementPhaseAmount(null);
        }
      })
      .catch(() => setSettlementPhaseAmount(null));
  }, [previewOpen, estimate?.id]);

  /** 항목 추가 직후 품목(한글) 칸으로 포커스 — 버튼 클릭 후 IME가 영문으로 남는 것 방지 */
  const pendingFocusItemIndexRef = useRef<number | null>(null);

  /** 해당 공정(그룹) 아래에 항목 한 줄 추가. indices = 그 그룹의 item 인덱스들 */
  const addRowToProcess = (processGroupName: string, indices: number[]) => {
    if (indices.length === 0) {
      setItems((prev) => {
        pendingFocusItemIndexRef.current = prev.length;
        return [...prev, { ...emptyItem, processGroup: processGroupName }];
      });
      return;
    }
    const lastIdx = Math.max(...indices);
    setItems((prev) => {
      const insertAt = lastIdx + 1;
      pendingFocusItemIndexRef.current = insertAt;
      const newItem: EstimateItem = { ...emptyItem, processGroup: processGroupName };
      return [...prev.slice(0, insertAt), newItem, ...prev.slice(insertAt)];
    });
  };

  useLayoutEffect(() => {
    const idx = pendingFocusItemIndexRef.current;
    if (idx == null) return;
    pendingFocusItemIndexRef.current = null;
    const el = document.querySelector(
      `input[data-estimate-item-index="${idx}"][data-estimate-col="0"]`
    ) as HTMLInputElement | null;
    if (!el) return;
    el.focus();
    // 일부 환경에서 버튼 클릭 후 영문 IME가 남는 경우, 한글 입력 필드로 다시 맞춰 줌
    try {
      el.lang = "ko";
    } catch {
      /* ignore */
    }
  }, [items]);
  /** 공정 추가: 새 공정을 제일 마지막(맨 밑)에 배치 */
  const addNewSection = () => {
    const newId = `\u200B${Date.now()}`;
    const currentItems = itemsRef.current;
    const orderFromItems: string[] = [];
    const seen = new Set<string>();
    currentItems.forEach((i) => {
      const g = i.processGroup ?? "";
      if (g && !seen.has(g)) {
        seen.add(g);
        orderFromItems.push(g);
      }
    });
    setItems((prev) => [...prev, { ...emptyItem, processGroup: newId }]);
    setProcessOrder([...orderFromItems, newId]);
  };
  
  const loadSmartFieldList = () => {
    const url = smartFieldListUrl.trim();
    if (!url) {
      alert("도면 목록 API URL을 입력해 주세요. 관리 페이지에서 설정할 수 있습니다.");
      return;
    }
    setSmartFieldLoading(true);
    setSmartFieldList(null);
    fetch(url)
      .then((res) => res.json())
      .then((raw) => {
        let arr: unknown[] = [];
        if (Array.isArray(raw)) arr = raw;
        else if (raw && typeof raw === "object") arr = (raw as { items?: unknown[] }).items ?? (raw as { data?: unknown[] }).data ?? (raw as { rows?: unknown[] }).rows ?? [];
        const list = arr as DrawingListRow[];
        setSmartFieldList(list);
        if (list.length === 0) alert("불러온 목록이 비어 있습니다. 스크립트에서 시트/열 구성을 확인해 주세요.");
      })
      .catch(() => {
        alert("목록을 불러오지 못했습니다. URL과 CORS 설정을 확인해 주세요.");
        setSmartFieldList([]);
      })
      .finally(() => setSmartFieldLoading(false));
  };

  const openSmartFieldModal = () => {
    setSmartFieldModalOpen(true);
    setSmartFieldList(null);
    // URL이 있으면 자동으로 목록 불러오기
    if (smartFieldListUrl.trim()) {
      loadSmartFieldList();
    }
  };
  const selectDrawing = (row: DrawingListRow) => {
    const data = row.data ?? row.데이터;
    const summary = row.summary ?? row.요약 ?? "";
    const payload = drawingDataToPayload(data, summary);
    const hasRef = payload.doorCount != null || (payload.roomAreas && payload.roomAreas.length > 0) || payload.totalArea != null || payload.dimensions;
    if (hasRef) {
      setDrawingReference(payload);
      setSmartFieldModalOpen(false);
    } else {
      alert("선택한 도면에 사용할 수 있는 참조 데이터가 없습니다.");
    }
  };

  const openCustomTemplateModal = () => {
    setCustomTemplateModalOpen(true);
    setCustomTemplateLoading(true);
    Promise.all([
      fetch("/api/company/estimate-templates").then((res) => res.json()),
      fetch("/api/company/default-estimate-templates").then((res) => res.json()),
    ])
      .then(([companyData, defaultData]) => {
        setCustomTemplateList(Array.isArray(companyData) ? (companyData as EstimateTemplateRow[]) : []);
        setDefaultTemplateList(Array.isArray(defaultData) ? (defaultData as EstimateTemplateRow[]) : []);
      })
      .catch(() => {
        setCustomTemplateList([]);
        setDefaultTemplateList([]);
      })
      .finally(() => setCustomTemplateLoading(false));
  };

  const loadCustomTemplate = (t: EstimateTemplateRow) => {
    const normalized = (t.items || []).map((i) => ({
      ...emptyItem,
      ...i,
      processGroup: i.processGroup ?? "",
      qty: "",
      materialUnitPrice: Number(i.materialUnitPrice ?? (i as EstimateItem & { unitPrice?: number }).unitPrice ?? 0) || 0,
      laborUnitPrice: Number(i.laborUnitPrice ?? 0) || 0,
      textColor: normalizeItemTextColor(i.textColor),
    }));
    setItems(normalized.length > 0 ? normalized : [{ ...emptyItem }]);
    if (t.processOrder && t.processOrder.length > 0) setProcessOrder(t.processOrder);
    else if (normalized.length > 0) {
      const order: string[] = [];
      const seen = new Set<string>();
      normalized.forEach((i) => {
        const g = i.processGroup ?? "";
        if (g && !seen.has(g)) {
          seen.add(g);
          order.push(g);
        }
      });
      if (order.length > 0) setProcessOrder(order);
    }
    setNote(typeof (t as { note?: string }).note === "string" ? (t as { note?: string }).note ?? "" : "");
    setCustomTemplateModalOpen(false);
  };

  const openSaveTemplateModal = () => {
    setSaveTemplateModalOpen(true);
    setSaveTemplateTargetId(null);
    setSaveAsNewTitle("");
    fetch("/api/company/estimate-templates")
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) setSaveTemplateList(data.map((x: { id: number; title: string }) => ({ id: x.id, title: x.title })));
        else setSaveTemplateList([]);
      })
      .catch(() => setSaveTemplateList([]));
  };

  const handleSaveTemplate = () => {
    const payload = {
      items: items.map((it) => ({
        processGroup: it.processGroup ?? "",
        category: it.category,
        spec: it.spec,
        unit: it.unit,
        qty: serializeQty(it.qty),
        materialUnitPrice: Number(it.materialUnitPrice ?? 0) || 0,
        laborUnitPrice: Number(it.laborUnitPrice ?? 0) || 0,
        note: it.note,
        textColor: normalizeItemTextColor(it.textColor),
      })),
      processOrder,
      note,
    };
    if (saveTemplateTargetId != null) {
      setSaveTemplateLoading(true);
      fetch(`/api/company/estimate-templates/${saveTemplateTargetId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
        .then((res) => {
          if (res.ok) {
            alert("템플릿에 저장되었습니다.");
            setSaveTemplateModalOpen(false);
          } else {
            res.json().then((d) => alert((d as { error?: string }).error || "저장 실패"));
          }
        })
        .catch(() => alert("저장 중 오류가 발생했습니다."))
        .finally(() => setSaveTemplateLoading(false));
    } else {
      const title = saveAsNewTitle.trim();
      if (!title) {
        alert("새 템플릿 제목을 입력하세요.");
        return;
      }
      setSaveTemplateLoading(true);
      fetch("/api/company/estimate-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, title, note }),
      })
        .then((res) => {
          if (res.ok) {
            alert("새 템플릿으로 저장되었습니다.");
            setSaveTemplateModalOpen(false);
          } else {
            res.json().then((d) => alert((d as { error?: string }).error || "저장 실패"));
          }
        })
        .catch(() => alert("저장 중 오류가 발생했습니다."))
        .finally(() => setSaveTemplateLoading(false));
    }
  };

  /** 엑셀 저장: 3번 형식 - 공정명 그룹 헤더 행 + No 1,2,3 항목 행, 테두리·연한 회색 배경 */
  const exportToExcel = async () => {
    try {
      const ExcelJS = await import("exceljs");
      const orderMap = new Map(processOrder.map((name, idx) => [name, idx]));
      const sortedIndices = items
        .map((_, i) => i)
        .sort((a, b) => {
          const pa = items[a].processGroup ?? "";
          const pb = items[b].processGroup ?? "";
          const ia = orderMap.get(pa) ?? processOrder.length;
          const ib = orderMap.get(pb) ?? processOrder.length;
          if (ia !== ib) return ia - ib;
          return a - b;
        });
      const groups: { name: string; indices: number[] }[] = [];
      let currentName = "";
      let currentIndices: number[] = [];
      sortedIndices.forEach((idx) => {
        const name = items[idx].processGroup ?? "";
        if (name !== currentName) {
          if (currentIndices.length > 0) groups.push({ name: currentName, indices: currentIndices });
          currentName = name;
          currentIndices = [idx];
        } else {
          currentIndices.push(idx);
        }
      });
      if (currentIndices.length > 0) groups.push({ name: currentName, indices: currentIndices });

      const ROW_TYPE_COL = 7; // H열(0-based): 행구분. 수량 열 없이 저장
      const data: (string | number)[][] = [
        ["고객명", customerName || "", "", "", "", "", "", ""],
        ["연락처", contact || "", "", "", "", "", "", ""],
        ["주소", address || "", "", "", "", "", "", ""],
        ["제목", title || "", "", "", "", "", "", ""],
        ["견적일자", estimateDate || "", "", "", "", "", "", ""],
        ["특이사항", note || "", "", "", "", "", "", ""],
        ["", "", "", "", "", "", "", ""],
        ["no", "품목", "규격", "단위", "재료비단가", "노무비단가", "비고", "행구분"],
      ];
      groups.forEach((grp) => {
        const displayName = grp.name.startsWith("\u200B") ? "" : grp.name;
        data.push([displayName, "#", "", "", "", "", "", "공정"]);
        grp.indices.forEach((origIdx, subNo) => {
          const it = items[origIdx];
          data.push([
            subNo + 1,
            it.category ?? "",
            it.spec ?? "",
            it.unit ?? "",
            Number(it.materialUnitPrice ?? 0) || 0,
            Number(it.laborUnitPrice ?? 0) || 0,
            it.note ?? "",
            "",
          ]);
        });
      });

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("견적서", { views: [{ rightToLeft: false }] });
      data.forEach((row) => {
        const padded = row.length >= 8 ? row : [...row, ...Array(8 - row.length).fill("")];
        ws.addRow(padded);
      });

      const thinBorder = {
        top: { style: "thin" as const },
        left: { style: "thin" as const },
        bottom: { style: "thin" as const },
        right: { style: "thin" as const },
      };
      const grayFill = {
        type: "pattern" as const,
        pattern: "solid" as const,
        fgColor: { argb: "FFD9D9D9" },
        bgColor: { argb: "FFD9D9D9" },
      };
      const lightSkyBlueFill = {
        type: "pattern" as const,
        pattern: "solid" as const,
        fgColor: { argb: "FFD6EAF8" },
        bgColor: { argb: "FFD6EAF8" },
      };
      ws.eachRow((row, rowNumber) => {
        const rowIndex = rowNumber - 1;
        const isHeaderRow = rowNumber === 8;
        const isProcessNameRow =
          rowNumber > 8 &&
          rowIndex < data.length &&
          data[rowIndex] &&
          (String(data[rowIndex][ROW_TYPE_COL] ?? "").trim() === "공정" ||
            (String(data[rowIndex][0] ?? "").trim() !== "" &&
              [1, 2, 3, 4, 5, 6].every((c) => !String(data[rowIndex][c] ?? "").trim())));
        const hasBorder = rowNumber >= 8 && !isProcessNameRow;
        row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
          if (colNumber <= 8) {
            if (hasBorder) cell.border = thinBorder;
            if (isHeaderRow) cell.fill = grayFill;
            else if (isProcessNameRow) cell.fill = lightSkyBlueFill;
            if (isProcessNameRow && colNumber === 1) cell.font = { bold: true };
          }
        });
      });

      const fileName = `견적서_${title || "제목없음"}_${estimateDate || new Date().toISOString().slice(0, 10)}.xlsx`;
      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error(e);
      alert("엑셀 저장 중 오류가 발생했습니다.");
    }
  };

  /** 엑셀 불러오기: 파일 선택 후 견적 폼에 반영 */
  const handleExcelFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const XLSX = await import("xlsx");
        const data = ev.target?.result;
        if (!data) return;
        const wb = XLSX.read(data, { type: "binary" });
        if (!wb.SheetNames?.length) {
          alert("엑셀에 시트가 없습니다.");
          return;
        }
        // "품목" 또는 "no" 헤더가 있는 시트 우선 사용 (여러 시트일 때)
        let ws = wb.Sheets[wb.SheetNames[0]];
        let sheetName = wb.SheetNames[0];
        for (const name of wb.SheetNames) {
          const s = wb.Sheets[name];
          const preview = XLSX.utils.sheet_to_json<string[]>(s, { header: 1, defval: "", range: 0 }) as (string | number)[][];
          for (let r = 0; r < Math.min(15, preview.length); r++) {
            const a = String(preview[r]?.[0] ?? "").trim().toLowerCase();
            const b = String(preview[r]?.[1] ?? "").trim();
            const c = String(preview[r]?.[2] ?? "").trim();
            if (a === "no" || (b === "품목" && c === "규격")) {
              ws = s;
              sheetName = name;
              break;
            }
          }
        }
        const rawRows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: "" }) as (string | number)[][];
        if (rawRows.length < 2) {
          alert("엑셀에 데이터가 없습니다. 견적서 엑셀 저장으로 내보낸 파일을 사용해 주세요.");
          return;
        }
        // 행마다 최소 9열로 채워서 빈 셀 접근 시 undefined 방지 (구 형식은 수량+행구분으로 9열)
        const rows = rawRows.map((row) => {
          const arr = Array.isArray(row) ? [...row] : [];
          while (arr.length < 9) arr.push("");
          return arr;
        });
        const get = (r: number, col: number) => String(rows[r]?.[col] ?? "").trim();
        /** 엑셀 셀 값을 숫자로 (쉼표·공백 제거 후 파싱, 수량·단가 0 누락 방지) */
        const parseNum = (v: unknown): number => {
          if (v == null || v === "") return 0;
          const s = String(v).replace(/,/g, "").replace(/\s/g, "").trim();
          const n = Number(s);
          return Number.isFinite(n) ? n : 0;
        };
        // 헤더 행 찾기: "no" 또는 "품목"/"규격" 있는 행. 없으면 8행(0-based 7) 가정
        let headerRow = 7;
        for (let r = 0; r < Math.min(20, rows.length); r++) {
          const c0 = get(r, 0).toLowerCase();
          if (c0 === "no" || (get(r, 1) === "품목" && get(r, 2) === "규격")) {
            headerRow = r;
            break;
          }
        }
        const dataStart = headerRow + 1;
        if (dataStart >= rows.length) {
          alert("엑셀에서 항목 행을 찾지 못했습니다. 1행에 no/품목/규격 헤더가 있는지 확인해 주세요.");
          return;
        }
        // 수량 열 유무: 헤더 4열이 "수량"이면 구 형식, 아니면 신 형식(수량 열 없음)
        const hasQtyCol = get(headerRow, 4) === "수량";
        const colMat = hasQtyCol ? 5 : 4;
        const colLabor = hasQtyCol ? 6 : 5;
        const colNote = hasQtyCol ? 7 : 6;
        const colRowType = hasQtyCol ? 8 : 7;
        if (headerRow >= 6) {
          setCustomerName(get(0, 1));
          setContact(get(1, 1));
          setAddress(get(2, 1));
          setTitle(get(3, 1));
          setEstimateDate(get(4, 1) || "");
          setNote(get(5, 1));
        }
        const processOrderSeen: string[] = [];
        const newItems: EstimateItem[] = [];
        let currentProcess = "";
        const headerRowMatch = (r: number) =>
          get(r, 0).toLowerCase() === "no" || (get(r, 1) === "품목" && get(r, 2) === "규격");
        for (let r = dataStart; r < rows.length; r++) {
          const row = rows[r];
          if (!row || row.length < 8) continue;
          if (headerRowMatch(r)) continue;
          const a = get(r, 0);
          const b = get(r, 1);
          const c = get(r, 2);
          const d = get(r, 3);
          const h = get(r, colNote);
          const rowType = get(r, colRowType);
          const qty = hasQtyCol ? (() => {
            const raw = rows[r]?.[4];
            if (raw == null || String(raw).trim() === "") return "";
            const s = String(raw).replace(/,/g, "").replace(/\s/g, "").trim();
            if (s === "") return "";
            const n = Number(s);
            return Number.isFinite(n) ? n : "";
          })() : "";
          const mat = parseNum(rows[r]?.[colMat]);
          const labor = parseNum(rows[r]?.[colLabor]);
          // 공정명 행: I열 "공정" / B열 "#"이면서 A열이 공정명(숫자 아님) / 또는 A열만 글자이고 B·C·D 비어있고 숫자 아님
          const noItemCols = !b && !c && !d;
          const aIsNumber = /^\d+$/.test(a);
          const isProcessNameRow = rowType === "공정" || (b === "#" && !aIsNumber) || (!!a && noItemCols && !aIsNumber);
          if (isProcessNameRow) {
            currentProcess = b === "#" ? (a || currentProcess) : a;
            if (currentProcess && !processOrderSeen.includes(currentProcess)) processOrderSeen.push(currentProcess);
            continue;
          }
          // A열 숫자 + B열 "#" 행은 공정 표시가 아닌 잘못된 행으로 간주하고 무시
          if (b === "#" && aIsNumber) continue;
          if (!currentProcess && !a && !b && !c) continue;
          const processGroup = currentProcess || (newItems.length ? newItems[newItems.length - 1].processGroup ?? "" : "");
          if (!processOrderSeen.includes(processGroup)) processOrderSeen.push(processGroup);
          newItems.push({
            processGroup,
            category: b,
            spec: c,
            unit: d || "식",
            qty,
            materialUnitPrice: mat,
            laborUnitPrice: labor,
            note: h,
          });
        }
        if (newItems.length > 0) {
          setItems(newItems);
          setProcessOrder(
            processOrderSeen.length > 0
              ? processOrderSeen
              : [...new Set(newItems.map((i) => i.processGroup ?? "").filter((x): x is string => x !== ""))]
          );
        } else {
          alert("엑셀에서 항목을 찾지 못했습니다. no/품목/규격 헤더 다음 행부터 공정명(한 행) 또는 품목·규격·단위·수량이 있는 행이 있어야 합니다.");
        }
      } catch (err) {
        console.error(err);
        alert("엑셀 파일을 읽는 중 오류가 발생했습니다.");
      }
    };
    reader.readAsBinaryString(file);
  };

  const removeRow = (idx: number) => {
    if (items.length <= 1) return;
    const group = items[idx]?.processGroup ?? "";
    const groupRemains = items.some((it, i) => i !== idx && (it.processGroup ?? "") === group);
    setItems((prev) => prev.filter((_, i) => i !== idx));
    if (!groupRemains) {
      setProcessOrder((prev) => prev.filter((name) => name !== group));
      setCollapsedSections((prev) => {
        if (!(group in prev)) return prev;
        const next = { ...prev };
        delete next[group];
        return next;
      });
    }
  };
  const updateItem = (idx: number, field: keyof EstimateItem, value: string | number) => {
    setItems((prev) => {
      const next = [...prev];
      (next[idx] as Record<string, unknown>)[field] = value;
      if (field === "qty" || field === "materialUnitPrice" || field === "laborUnitPrice") {
        const v = (next[idx] as Record<string, unknown>)[field];
        const keepDraft = isNumericDraftString(v);
        if (field === "qty") next[idx].qty = normalizeNumericField(v, keepDraft);
        if (field === "materialUnitPrice") next[idx].materialUnitPrice = normalizeNumericField(v, keepDraft);
        if (field === "laborUnitPrice") next[idx].laborUnitPrice = normalizeNumericField(v, keepDraft);
      }
      return next;
    });
  };

  /** 같은 공정의 모든 항목 processGroup 일괄 변경 (섹션 제목 수정 시) */
  const updateProcessGroupForIndices = (indices: number[], newName: string) => {
    setItems((prev) => {
      const next = [...prev];
      indices.forEach((i) => {
        next[i] = { ...next[i], processGroup: newName };
      });
      return next;
    });
  };

  /** 수량 빈칸만 제외 (0·음수·양수는 합계·미리보기 포함) */
  const subtotal = items.reduce((sum, it) => (hasQtyValue(it.qty) ? sum + amount(it) : sum), 0);
  const overheadRate = normalizeEstimatePercent(overheadPercent, 5) / 100;
  const profitRate = normalizeEstimatePercent(profitPercent, 10) / 100;
  const overheadAmount = Math.floor(subtotal * overheadRate);
  const profitAmount = Math.floor(subtotal * profitRate);
  const total = subtotal + overheadAmount + profitAmount;

  /** 방향키로 입력 칸 이동 (견적서 작성 시 적기 편하게). 테이블 안에서는 위/아래는 같은 열 다음·이전 행으로 이동 */
  const handleEstimateFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    // 한글 조합 중에는 방향키/Enter 처리하지 않음
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const target = e.target as HTMLElement;
    if (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA") return;
    const form = estimateFormRef.current;
    if (!form) return;

    const row = target.getAttribute("data-estimate-row");
    const col = target.getAttribute("data-estimate-col");
    if (row != null && col != null) {
      const gridRows = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-estimate-row][data-estimate-col]");
      const byRow = new Map<number, Map<number, HTMLInputElement | HTMLTextAreaElement>>();
      gridRows.forEach((el) => {
        if (el.offsetParent == null || (el as HTMLInputElement).disabled) return;
        const r = parseInt(el.getAttribute("data-estimate-row") ?? "", 10);
        const c = parseInt(el.getAttribute("data-estimate-col") ?? "", 10);
        if (Number.isNaN(r) || Number.isNaN(c)) return;
        if (!byRow.has(r)) byRow.set(r, new Map());
        byRow.get(r)!.set(c, el);
      });
      const sortedRows = Array.from(byRow.keys()).sort((a, b) => a - b);
      const ri = sortedRows.indexOf(parseInt(row, 10));
      const ci = parseInt(col, 10);
      if (ri !== -1 && e.key === "ArrowDown") {
        e.preventDefault();
        const nextRow = sortedRows[ri + 1];
        if (nextRow != null) byRow.get(nextRow)?.get(ci)?.focus();
      } else if (ri !== -1 && e.key === "ArrowUp") {
        e.preventDefault();
        const prevRow = sortedRows[ri - 1];
        if (prevRow != null) byRow.get(prevRow)?.get(ci)?.focus();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const rowMap = byRow.get(parseInt(row, 10));
        if (rowMap) {
          const nextCol = Array.from(rowMap.keys()).sort((a, b) => a - b).find((k) => k > ci);
          if (nextCol != null) rowMap.get(nextCol)?.focus();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const rowMap = byRow.get(parseInt(row, 10));
        if (rowMap) {
          const prevCol = Array.from(rowMap.keys()).sort((a, b) => b - a).find((k) => k < ci);
          if (prevCol != null) rowMap.get(prevCol)?.focus();
        }
      }
      return;
    }

    const focusables = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input:not([type="hidden"]):not([type="file"]), textarea'
    );
    const visible = Array.from(focusables).filter(
      (el) => el.offsetParent != null && !(el as HTMLInputElement).disabled
    );
    const idx = visible.indexOf(document.activeElement as HTMLInputElement);
    if (idx === -1) return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      visible[idx + 1]?.focus();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      visible[idx - 1]?.focus();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await persistEstimate({ silent: false });
    if (ok) markClean();
  };

  const persistEstimate = useCallback(
    async (opts: { silent: boolean }) => {
      setSaving(true);
      try {
        const payload = {
          consultationId:
            estimate?.consultationId ??
            consultationPreFill?.consultationId ??
            (typeof window !== "undefined"
              ? new URLSearchParams(window.location.search).get("consultationId")
              : null),
          customerName: customerName.trim(),
          contact: contact.trim(),
          address: address.trim(),
          title: title.trim(),
          estimateDate: estimateDate || undefined,
          note: note.trim(),
          picName: consultationPic.trim() || undefined,
          processOrder: processOrder.length > 0 ? processOrder : undefined,
          overheadPercent: normalizeEstimatePercent(overheadPercent, 5),
          profitPercent: normalizeEstimatePercent(profitPercent, 10),
          items: items.map((it) => ({
            processGroup: it.processGroup ?? "",
            category: it.category,
            spec: it.spec,
            unit: it.unit,
            qty: serializeQty(it.qty),
            materialUnitPrice: Number(it.materialUnitPrice ?? 0) || 0,
            laborUnitPrice: Number(it.laborUnitPrice ?? 0) || 0,
            note: it.note,
            textColor: normalizeItemTextColor(it.textColor),
          })),
        };
        const url = isEdit ? `/api/estimates/${estimate.id}` : "/api/estimates";
        const method = isEdit ? "PATCH" : "POST";
        const res = await fetch(url, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (!opts.silent) alert(data.error || "저장에 실패했습니다.");
          return false;
        }
        if (!opts.silent) {
          alert(isEdit ? "수정되었습니다." : "저장되었습니다.");
          onSave();
        }
        // 자동저장은 폼을 닫지 않고 DB만 반영
        return true;
      } catch {
        if (!opts.silent) alert("저장 중 오류가 발생했습니다.");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [
      estimate,
      consultationPreFill,
      customerName,
      contact,
      address,
      title,
      estimateDate,
      note,
      consultationPic,
      processOrder,
      overheadPercent,
      profitPercent,
      items,
      isEdit,
      onSave,
    ]
  );

  const { markDirty, markClean, autoSaveLabel } = useAutoSave({
    enabled: isEdit,
    saving,
    onSave: () => persistEstimate({ silent: true }),
  });

  /** 공정과 그 안의 항목을 함께 삭제. 마지막 공정이면 빈 항목 한 줄만 남긴다. */
  const removeProcess = (processName: string) => {
    const label = processName.startsWith("\u200B") ? "새 공정" : processName.trim() || "이름 없는 공정";
    if (!window.confirm(`「${label}」 공정을 삭제할까요?\n이 공정의 항목도 함께 삭제됩니다.`)) return;
    setItems((prev) => {
      const next = prev.filter((it) => (it.processGroup ?? "") !== processName);
      return next.length > 0 ? next : [{ ...emptyItem }];
    });
    setProcessOrder((prev) => prev.filter((name) => name !== processName));
    setCollapsedSections((prev) => {
      if (!(processName in prev)) return prev;
      const next = { ...prev };
      delete next[processName];
      return next;
    });
    markDirty();
  };

  const moveEstimateItem = useCallback(
    (fromIndex: number, toTargetIndex: number, insertBefore: boolean) => {
      setItems((prev) => {
        const next = reorderEstimateItems(prev, processOrder, fromIndex, toTargetIndex, insertBefore);
        if (next === prev) return prev;
        return next;
      });
      markDirty();
    },
    [processOrder, markDirty]
  );

  const handleEstimateItemDrop = useCallback(
    (e: React.DragEvent, targetIndex: number) => {
      const raw = e.dataTransfer.getData(ESTIMATE_ITEM_DND_MIME);
      if (!raw) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        const p = JSON.parse(raw) as { index: number };
        const tr = (e.currentTarget as HTMLElement).closest("tr");
        if (!tr) return;
        const rect = tr.getBoundingClientRect();
        const insertBefore = e.clientY < rect.top + rect.height / 2;
        moveEstimateItem(p.index, targetIndex, insertBefore);
      } catch {
        /* ignore */
      } finally {
        setDraggingItemIndex(null);
        setDragOverItem(null);
      }
    },
    [moveEstimateItem]
  );

  return (
    <>
    <form
      ref={estimateFormRef}
      onSubmit={handleSubmit}
      onKeyDown={handleEstimateFormKeyDown}
      onInput={() => markDirty()}
      onChange={() => markDirty()}
      className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 shadow-sm"
    >
      {isCopy ? (
        <div className="mb-4 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
          견적 복사본입니다. 항목·단가는 그대로 채워져 있으며, 저장하면 같은 현장의 <strong>새 견적</strong>(추가)으로 등록됩니다.
        </div>
      ) : null}
      <div className="mb-6 grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <label className="block text-sm font-medium text-gray-700">
              프로젝트 제목
              <span className="ml-1 font-normal text-gray-400">(상담·견적~정산 공통)</span>
            </label>
            {isEdit && onCreateAdditional ? (
              <button
                type="button"
                onClick={() =>
                  onCreateAdditional({
                    customerName: customerName.trim(),
                    contact: contact.trim(),
                    address: address.trim(),
                    consultationId: estimate?.consultationId,
                    pic: consultationPic || undefined,
                    titleSuggestion: (estimate?.consultationTitle || title || "").trim() || undefined,
                    additional: true,
                  })
                }
                className="rounded border border-blue-300 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
              >
                + 추가 견적서 작성
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {showAdditionalMark ? (
              <span className="shrink-0 rounded bg-sky-100 px-2 py-2 text-sm font-semibold text-sky-800">(추가)</span>
            ) : null}
            <input
              type="text"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="예: OO아파트 31평 전체 리모델링"
            />
          </div>
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">고객명</label>
          <input
            type="text"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            value={customerName}
            onChange={(e) => setCustomerName(e.target.value)}
            placeholder="고객명"
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">연락처</label>
          <input
            type="text"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            placeholder="연락처"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="mb-1 block text-sm font-medium text-gray-700">주소</label>
          <input
            type="text"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="주소"
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">견적일자</label>
          <input
            type="date"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            value={estimateDate}
            onChange={(e) => setEstimateDate(e.target.value)}
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">담당자</label>
          <select
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
            value={consultationPic}
            onChange={(e) => setConsultationPic(e.target.value)}
          >
            <option value="">선택 안 함</option>
            {picList.map((p) => (
              <option key={p.id} value={p.name}>
                {p.name}
                {p.phone ? ` (${p.phone})` : ""}
              </option>
            ))}
          </select>
          {picList.length === 0 && (
            <p className="mt-0.5 text-xs text-amber-600">관리 → 담당자 설정에서 담당자를 등록하면 선택할 수 있습니다.</p>
          )}
        </div>
        <div className="sm:col-span-2">
<label className="mb-1 block text-sm font-medium text-gray-700">특이사항 (비고)</label>
            <textarea
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm min-h-[80px]"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="인쇄·미리보기 *특이사항에 표시됩니다. 여러 줄 입력 가능."
          />
        </div>
      </div>

      <div className="mb-4 rounded-lg border border-gray-200 bg-gray-50/50 p-4">
        <p className="mb-3 text-sm font-medium text-gray-800">공과잡비 · 이윤 (%)</p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 max-w-md">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">공과잡비 %</label>
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              value={overheadPercent}
              placeholder="5"
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === "") {
                  setOverheadPercent(5);
                  return;
                }
                const v = parseInt(raw, 10);
                if (!Number.isNaN(v)) setOverheadPercent(Math.min(100, Math.max(0, v)));
              }}
              onBlur={(e) => {
                const v = parseInt(e.target.value, 10);
                if (e.target.value === "" || Number.isNaN(v)) setOverheadPercent(5);
              }}
            />
            <p className="mt-0.5 text-xs text-gray-500">기본 5%</p>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">이윤 %</label>
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              value={profitPercent}
              placeholder="10"
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === "") {
                  setProfitPercent(10);
                  return;
                }
                const v = parseInt(raw, 10);
                if (!Number.isNaN(v)) setProfitPercent(Math.min(100, Math.max(0, v)));
              }}
              onBlur={(e) => {
                const v = parseInt(e.target.value, 10);
                if (e.target.value === "" || Number.isNaN(v)) setProfitPercent(10);
              }}
            />
            <p className="mt-0.5 text-xs text-gray-500">기본 10%</p>
          </div>
        </div>
      </div>

      <div className="mb-4 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-gray-800">견적 항목</h3>
          <p className="mt-1 text-xs text-gray-500">
            항목 왼쪽 ⋮⋮ 를 끌어서 같은 공정 안·다른 공정으로 순서를 바꿀 수 있습니다.
          </p>
          <p className="mt-1 text-xs font-semibold text-amber-700">
            ※도면보관함 불러오기는 스마트현장관리 앱설치필수
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={addNewSection} className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 active:bg-gray-100">
              + 공정 추가
            </button>
            <button type="button" onClick={() => setProcessOrderModalOpen(true)} className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 active:bg-gray-100">
              공정 순서 변경
            </button>
            {processGroupNames.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedSections((prev) => {
                      const next = { ...prev };
                      processGroupNames.forEach((name) => (next[name] = true));
                      return next;
                    })
                  }
                  className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 active:bg-gray-100"
                >
                  전체접기
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedSections((prev) => {
                      const next = { ...prev };
                      processGroupNames.forEach((name) => (next[name] = false));
                      return next;
                    })
                  }
                  className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 active:bg-gray-100"
                >
                  전체 펼치기
                </button>
              </>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <div className="flex flex-wrap gap-2 justify-end">
            <button
              type="button"
              onClick={openSmartFieldModal}
              className="min-h-[44px] rounded-lg border border-emerald-600 bg-white px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 active:bg-emerald-100"
            >
              도면보관함 불러오기
            </button>
            <button
              type="button"
              onClick={openCustomTemplateModal}
              className="min-h-[44px] rounded-lg border border-blue-600 bg-white px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 active:bg-blue-100"
            >
              템플릿 불러오기
            </button>
            <button
              type="button"
              onClick={openSaveTemplateModal}
              className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-3 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 active:bg-gray-100"
            >
              템플릿으로 저장
            </button>
          </div>
          <div className="flex flex-wrap gap-2 justify-end">
            <button type="button" onClick={exportToExcel} className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 active:bg-gray-100">
              엑셀 저장
            </button>
            <button type="button" onClick={() => excelInputRef.current?.click()} className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 active:bg-gray-100">
              엑셀 불러오기
            </button>
          </div>
        </div>
      </div>

      {/* 도면에서 불러온 참조값 표 (항목에 넣지 않고 참고용) */}
      {drawingReference && (
        <div className="mb-4 rounded-lg border border-gray-200 bg-gray-50 p-3">
          <p className="mb-2 text-xs font-semibold text-gray-600">도면 참조값</p>
          <div className="overflow-x-auto">
            <table className="w-full max-w-2xl border-collapse text-sm">
              <tbody className="divide-y divide-gray-200">
                {drawingReference.roomAreas && drawingReference.roomAreas.length > 0 && (
                  <>
                    {drawingReference.roomAreas.filter((r) => !(r.name || "").includes("거실")).length > 0 && (
                      <tr>
                        <td className="py-1 pr-4 font-medium text-gray-700">방</td>
                        <td className="py-1 text-gray-800">
                          {drawingReference.roomAreas.filter((r) => !(r.name || "").includes("거실")).length}개
                        </td>
                      </tr>
                    )}
                    {drawingReference.roomAreas.filter((r) => (r.name || "").includes("거실")).length > 0 && (
                      <tr>
                        <td className="py-1 pr-4 font-medium text-gray-700">거실</td>
                        <td className="py-1 text-gray-800">
                          {drawingReference.roomAreas.filter((r) => (r.name || "").includes("거실")).length}개
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className="py-1 pr-4 font-medium text-gray-700">방면적</td>
                      <td className="py-1 text-gray-800">
                        {drawingReference.roomAreas.map((r) => `${r.name || "방"} ${r.area}m²`).join(", ")}
                      </td>
                    </tr>
                  </>
                )}
                {drawingReference.doorCount != null && drawingReference.doorCount > 0 && (
                  <tr>
                    <td className="py-1 pr-4 font-medium text-gray-700">문</td>
                    <td className="py-1 text-gray-800">{drawingReference.doorCount}개</td>
                  </tr>
                )}
                {drawingReference.totalArea != null && drawingReference.totalArea > 0 && (
                  <tr>
                    <td className="py-1 pr-4 font-medium text-gray-700">전체면적</td>
                    <td className="py-1 text-gray-800">{drawingReference.totalArea}m²</td>
                  </tr>
                )}
                {drawingReference.dimensions && (
                  <tr>
                    <td className="py-1 pr-4 font-medium text-gray-700">비고</td>
                    <td className="py-1 text-gray-800">{drawingReference.dimensions}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            onClick={() => setDrawingReference(null)}
            className="mt-2 text-xs text-gray-500 underline hover:text-gray-700"
          >
            참조값 지우기
          </button>
        </div>
      )}

      {smartFieldModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" role="dialog" aria-modal="true">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-hidden rounded-xl bg-white shadow-xl">
            <div className="border-b border-gray-200 bg-gray-50 px-4 py-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-800">도면보관함 불러오기</h3>
              <button type="button" onClick={() => setSmartFieldModalOpen(false)} className="text-gray-500 hover:text-gray-700">✕</button>
            </div>
            <div className="p-4">
              {smartFieldLoading ? (
                <p className="text-center text-sm text-gray-500 py-8">목록을 불러오는 중...</p>
              ) : !smartFieldList ? (
                <div className="text-center py-8">
                  <p className="text-sm text-gray-500 mb-3">도면 API URL이 설정되지 않았습니다.</p>
                  <p className="text-xs text-gray-400">관리 페이지에서 도면보관함 API URL을 먼저 설정해 주세요.</p>
                </div>
              ) : smartFieldList.length === 0 ? (
                <p className="text-center text-sm text-gray-500 py-8">저장된 도면이 없습니다.</p>
              ) : (
                <div className="overflow-auto max-h-[60vh] rounded-lg border border-gray-200">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-gray-100 sticky top-0">
                      <tr>
                        <th className="p-2">현장명</th>
                        <th className="p-2">저장시각</th>
                        <th className="p-2">요약</th>
                        <th className="w-20 p-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {smartFieldList.map((row, idx) => (
                        <tr key={idx} className="border-t border-gray-100 hover:bg-gray-50">
                          <td className="p-2">{row.siteName ?? row.현장명 ?? "-"}</td>
                          <td className="p-2 text-gray-600">{row.savedAt ?? row.저장시각 ?? "-"}</td>
                          <td className="p-2 text-gray-600 truncate max-w-[120px]" title={row.summary ?? row.요약 ?? ""}>{row.summary ?? row.요약 ?? "-"}</td>
                          <td className="p-2">
                            <button type="button" onClick={() => selectDrawing(row)} className="rounded bg-emerald-600 px-2 py-1 text-xs font-medium text-white hover:bg-emerald-700">선택</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <div className="estimate-edit-table-wrap overflow-x-auto -mx-4 sm:-mx-6 md:mx-0 px-4 sm:px-6 md:px-0">
        <table className="estimate-edit-table w-full min-w-[920px] md:min-w-[1040px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-700">
              <th className="p-2 w-16 whitespace-nowrap" title="끌어서 항목 순서 변경">No</th>
              <th className="p-2 whitespace-nowrap">품목</th>
              <th className="p-2 whitespace-nowrap">규격</th>
              <th className="p-2 w-24 whitespace-nowrap text-center">단위</th>
              <th className="p-2 w-28 min-w-[5.5rem] whitespace-nowrap text-center">수량</th>
              <th className="p-2 w-28 whitespace-nowrap">재료비단가</th>
              <th className="p-2 w-28 whitespace-nowrap">재료비금액</th>
              <th className="p-2 w-28 whitespace-nowrap">노무비단가</th>
              <th className="p-2 w-28 whitespace-nowrap">노무비금액</th>
              <th className="p-2 w-28 whitespace-nowrap">금액</th>
              <th className="p-2 w-28 whitespace-nowrap">합산금액</th>
              <th className="p-2 whitespace-nowrap">비고</th>
              <th className="w-14 p-2 text-center whitespace-nowrap" title="항목 글자색">색</th>
              <th className="w-10 p-2" />
            </tr>
          </thead>
          <tbody>
            {(() => {
              const orderMap = new Map(processOrder.map((name, idx) => [name, idx]));
              const sortedIndices = items
                .map((_, i) => i)
                .sort((a, b) => {
                  const pa = items[a].processGroup ?? "";
                  const pb = items[b].processGroup ?? "";
                  const ia = orderMap.get(pa) ?? processOrder.length;
                  const ib = orderMap.get(pb) ?? processOrder.length;
                  if (ia !== ib) return ia - ib;
                  return a - b;
                });
              const groups: { name: string; indices: number[] }[] = [];
              let currentName = "";
              let currentIndices: number[] = [];
              sortedIndices.forEach((idx) => {
                const name = items[idx].processGroup ?? "";
                if (name !== currentName) {
                  if (currentIndices.length > 0) groups.push({ name: currentName, indices: currentIndices });
                  currentName = name;
                  currentIndices = [idx];
                } else {
                  currentIndices.push(idx);
                }
              });
              if (currentIndices.length > 0) groups.push({ name: currentName, indices: currentIndices });

              const rows: React.ReactNode[] = [];
              const toggleSection = (name: string) => {
                setCollapsedSections((prev) => ({ ...prev, [name]: !prev[name] }));
              };
              let dataRowIndex = 0;
              let runningTotal = 0;
              groups.forEach((grp) => {
                const visibleIndices = grp.indices;
                if (visibleIndices.length === 0) return;
                let groupMat = 0;
                let groupLabor = 0;
                visibleIndices.forEach((idx) => {
                  groupMat += materialAmount(items[idx]);
                  groupLabor += laborAmount(items[idx]);
                });
                const groupTotal = groupMat + groupLabor;
                runningTotal += groupTotal;
                const isNewSection = /^\u200B/.test(grp.name);
                const isCollapsed = collapsedSections[grp.name] === true;
                const displayName = isNewSection ? "" : grp.name;
                rows.push(
                  <tr key={`h-${grp.indices[0]}`} className="border-b border-gray-200 bg-gray-100">
                    <td className="p-2 align-top">
                      <button
                        type="button"
                        onClick={() => toggleSection(grp.name)}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-gray-300 bg-white text-gray-600 hover:bg-gray-50"
                        title={isCollapsed ? "펼치기" : "접기"}
                        aria-label={isCollapsed ? "펼치기" : "접기"}
                      >
                        <span className="select-none text-sm">{isCollapsed ? "▶" : "▼"}</span>
                      </button>
                    </td>
                    <td colSpan={2} className="p-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          className="max-w-xs flex-1 rounded border border-gray-300 bg-white px-2 py-1.5 font-semibold text-gray-800 min-w-0"
                          value={displayName}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateProcessGroupForIndices(grp.indices, v);
                            setProcessOrder((prev) => prev.map((p) => (p === grp.name ? v : p)));
                          }}
                          placeholder="가설철거, 목공사 등 (숫자 가능)"
                        />
                        {isCollapsed && (
                          <span className="text-sm text-gray-500">({visibleIndices.length}개 항목)</span>
                        )}
                        {!isCollapsed && (
                          <button
                            type="button"
                            onClick={() => addRowToProcess(grp.name, grp.indices)}
                            className="rounded border border-blue-500 bg-white px-3 py-1.5 text-sm font-medium text-blue-600 hover:bg-blue-50"
                          >
                            + 항목 추가
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => removeProcess(grp.name)}
                          className="rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50"
                        >
                          공정 삭제
                        </button>
                      </div>
                    </td>
                    <td className="p-2" />
                    <td className="p-2" />
                    <td className="p-2 text-right text-gray-500">-</td>
                    <td className="p-2 text-right tabular-nums font-semibold text-gray-800">{formatNumber(groupMat)}</td>
                    <td className="p-2 text-right text-gray-500">-</td>
                    <td className="p-2 text-right tabular-nums font-semibold text-gray-800">{formatNumber(groupLabor)}</td>
                    <td className="p-2 text-right tabular-nums font-semibold text-gray-800">{formatNumber(groupTotal)}</td>
                    <td className="p-2 text-right tabular-nums font-semibold text-gray-900">{formatNumber(runningTotal)}</td>
                    <td className="p-2" />
                    <td className="p-2" />
                    <td className="p-2" />
                  </tr>
                );
                if (isCollapsed) return;
                visibleIndices.forEach((origIdx, subNo) => {
                  const item = items[origIdx];
                  const noLabel = `${subNo + 1}.`;
                  const currentDataRow = dataRowIndex++;
                  const isDragging = draggingItemIndex === origIdx;
                  const isDragOver = dragOverItem?.index === origIdx;
                  const rowColor = itemTextColorHex(item.textColor);
                  const rowTextStyle = { color: rowColor } as React.CSSProperties;
                  rows.push(
                    <tr
                      key={`item-${origIdx}`}
                      className={`border-b border-gray-100 ${isDragging ? "opacity-50" : ""} ${
                        isDragOver
                          ? dragOverItem?.before
                            ? "border-t-2 border-t-blue-500"
                            : "border-b-2 border-b-blue-500"
                          : ""
                      }`}
                      style={rowTextStyle}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes(ESTIMATE_ITEM_DND_MIME)) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          const before = e.clientY < rect.top + rect.height / 2;
                          setDragOverItem({ index: origIdx, before });
                        }
                      }}
                      onDrop={(e) => handleEstimateItemDrop(e, origIdx)}
                      onDragEnter={(e) => {
                        if (e.dataTransfer.types.includes(ESTIMATE_ITEM_DND_MIME)) {
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          const before = e.clientY < rect.top + rect.height / 2;
                          setDragOverItem({ index: origIdx, before });
                        }
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                          setDragOverItem((prev) => (prev?.index === origIdx ? null : prev));
                        }
                      }}
                    >
                      <td className="p-2 font-mono" style={rowTextStyle}>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData(
                                ESTIMATE_ITEM_DND_MIME,
                                JSON.stringify({ index: origIdx })
                              );
                              e.dataTransfer.effectAllowed = "move";
                              setDraggingItemIndex(origIdx);
                            }}
                            onDragEnd={() => {
                              setDraggingItemIndex(null);
                              setDragOverItem(null);
                            }}
                            className="inline-flex cursor-grab rounded p-0.5 text-gray-400 hover:bg-gray-200 hover:text-gray-700 active:cursor-grabbing"
                            title="끌어서 항목 순서 변경"
                            aria-label="항목 순서 변경"
                          >
                            <GripVertical className="h-4 w-4" />
                          </button>
                          <span>{noLabel}</span>
                        </div>
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          data-estimate-row={currentDataRow}
                          data-estimate-item-index={origIdx}
                          data-estimate-col={0}
                          lang="ko"
                          className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                          style={rowTextStyle}
                          value={composition?.key === `item-${origIdx}-category` ? composition.value : (item.category ?? "")}
                          onCompositionStart={() => setComposition({ key: `item-${origIdx}-category`, value: item.category ?? "" })}
                          onCompositionEnd={(e) => {
                            updateItem(origIdx, "category", e.currentTarget.value);
                            setComposition(null);
                          }}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (composition?.key === `item-${origIdx}-category`) {
                              if (/^[\x00-\x7F]*$/.test(v)) {
                                updateItem(origIdx, "category", v);
                                setComposition(null);
                              } else setComposition((c) => (c ? { ...c, value: v } : null));
                            } else updateItem(origIdx, "category", v);
                          }}
                          placeholder="도배, 바닥 등"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          data-estimate-row={currentDataRow}
                          data-estimate-col={1}
                          lang="ko"
                          className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                          style={rowTextStyle}
                          value={composition?.key === `item-${origIdx}-spec` ? composition.value : (item.spec ?? "")}
                          onCompositionStart={() => setComposition({ key: `item-${origIdx}-spec`, value: item.spec ?? "" })}
                          onCompositionEnd={(e) => {
                            updateItem(origIdx, "spec", e.currentTarget.value);
                            setComposition(null);
                          }}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (composition?.key === `item-${origIdx}-spec`) {
                              if (/^[\x00-\x7F]*$/.test(v)) {
                                updateItem(origIdx, "spec", v);
                                setComposition(null);
                              } else setComposition((c) => (c ? { ...c, value: v } : null));
                            } else updateItem(origIdx, "spec", v);
                          }}
                          placeholder="규격"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          data-estimate-row={currentDataRow}
                          data-estimate-col={2}
                          lang="ko"
                          className="w-full min-w-[56px] rounded border border-gray-300 px-2 py-1 text-center text-sm"
                          style={rowTextStyle}
                          value={composition?.key === `item-${origIdx}-unit` ? composition.value : (item.unit ?? "")}
                          onCompositionStart={() => setComposition({ key: `item-${origIdx}-unit`, value: item.unit ?? "" })}
                          onCompositionEnd={(e) => {
                            updateItem(origIdx, "unit", e.currentTarget.value);
                            setComposition(null);
                          }}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (composition?.key === `item-${origIdx}-unit`) {
                              if (/^[\x00-\x7F]*$/.test(v)) {
                                updateItem(origIdx, "unit", v);
                                setComposition(null);
                              } else setComposition((c) => (c ? { ...c, value: v } : null));
                            } else updateItem(origIdx, "unit", v);
                          }}
                          placeholder="식, m²"
                        />
                      </td>
                      <td className="p-2 min-w-[5.5rem]">
                        <input
                          type="text"
                          data-estimate-row={currentDataRow}
                          data-estimate-col={3}
                          inputMode="decimal"
                          autoComplete="off"
                          className="w-full min-w-[4.5rem] rounded border border-gray-300 px-2 py-1 text-sm text-center tabular-nums"
                          style={rowTextStyle}
                          value={displayNumericField(item.qty, true)}
                          onCompositionEnd={(e) => {
                            const raw = sanitizeSignedDecimal(e.currentTarget.value);
                            updateItem(origIdx, "qty", raw === "" ? "" : raw);
                          }}
                          onChange={(e) => {
                            const raw = sanitizeSignedDecimal(e.target.value);
                            updateItem(origIdx, "qty", raw === "" ? "" : raw);
                          }}
                          placeholder="수량"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          data-estimate-row={currentDataRow}
                          data-estimate-col={4}
                          inputMode="decimal"
                          autoComplete="off"
                          className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                          style={rowTextStyle}
                          value={displayNumericField(item.materialUnitPrice)}
                          onCompositionEnd={(e) => {
                            const raw = sanitizeSignedDecimal(e.currentTarget.value);
                            updateItem(origIdx, "materialUnitPrice", raw === "" ? "" : raw);
                          }}
                          onChange={(e) => {
                            const raw = sanitizeSignedDecimal(e.target.value);
                            updateItem(origIdx, "materialUnitPrice", raw === "" ? "" : raw);
                          }}
                          placeholder="숫자 (음수·소수)"
                        />
                      </td>
                      <td className="p-2 text-right font-medium" style={rowTextStyle}>{formatNumber(materialAmount(item))}</td>
                      <td className="p-2">
                        <input
                          type="text"
                          data-estimate-row={currentDataRow}
                          data-estimate-col={5}
                          inputMode="decimal"
                          autoComplete="off"
                          className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                          style={rowTextStyle}
                          value={displayNumericField(item.laborUnitPrice)}
                          onCompositionEnd={(e) => {
                            const raw = sanitizeSignedDecimal(e.currentTarget.value);
                            updateItem(origIdx, "laborUnitPrice", raw === "" ? "" : raw);
                          }}
                          onChange={(e) => {
                            const raw = sanitizeSignedDecimal(e.target.value);
                            updateItem(origIdx, "laborUnitPrice", raw === "" ? "" : raw);
                          }}
                          placeholder="숫자 (음수·소수)"
                        />
                      </td>
                      <td className="p-2 text-right font-medium" style={rowTextStyle}>{formatNumber(laborAmount(item))}</td>
                      <td className="p-2 text-right font-medium" style={rowTextStyle}>{formatNumber(amount(item))}</td>
                      <td className="p-2" />
                      <td className="p-2">
                        <input
                          type="text"
                          data-estimate-row={currentDataRow}
                          data-estimate-col={6}
                          lang="ko"
                          className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                          style={rowTextStyle}
                          value={composition?.key === `item-${origIdx}-note` ? composition.value : (item.note ?? "")}
                          onCompositionStart={() => setComposition({ key: `item-${origIdx}-note`, value: item.note ?? "" })}
                          onCompositionEnd={(e) => {
                            updateItem(origIdx, "note", e.currentTarget.value);
                            setComposition(null);
                          }}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (composition?.key === `item-${origIdx}-note`) {
                              if (/^[\x00-\x7F]*$/.test(v)) {
                                updateItem(origIdx, "note", v);
                                setComposition(null);
                              } else setComposition((c) => (c ? { ...c, value: v } : null));
                            } else updateItem(origIdx, "note", v);
                          }}
                          placeholder="비고"
                        />
                      </td>
                      <td className="p-2">
                        <div className="flex items-center justify-center gap-1" title="항목 글자색">
                          {ESTIMATE_ITEM_TEXT_COLORS.map((opt) => {
                            const selected = normalizeItemTextColor(item.textColor) === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => updateItem(origIdx, "textColor", opt.value)}
                                className={`h-4 w-4 rounded-full border ${selected ? "ring-2 ring-offset-1 ring-gray-500 border-gray-700" : "border-gray-300"}`}
                                style={{ backgroundColor: opt.hex }}
                                aria-label={`${opt.label} 글자색`}
                                title={opt.label}
                              />
                            );
                          })}
                        </div>
                      </td>
                      <td className="p-2">
                        <button
                          type="button"
                          onClick={() => {
                            removeRow(origIdx);
                            markDirty();
                          }}
                          className="text-red-500 hover:underline disabled:opacity-40"
                          disabled={items.length <= 1}
                        >
                          삭제
                        </button>
                      </td>
                    </tr>
                  );
                });
                rows.push(
                  <tr key={`sub-${grp.indices[0]}`} className="border-b border-gray-200 bg-gray-50 font-medium">
                    <td className="p-2" />
                    <td className="p-2 text-gray-800" colSpan={4}>
                      소 계
                    </td>
                    <td className="p-2" />
                    <td className="p-2 text-right">{formatNumber(groupMat)}</td>
                    <td className="p-2" />
                    <td className="p-2 text-right">{formatNumber(groupLabor)}</td>
                    <td className="p-2 text-right">{formatNumber(groupTotal)}</td>
                    <td className="p-2" />
                    <td className="p-2" colSpan={3} />
                  </tr>
                );
              });
              return rows;
            })()}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-gray-200 pt-4">
        <div className="w-full text-sm text-gray-600 sm:w-auto">
          소계: <strong>{formatNumber(subtotal)}</strong>원 · 이윤: <strong>{formatNumber(profitAmount)}</strong>원 · 공과잡비: <strong>{formatNumber(overheadAmount)}</strong>원 · 합계: <strong>{formatNumber(total)}</strong>원
        </div>
      </div>
      <input ref={excelInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleExcelFile} />
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={() => setPreviewOpen(true)} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 active:bg-gray-100">
          견적서 미리보기
        </button>
        <button type="button" onClick={() => { setPreviewOpen(true); setTimeout(printEstimate, 400); }} className="min-h-[44px] rounded-lg border border-gray-400 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 active:bg-gray-100">
          견적서 출력 / PDF 저장
        </button>
        <button type="button" onClick={onCancel} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 active:bg-gray-100">
          취소
        </button>
        <AutoSaveStatus label={autoSaveLabel} />
        <button type="submit" disabled={saving} className="min-h-[44px] rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 active:bg-blue-800 disabled:opacity-60">
          {saving ? "저장 중..." : "저장"}
        </button>
      </div>
    </form>

    {/* 견적서 미리보기 모달 (인쇄 시 이 영역만 출력) */}
    {previewOpen && (
      <div className="estimate-preview-modal fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4" role="dialog" aria-modal="true">
        <div className="estimate-preview-modal-inner flex max-h-[90vh] max-h-[90dvh] w-full max-w-4xl flex-col rounded-xl bg-white shadow-xl my-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-3 py-3 sm:px-4">
            <h3 className="text-sm font-semibold text-gray-800">견적서 미리보기</h3>
            <div className="flex flex-wrap items-center gap-2 no-print">
              <button type="button" onClick={printEstimate} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 active:bg-gray-100">
                인쇄 (PDF로 저장 가능)
              </button>
              <button type="button" onClick={() => setPreviewOpen(false)} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 active:bg-gray-100">
                닫기
              </button>
              <span className="text-xs text-gray-500">인쇄 시 색상: &quot;배경 그래픽&quot; 켜기. 여백이 두 번 들어가면 <strong>설정 더보기 → 여백 → 없음</strong>으로 선택하세요. (미리보기 여백만 적용됩니다.)</span>
            </div>
          </div>
          <div className="estimate-preview-print-wrap flex-1 min-h-0 overflow-auto p-4 flex justify-center" id="estimate-preview-print" ref={previewPrintRef}>
            <div className="mx-auto max-w-3xl w-full min-w-0 shrink-0 text-sm estimate-preview-body">
              {(() => {
                const orderMap = new Map(processOrder.map((name, idx) => [name, idx]));
                const sortedIndices = items
                  .map((_, i) => i)
                  .sort((a, b) => {
                    const pa = items[a].processGroup ?? "";
                    const pb = items[b].processGroup ?? "";
                    const ia = orderMap.get(pa) ?? processOrder.length;
                    const ib = orderMap.get(pb) ?? processOrder.length;
                    if (ia !== ib) return ia - ib;
                    return a - b;
                  });
                const groups: { name: string; indices: number[] }[] = [];
                let currentName = "";
                let currentIndices: number[] = [];
                sortedIndices.forEach((idx) => {
                  const name = items[idx].processGroup ?? "";
                  if (name !== currentName) {
                    if (currentIndices.length > 0) groups.push({ name: currentName, indices: currentIndices });
                    currentName = name;
                    currentIndices = [idx];
                  } else {
                    currentIndices.push(idx);
                  }
                });
                if (currentIndices.length > 0) groups.push({ name: currentName, indices: currentIndices });
                const processRows: { name: string; amount: number }[] = [];
                groups.forEach((grp) => {
                  const visibleIndices = grp.indices.filter((i) => hasQtyValue(items[i].qty));
                  if (visibleIndices.length === 0) return;
                  const displayName = grp.name.startsWith("\u200B") ? "" : grp.name;
                  if (!displayName) return;
                  let groupTotal = 0;
                  visibleIndices.forEach((idx) => { groupTotal += amount(items[idx]); });
                  processRows.push({ name: displayName, amount: groupTotal });
                });
                const mainSubtotal = processRows.reduce((s, r) => s + r.amount, 0);
                const overheadRate = normalizeEstimatePercent(overheadPercent, 5) / 100;
                const profitRate = normalizeEstimatePercent(profitPercent, 10) / 100;
                const overhead = Math.floor(mainSubtotal * overheadRate);
                const profit = Math.floor(mainSubtotal * profitRate);
                const adjustedAmount = Math.floor((mainSubtotal + overhead + profit) / 10000) * 10000;
                const vatIncluded = Math.floor((adjustedAmount * 1.1) / 10000) * 10000;
                return (
                  <>
                    {/* 1번: 상단 - 견적서 제목 + 공사/회사/고객 정보 */}
                    <div className="estimate-preview-format2">
                      <div className="mb-3 bg-gray-200 py-2 text-center text-base font-bold text-gray-800">견 적 서</div>
                      <div className="mb-3 flex flex-wrap justify-between gap-x-8 gap-y-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-gray-800">공 사 명 : {labeledProjectTitle}</p>
                          <p className="text-gray-800">공 사 금 액: (VAT 별도) ₩{formatNumber(adjustedAmount)}</p>
                          <p className="text-gray-800">견 적 일 시: {formatDateYMD(estimateDate)}</p>
                        </div>
                        <div className="min-w-0 flex-1 space-y-1 text-right">
                          <p className="text-gray-800">회 사 명: {companyName || "-"}</p>
                          <p className="text-gray-800">담당자 전화번호: {picList.find((p) => p.name === consultationPic)?.phone || "-"}</p>
                          <p className="text-gray-800">담 당 자: {consultationPic || "-"}</p>
                        </div>
                      </div>
                      <div className="mb-3 border-t border-gray-200 pt-3 space-y-1 text-gray-700">
                        <p>고객명 : {customerName || "-"}</p>
                        <p>고객전화번호 : {contact || "-"}</p>
                        <p>주소: {address || "-"}</p>
                      </div>
                    </div>

                    {/* 2번: 메인 견적 - 공정별 요약표 + 소계/공과잡비/이윤/조정계/VAT/특이사항 */}
                    <table className="estimate-preview-table estimate-preview-summary-table w-full border-collapse border border-gray-300 text-xs mb-2 table-fixed">
                      <colgroup>
                        <col style={{ width: "7%" }} />
                        <col style={{ width: "30%" }} />
                        <col style={{ width: "7%" }} />
                        <col style={{ width: "7%" }} />
                        <col style={{ width: "30%" }} />
                        <col style={{ width: "19%" }} />
                      </colgroup>
                      <thead>
                        <tr className="bg-gray-100">
                          <th className="border border-gray-300 p-1.5 text-center">순번</th>
                          <th className="border border-gray-300 p-1.5 text-center">품목</th>
                          <th className="border border-gray-300 p-1.5 text-center">단위</th>
                          <th className="border border-gray-300 p-1.5 text-center">수량</th>
                          <th className="border border-gray-300 p-1.5 text-right">금액</th>
                          <th className="border border-gray-300 p-1.5 text-center">비고</th>
                        </tr>
                      </thead>
                      <tbody>
                        {processRows.map((row, i) => (
                          <tr key={i}>
                            <td className="border border-gray-300 p-1.5 text-center">{i + 1}</td>
                            <td className="border border-gray-300 p-1.5">{row.name}</td>
                            <td className="border border-gray-300 p-1.5 text-center">식</td>
                            <td className="border border-gray-300 p-1.5 text-center">1</td>
                            <td className="border border-gray-300 p-1.5 text-right tabular-nums whitespace-nowrap">{formatNumber(row.amount)}</td>
                            <td className="border border-gray-300 p-1.5" />
                          </tr>
                        ))}
                        <tr>
                          <td className="border border-gray-300 p-1.5 text-center"></td>
                          <td className="border border-gray-300 p-1.5 text-center text-gray-800">소     계</td>
                          <td className="border border-gray-300 p-1.5"></td>
                          <td className="border border-gray-300 p-1.5"></td>
                          <td className="border border-gray-300 p-1.5 text-right tabular-nums text-gray-800 whitespace-nowrap">{formatNumber(mainSubtotal)}</td>
                          <td className="border border-gray-300 p-1.5" />
                        </tr>
                        <tr>
                          <td className="border border-gray-300 p-1.5 text-center"></td>
                          <td className="border border-gray-300 p-1.5 text-center text-gray-800">공과잡비</td>
                          <td className="border border-gray-300 p-1.5 text-center">%</td>
                          <td className="border border-gray-300 p-1.5 text-center">{normalizeEstimatePercent(overheadPercent, 5)}</td>
                          <td className="border border-gray-300 p-1.5 text-right tabular-nums text-gray-800 whitespace-nowrap">{formatNumber(overhead)}</td>
                          <td className="border border-gray-300 p-1.5" />
                        </tr>
                        <tr>
                          <td className="border border-gray-300 p-1.5 text-center"></td>
                          <td className="border border-gray-300 p-1.5 text-center text-gray-800">이     윤</td>
                          <td className="border border-gray-300 p-1.5 text-center">%</td>
                          <td className="border border-gray-300 p-1.5 text-center">{normalizeEstimatePercent(profitPercent, 10)}</td>
                          <td className="border border-gray-300 p-1.5 text-right tabular-nums text-gray-800 whitespace-nowrap">{formatNumber(profit)}</td>
                          <td className="border border-gray-300 p-1.5" />
                        </tr>
                      </tbody>
                    </table>
                    <div className="border-t border-gray-300 mt-2 pt-2 space-y-1">
                      <div className="flex justify-between items-center bg-amber-100 py-1.5 px-2 rounded">
                        <span className="font-bold text-gray-800">공사금액 조정계</span>
                        <span className="font-bold text-gray-800">{formatNumber(adjustedAmount)} (단위절삭)</span>
                      </div>
                      <div className="flex justify-between items-center bg-sky-100 py-1.5 px-2 rounded">
                        <span className="font-bold text-gray-800">VAT 포함금액</span>
                        <span className="font-bold text-gray-800">{formatNumber(vatIncluded)} (단위절삭)</span>
                      </div>
                    </div>
                    <EstimatePreviewSpecialNotes note={note} />

                    {/* 2페이지부터: 세부견적 (항목별 상세 테이블) */}
                    <div className="mt-8 break-before-page" style={{ pageBreakBefore: "always" }}>
                      <p className="text-base font-bold text-gray-900 mb-2">세부견적</p>
                      <table className="estimate-preview-table w-full border-collapse border border-gray-300 text-xs">
                        <thead>
                          <tr className="bg-gray-100">
                            <th className="border border-gray-300 p-1.5 text-left">No</th>
                            <th className="border border-gray-300 p-1.5 text-left estimate-preview-item-col">품목</th>
                            <th className="border border-gray-300 p-1.5 text-left">규격</th>
                            <th className="border border-gray-300 p-1.5 text-left">단위</th>
                            <th className="border border-gray-300 p-1.5 text-right">수량</th>
                            <th className="border border-gray-300 p-1.5 text-right">재료비 단가</th>
                            <th className="border border-gray-300 p-1.5 text-right">재료비 금액</th>
                            <th className="border border-gray-300 p-1.5 text-right">노무비 단가</th>
                            <th className="border border-gray-300 p-1.5 text-right">노무비 금액</th>
                            <th className="border border-gray-300 p-1.5 text-right">금액</th>
                          </tr>
                        </thead>
                        <tbody>
                          {groups.map((grp) => {
                            const visibleIndices = grp.indices.filter((i) => hasQtyValue(items[i].qty));
                            if (visibleIndices.length === 0) return null;
                            const displayName = grp.name.startsWith("\u200B") ? "" : grp.name;
                            let groupMat = 0;
                            let groupLabor = 0;
                            visibleIndices.forEach((idx) => {
                              groupMat += materialAmount(items[idx]);
                              groupLabor += laborAmount(items[idx]);
                            });
                            const groupTotal = groupMat + groupLabor;
                            const rows: React.ReactNode[] = [];
                            if (displayName) {
                              rows.push(
                                <tr key={`dh-${grp.indices[0]}`} className="bg-gray-100 font-semibold">
                                  <td colSpan={10} className="border border-gray-300 p-1.5">{displayName}</td>
                                </tr>
                              );
                            }
                            visibleIndices.forEach((origIdx, subNo) => {
                              const item = items[origIdx];
                              const previewColor = itemTextColorHex(item.textColor);
                              const previewStyle = { color: previewColor } as React.CSSProperties;
                              rows.push(
                                <tr key={origIdx} style={previewStyle}>
                                  <td className="border border-gray-300 p-1.5">{subNo + 1}</td>
                                  <td className="border border-gray-300 p-1.5 estimate-preview-item-col">{item.category ?? ""}</td>
                                  <td className="border border-gray-300 p-1.5">{item.spec ?? ""}</td>
                                  <td className="border border-gray-300 p-1.5">{item.unit ?? ""}</td>
                                  <td className="border border-gray-300 p-1.5 text-right">{item.qty ?? ""}</td>
                                  <td className="border border-gray-300 p-1.5 text-right">{formatNumber(Number(item.materialUnitPrice ?? 0) || 0)}</td>
                                  <td className="border border-gray-300 p-1.5 text-right">{formatNumber(materialAmount(item))}</td>
                                  <td className="border border-gray-300 p-1.5 text-right">{formatNumber(Number(item.laborUnitPrice ?? 0) || 0)}</td>
                                  <td className="border border-gray-300 p-1.5 text-right">{formatNumber(laborAmount(item))}</td>
                                  <td className="border border-gray-300 p-1.5 text-right">{formatNumber(amount(item))}</td>
                                </tr>
                              );
                            });
                            rows.push(
                              <tr key={`dsub-${grp.indices[0]}`} className="bg-gray-50 font-semibold">
                                <td className="border border-gray-300 p-1.5" />
                                <td className="border border-gray-300 p-1.5" colSpan={4}>소 계</td>
                                <td className="border border-gray-300 p-1.5" />
                                <td className="border border-gray-300 p-1.5 text-right">{formatNumber(groupMat)}</td>
                                <td className="border border-gray-300 p-1.5" />
                                <td className="border border-gray-300 p-1.5 text-right">{formatNumber(groupLabor)}</td>
                                <td className="border border-gray-300 p-1.5 text-right">{formatNumber(groupTotal)}</td>
                              </tr>
                            );
                            return <React.Fragment key={grp.indices[0]}>{rows}</React.Fragment>;
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      </div>
    )}

    {processOrderModalOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" role="dialog" aria-modal="true">
        <div className="w-full max-w-md rounded-xl bg-white shadow-xl">
          <div className="border-b border-gray-200 px-4 py-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-gray-800">공정 순서 변경</h3>
            <button type="button" onClick={() => setProcessOrderModalOpen(false)} className="text-gray-500 hover:text-gray-700">✕</button>
          </div>
          <div className="p-4">
            <p className="text-sm text-gray-600 mb-3">아래 목록에서 위/아래 버튼으로 표시 순서를 바꾼 뒤 적용을 눌러주세요.</p>
            <ul className="space-y-2">
              {processOrder.map((name, idx) => (
                <li key={name} className="flex items-center justify-between rounded border border-gray-200 bg-gray-50 px-3 py-2">
                  <span className="text-sm font-medium text-gray-800 truncate flex-1">
                    {name.startsWith("\u200B") ? "(새 공정)" : name || "(이름 없음)"}
                  </span>
                  <div className="flex items-center gap-1 ml-2">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => {
                        const next = [...processOrder];
                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                        setProcessOrder(next);
                      }}
                      className="rounded border border-gray-300 bg-white px-2 py-1 text-xs disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={idx === processOrder.length - 1}
                      onClick={() => {
                        const next = [...processOrder];
                        [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                        setProcessOrder(next);
                      }}
                      className="rounded border border-gray-300 bg-white px-2 py-1 text-xs disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      ↓
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setProcessOrderModalOpen(false)} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50">
                취소
              </button>
              <button type="button" onClick={() => setProcessOrderModalOpen(false)} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">
                적용
              </button>
            </div>
          </div>
        </div>
      </div>
    )}

    {/* 템플릿 불러오기 모달 */}
    {customTemplateModalOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" role="dialog" aria-modal="true">
        <div className="w-full max-w-md rounded-xl bg-white shadow-xl">
          <div className="border-b border-gray-200 px-4 py-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-gray-800">템플릿 불러오기</h3>
            <button type="button" onClick={() => setCustomTemplateModalOpen(false)} className="text-gray-500 hover:text-gray-700">✕</button>
          </div>
          <div className="p-4">
            <p className="text-sm text-gray-600 mb-3">기본 템플릿(전체 공용) 또는 우리 회사 템플릿을 선택하면 현재 항목이 바뀝니다.</p>
            {customTemplateLoading ? (
              <p className="text-sm text-gray-500 py-4">불러오는 중...</p>
            ) : defaultTemplateList.length === 0 && customTemplateList.length === 0 ? (
              <p className="text-sm text-gray-500 py-4">저장된 템플릿이 없습니다. 관리 → 견적서 관리에서 커스텀 제목을 저장하거나, 마스터 관리에서 기본 템플릿을 등록해 주세요.</p>
            ) : (
              <div className="space-y-4">
                {defaultTemplateList.length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-medium text-gray-500">기본 템플릿 (전체 공용)</p>
                    <ul className="space-y-2">
                      {defaultTemplateList.map((t) => (
                        <li key={`default-${t.id}`}>
                          <button
                            type="button"
                            onClick={() => loadCustomTemplate(t)}
                            className="w-full rounded-lg border border-gray-200 bg-blue-50/50 px-3 py-2.5 text-left text-sm font-medium text-gray-800 hover:bg-blue-100"
                          >
                            {t.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {customTemplateList.length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-medium text-gray-500">우리 회사 템플릿</p>
                    <ul className="space-y-2">
                      {customTemplateList.map((t) => (
                        <li key={t.id}>
                          <button
                            type="button"
                            onClick={() => loadCustomTemplate(t)}
                            className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 text-left text-sm font-medium text-gray-800 hover:bg-gray-100"
                          >
                            {t.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    )}

    {/* 템플릿으로 저장 모달 */}
    {saveTemplateModalOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" role="dialog" aria-modal="true">
        <div className="w-full max-w-md rounded-xl bg-white shadow-xl">
          <div className="border-b border-gray-200 px-4 py-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-gray-800">템플릿으로 저장</h3>
            <button type="button" onClick={() => setSaveTemplateModalOpen(false)} className="text-gray-500 hover:text-gray-700">✕</button>
          </div>
          <div className="p-4">
            <p className="text-sm text-gray-600 mb-3">기존 템플릿을 덮어쓰거나, 새 제목으로 저장할 수 있습니다.</p>
            <div className="space-y-2 mb-4">
              {saveTemplateList.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => { setSaveTemplateTargetId(t.id); setSaveAsNewTitle(""); }}
                  className={`w-full rounded-lg border px-3 py-2 text-left text-sm font-medium ${saveTemplateTargetId === t.id ? "border-blue-500 bg-blue-50 text-blue-800" : "border-gray-200 bg-gray-50 text-gray-800 hover:bg-gray-100"}`}
                >
                  {t.title} (덮어쓰기)
                </button>
              ))}
            </div>
            <div className="mb-3">
              <label className="mb-1 block text-xs font-medium text-gray-600">또는 새 템플릿 제목</label>
              <input
                type="text"
                value={saveAsNewTitle}
                onChange={(e) => { setSaveAsNewTitle(e.target.value); setSaveTemplateTargetId(null); }}
                placeholder="예: 아파트 표준견적"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSaveTemplateModalOpen(false)} className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50">
                취소
              </button>
              <button
                type="button"
                onClick={handleSaveTemplate}
                disabled={saveTemplateLoading || (saveTemplateTargetId == null && !saveAsNewTitle.trim())}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {saveTemplateLoading ? "저장 중..." : "저장"}
              </button>
            </div>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

type Consultation = {
  id: number;
  title?: string;
  customerName?: string;
  contact?: string;
  address?: string;
  pic?: string;
  estimateMeetingAt?: string;
  status?: string;
  isImportant?: boolean;
};

export default function EstimatePage() {
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [formOpen, setFormOpen] = useState<"new" | number | null>(null);
  const [formResetToken, setFormResetToken] = useState(0);
  const [consultationPreFill, setConsultationPreFill] = useState<ConsultationPreFill | null>(null);
  const [consultationModalOpen, setConsultationModalOpen] = useState(false);
  const [consultations, setConsultations] = useState<Consultation[]>([]);
  const [loadingConsultations, setLoadingConsultations] = useState(false);
  /** 상담 선택 모달에서 완료 건 보기: 기본 꺼짐 */
  const [showCompletedInModal, setShowCompletedInModal] = useState(false);
  /** 목록에서 완료 건 보기: 기본 꺼짐 (연결된 상담이 완료/완료및정산인 견적 숨김) */
  const [showCompletedInList, setShowCompletedInList] = useState(false);
  /** 목록 필터용 상담 전체 (상담 진행상태로 견적 필터링) */
  const [consultationsForList, setConsultationsForList] = useState<Consultation[]>([]);

  const load = () => {
    fetch("/api/estimates")
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) setEstimates(data);
      })
      .catch(() => setEstimates([]));
    // 견적 로드 시 상담 제목 동기화가 돌므로, 상담 목록도 다시 받아 제목을 맞춘다
    fetch("/api/consultations")
      .then((res) => res.json())
      .then((list) => setConsultationsForList(Array.isArray(list) ? list : []))
      .catch(() => setConsultationsForList([]));
  };

  useEffect(() => {
    (async () => {
      try {
        await fetch("/api/company/cleanup-orphan-estimates", { method: "POST", credentials: "include" });
      } catch {
        /* ignore */
      }
      load();
    })();
  }, []);

  useEffect(() => {
    fetch("/api/consultations")
      .then((res) => res.json())
      .then((list) => setConsultationsForList(Array.isArray(list) ? list : []))
      .catch(() => setConsultationsForList([]));
  }, []);

  /** 목록에 표시할 견적 (완료 건 보기 꺼짐이면 연결 상담이 완료/완료및정산인 견적 제외) */
  const filteredEstimates = React.useMemo(() => {
    return estimates.filter((est) => {
      if (est.consultationId == null) return false;
      const c = consultationsForList.find((x) => x.id === est.consultationId);
      if (!c) return false;
      if (showCompletedInList) return true;
      const completed = isCompletedConsultationStatus(c.status);
      return !completed;
    });
  }, [estimates, consultationsForList, showCompletedInList]);

  /** 추가 견적 행을 접은 그룹 */
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Record<string, boolean>>({});

  /** 같은 현장(상담ID 우선, 없으면 고객+주소)끼리 묶고, 그룹 순서는 메인 견적 날짜 기준 */
  const groupedEstimates = React.useMemo(() => {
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
          ? (consultationsForList.find((c) => c.id === consultId)?.title ?? "").trim()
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
        aConsultId != null
          ? consultationsForList.find((c) => c.id === aConsultId)?.isImportant
          : false;
      const bImp =
        bConsultId != null
          ? consultationsForList.find((c) => c.id === bConsultId)?.isImportant
          : false;
      const impCmp = compareImportantFirst(aImp, bImp);
      if (impCmp !== 0) return impCmp;
      if (a.mainDate !== b.mainDate) return b.mainDate.localeCompare(a.mainDate);
      return b.mainId - a.mainId;
    });
  }, [filteredEstimates, consultationsForList]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const q = new URLSearchParams(window.location.search);
    const cId = q.get("consultationId");
    if (cId) {
      fetch("/api/consultations")
        .then((res) => res.json())
        .then((list) => {
          const c = Array.isArray(list) ? list.find((x: { id: number }) => String(x.id) === cId) : null;
          if (c) {
            setConsultationPreFill({
              customerName: c.customerName ?? "",
              contact: c.contact ?? "",
              address: c.address ?? "",
              consultationId: c.id,
              pic: (c as { pic?: string }).pic ?? "",
              titleSuggestion: String((c as { title?: string }).title ?? "").trim() || undefined,
            });
            setFormResetToken((v) => v + 1);
            setFormOpen("new");
          }
        })
        .catch(() => {});
    }
  }, []);

  const handleNewEstimateClick = () => {
    setLoadingConsultations(true);
    setConsultationModalOpen(true);
    fetch("/api/consultations")
      .then((res) => res.json())
      .then((list) => {
        if (Array.isArray(list)) {
          // 견적미팅이 체크된 항목만 필터링
          const filtered = list.filter((c: Consultation) => c.estimateMeetingAt);
          setConsultations(filtered);
        }
      })
      .catch(() => setConsultations([]))
      .finally(() => setLoadingConsultations(false));
  };

  const handleSelectConsultation = (c: Consultation) => {
    setConsultationPreFill({
      customerName: c.customerName ?? "",
      contact: c.contact ?? "",
      address: c.address ?? "",
      consultationId: c.id,
      pic: c.pic ?? "",
      titleSuggestion: (c.title ?? "").trim() || undefined,
    });
    setConsultationModalOpen(false);
    setFormResetToken((v) => v + 1);
    setFormOpen("new");
  };

  /** 이미 견적이 연결된 상담 ID 집합 */
  const linkedConsultationIds = React.useMemo(
    () => new Set(estimates.filter((e) => e.consultationId != null).map((e) => e.consultationId!)),
    [estimates]
  );

  /** 모달에 표시할 상담 목록 (이미 견적 연결된 상담 제외, 완료 건 보기 꺼짐이면 완료/완료및정산 제외) */
  const consultationsToShow = React.useMemo(
    () =>
      consultations
        .filter((c) => {
          if (linkedConsultationIds.has(c.id)) return false;
          if (!showCompletedInModal && isCompletedConsultationStatus(c.status)) return false;
          return true;
        })
        .sort((a, b) => {
          const imp = compareImportantFirst(a.isImportant, b.isImportant);
          if (imp !== 0) return imp;
          return b.id - a.id;
        }),
    [consultations, showCompletedInModal, linkedConsultationIds]
  );

  const editingEstimate = formOpen !== null && formOpen !== "new" ? estimates.find((e) => e.id === formOpen) ?? null : null;
  const showForm = formOpen !== null;

  const consultationModal = consultationModalOpen ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[85vh] w-full max-w-3xl overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="border-b border-gray-200 bg-gray-50 px-4 py-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-800">상담 선택 (견적미팅 예정)</h3>
          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-1.5 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={showCompletedInModal}
                onChange={(e) => setShowCompletedInModal(e.target.checked)}
                className="rounded border-gray-300"
              />
              완료 건 보기
            </label>
            <button
              type="button"
              onClick={() => setConsultationModalOpen(false)}
              className="text-gray-500 hover:text-gray-700"
            >
              ✕
            </button>
          </div>
        </div>
        <div className="p-4">
          {loadingConsultations ? (
            <p className="text-center text-sm text-gray-500 py-8">불러오는 중...</p>
          ) : consultationsToShow.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-sm text-gray-500 mb-2">
                {consultations.length === 0
                  ? "견적미팅이 예정된 상담이 없습니다."
                  : "표시할 상담이 없습니다. '완료 건 보기'를 켜 보세요."}
              </p>
              <p className="text-xs text-gray-400">상담 및 미팅관리에서 견적미팅 일시를 먼저 입력해 주세요.</p>
            </div>
          ) : (
            <div className="overflow-auto max-h-[60vh]">
              <table className="w-full text-left text-sm">
                <thead className="bg-gray-100 sticky top-0">
                  <tr>
                    <th className="p-2">프로젝트 제목</th>
                    <th className="p-2">고객명</th>
                    <th className="p-2">연락처</th>
                    <th className="p-2">주소</th>
                    <th className="p-2">견적미팅</th>
                    <th className="w-20 p-2" />
                  </tr>
                </thead>
                <tbody>
                  {consultationsToShow.map((c) => (
                    <tr key={c.id} className="border-t border-gray-100 hover:bg-gray-50">
                      <td className="p-2 font-medium text-gray-800">
                        <div className="max-w-[12rem] truncate" title={(c.title ?? "").trim() || "-"}>
                          {(c.title ?? "").trim() || "-"}
                        </div>
                      </td>
                      <td className="p-2 font-medium">{c.customerName || "-"}</td>
                      <td className="p-2">{c.contact || "-"}</td>
                      <td className="p-2 text-gray-600 truncate max-w-[200px]" title={c.address}>{c.address || "-"}</td>
                      <td className="p-2 text-gray-600">{c.estimateMeetingAt || "-"}</td>
                      <td className="p-2">
                        <button
                          type="button"
                          onClick={() => handleSelectConsultation(c)}
                          className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
                        >
                          선택
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg sm:text-xl font-bold text-gray-900">견적서 작성</h1>
        <button
          type="button"
          onClick={handleNewEstimateClick}
          className="min-h-[44px] rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 active:bg-blue-800"
        >
          신규 견적
        </button>
      </div>

      {/* 상담 선택 모달 */}
      {consultationModal}

      {showForm ? (
        <EstimateForm
          key={`estimate-form-${String(formOpen)}-${formResetToken}`}
          estimate={editingEstimate ?? null}
          isAdditional={
            formOpen === "new"
              ? !!consultationPreFill?.additional
              : groupedEstimates.some((g) => g.items.slice(1).some((item) => item.id === formOpen))
          }
          consultationPreFill={formOpen === "new" ? consultationPreFill : null}
          onCreateAdditional={(prefill) => {
            setConsultationPreFill(prefill);
            setFormResetToken((v) => v + 1);
            setFormOpen("new");
          }}
          onSave={() => {
            setFormOpen(null);
            load();
          }}
          onCancel={() => setFormOpen(null)}
        />
      ) : (
        <>
          <p className="text-sm text-gray-500">저장된 견적 목록입니다. 수정·복사·삭제하거나 신규 견적을 작성할 수 있습니다.</p>
          <div className="flex items-center gap-3 mb-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={showCompletedInList}
                onChange={(e) => setShowCompletedInList(e.target.checked)}
                className="rounded border-gray-300"
              />
              완료 건 보기
            </label>
          </div>
          <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="w-full min-w-[680px] text-left text-sm [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
              <thead className="border-b border-gray-200 bg-gray-50 text-gray-700">
                <tr>
                  <th className="row-actions-sticky w-44 p-2 text-center sm:hidden" aria-label="작업" />
                  <th className="p-2 sm:p-3">프로젝트 제목</th>
                  <th className="p-2 sm:p-3">견적일자</th>
                  <th className="p-2 sm:p-3">고객명</th>
                  <th className="p-2 sm:p-3">연락처</th>
                  <th className="p-2 sm:p-3 text-right">합계</th>
                  <th className="hidden min-w-[11rem] whitespace-nowrap p-2 sm:table-cell sm:p-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredEstimates.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-gray-500">
                      {estimates.length === 0
                        ? "저장된 견적이 없습니다. \"신규 견적\"으로 작성해 보세요."
                        : "표시할 견적이 없습니다. '완료 건 보기'를 켜 보세요."}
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
                          (s, i) =>
                            s +
                            (Number(i.qty) || 0) * (Number(i.materialUnitPrice ?? i.unitPrice ?? 0) || 0) +
                            (Number(i.qty) || 0) * (Number(i.laborUnitPrice ?? 0) || 0),
                          0
                        );
                        const ohRate = normalizeEstimatePercent(est.overheadPercent, 5) / 100;
                        const prRate = normalizeEstimatePercent(est.profitPercent, 10) / 100;
                        const total = subtotal + Math.floor(subtotal * ohRate) + Math.floor(subtotal * prRate);
                        const actions = (
                          <div className="flex shrink-0 flex-nowrap items-center gap-1 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setFormOpen(est.id)}
                              className="rounded px-1.5 py-1 text-blue-600 hover:underline active:bg-blue-50"
                            >
                              수정
                            </button>
                            <span className="text-gray-300" aria-hidden>
                              |
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const projectTitle =
                                  (est.consultationTitle || group.projectTitle || est.title || "").trim() ||
                                  undefined;
                                setConsultationPreFill({
                                  customerName: est.customerName ?? "",
                                  contact: est.contact ?? "",
                                  address: est.address ?? "",
                                  consultationId: est.consultationId,
                                  pic: est.picName ?? "",
                                  titleSuggestion: projectTitle,
                                  additional: true,
                                  copyFrom: {
                                    note: est.note ?? "",
                                    overheadPercent: normalizeEstimatePercent(est.overheadPercent, 5),
                                    profitPercent: normalizeEstimatePercent(est.profitPercent, 10),
                                    processOrder: est.processOrder,
                                    items: (est.items ?? []).map((i) => ({ ...i })),
                                  },
                                });
                                setFormResetToken((v) => v + 1);
                                setFormOpen("new");
                              }}
                              className="rounded px-1.5 py-1 text-sky-700 hover:underline active:bg-sky-50"
                              title="항목·단가까지 복사해 새 견적으로 작성"
                            >
                              복사
                            </button>
                            <span className="text-gray-300" aria-hidden>
                              |
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (!confirm("이 견적을 삭제할까요?")) return;
                                fetch(`/api/estimates/${est.id}`, { method: "DELETE" })
                                  .then((res) => res.ok && load())
                                  .catch(() => alert("삭제 실패"));
                              }}
                              className="rounded px-1.5 py-1 text-red-500 hover:underline active:bg-red-50"
                            >
                              삭제
                            </button>
                          </div>
                        );
                        const isChild = idxInGroup > 0;
                        const projectTitle = group.projectTitle || "-";
                        const shownTitle = estimateListTitle(projectTitle, isChild);
                        return (
                          <tr key={est.id} className={`text-gray-700 hover:bg-gray-50 ${isChild ? "bg-sky-50" : ""}`}>
                            <td className="row-actions-sticky whitespace-nowrap p-2 align-middle sm:hidden">{actions}</td>
                            <td className="p-2 sm:p-3 font-medium">
                              <div className="flex items-center gap-1">
                                {childCount > 0 ? (
                                  isChild ? (
                                    <span className="inline-block w-6 shrink-0" aria-hidden />
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCollapsedGroupKeys((prev) => ({
                                          ...prev,
                                          [group.key]: !prev[group.key],
                                        }))
                                      }
                                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-xs text-gray-500 hover:bg-gray-200"
                                      aria-expanded={!collapsed}
                                      aria-label={collapsed ? "추가 견적 펼치기" : "추가 견적 접기"}
                                    >
                                      {collapsed ? "▶" : "▼"}
                                    </button>
                                  )
                                ) : null}
                                <div className="max-w-[18rem] truncate" title={shownTitle}>
                                  {shownTitle}
                                  {!isChild && collapsed && childCount > 0 ? (
                                    <span className="ml-2 text-xs font-normal text-sky-700">추가 {childCount}건</span>
                                  ) : null}
                                </div>
                              </div>
                            </td>
                            <td className="p-2 sm:p-3">{formatDateYMD(est.estimateDate)}</td>
                            <td className="p-2 sm:p-3">{est.customerName || "-"}</td>
                            <td className="p-2 sm:p-3">{est.contact || "-"}</td>
                            <td className="p-2 sm:p-3 text-right">{formatNumber(total)}원</td>
                            <td className="hidden whitespace-nowrap p-2 align-middle sm:table-cell sm:p-3">{actions}</td>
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
      )}
    </div>
  );
}
