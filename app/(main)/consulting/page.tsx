"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ResizableTh } from "@/components/table/ResizableTh";
import { useResizableTableColumns } from "@/lib/useResizableTableColumns";
import { sortConsultationList, moveConsultationList } from "@/lib/consultation-list-order";
import { useAutoSave } from "@/hooks/useAutoSave";
import { AutoSaveStatus } from "@/components/AutoSaveStatus";

/** 오늘 날짜 00:00 기준 (datetime-local 형식). 오늘·이후만 선택 가능하게 min에 사용 */
function getTodayDatetimeLocal(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}T00:00`;
}

/** 오늘 날짜 (type="date"용 YYYY-MM-DD). 기준날짜/기본값용 */
function getTodayDateLocal(): string {
  return getTodayDatetimeLocal().slice(0, 10);
}

/** date input용 YYYY-MM-DD만 추출 */
function toDateInputValue(value: string | undefined | null): string {
  if (value == null) return "";
  const s = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 인쇄용 일시 표시 */
function formatPrintDateTime(value: string | undefined | null): string {
  if (!value?.trim()) return "-";
  const raw = value.trim();
  const d = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(d.getTime())) return raw;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  if (raw.length <= 10 || (!raw.includes("T") && !raw.includes(":"))) {
    return `${y}.${m}.${day}`;
  }
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${y}.${m}.${day} ${h}:${min}`;
}

function resizeNoteTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.max(120, el.scrollHeight)}px`;
}

type Consultation = {
  id: number;
  /** 프로젝트 제목 (고객이름 위) */
  title?: string;
  customerName: string;
  contact: string;
  email?: string;
  address: string;
  pyung: number;
  status: string;
  pic: string;
  note?: string;
  consultedAt?: string;
  siteMeasurementAt?: string;
  estimateMeetingAt?: string;
  materialMeetingAt?: string;
  contractMeetingAt?: string;
  designMeetingAt?: string;
  constructionStartAt?: string;
  moveInAt?: string;
  scope?: string[];
  budget?: string;
  completionYear?: string;
  date: string;
  consultedDone?: boolean;
  siteMeasurementDone?: boolean;
  estimateMeetingDone?: boolean;
  materialMeetingDone?: boolean;
  contractMeetingDone?: boolean;
  designMeetingDone?: boolean;
  /** 중요 고정 — 상담·견적·일정 등 전체 목록 상단 */
  isImportant?: boolean;
  listOrder?: number | null;
};

/** 시공예산 숫자 → 콤마 포맷 (예: 33000000 → "33,000,000") */
function formatBudgetDisplay(value: string | number | undefined): string {
  const num = typeof value === "string" ? value.replace(/\D/g, "") : String(value ?? "").replace(/\D/g, "");
  if (!num) return "";
  return Number(num).toLocaleString("ko-KR");
}

/** 시공예산 입력(콤마 포함) → 저장용 숫자 문자열 */
function parseBudgetToSave(display: string): string {
  const num = display.replace(/\D/g, "");
  return num;
}

type PicItem = { id: number; name: string };

/** 진행상태 옵션 */
const STATUS_OPTIONS = ["접수", "현장상담실측", "견적서작성", "자재리스트", "계약서작성", "디자인", "계약", "공사진행", "완료및정산", "보류"] as const;

/** 진행상태 단계별 그룹 (칩 UI용) */
const STATUS_GROUPS: { label: string; options: readonly string[] }[] = [
  { label: "접수 ~ 견적", options: ["접수", "현장상담실측", "견적서작성"] },
  { label: "자재 ~ 계약", options: ["자재리스트", "계약서작성", "디자인", "계약"] },
  { label: "종료", options: ["공사진행", "완료및정산", "보류"] },
];

/** 목록 단계 필터 (완료 건 보기 옆 체크란) */
const LIST_STAGE_FILTERS = [
  { id: "receptionEstimate" as const, label: "접수~견적", statuses: ["접수", "현장상담실측", "견적서작성"] },
  { id: "materialContract" as const, label: "자재~계약", statuses: ["자재리스트", "계약서작성", "디자인", "계약"] },
  { id: "construction" as const, label: "공사진행", statuses: ["공사진행"] },
];
type ListStageFilterId = (typeof LIST_STAGE_FILTERS)[number]["id"];

/** 자재리스트 이상이면 접수/현장상담실측/견적서작성 선택 비활성화 */
const STATUS_LOCKED_AFTER = ["자재리스트", "계약서작성", "디자인", "계약", "공사진행", "완료및정산", "보류"] as const;
function isStatusLockedEarly(savedStatus: string): boolean {
  return (STATUS_LOCKED_AFTER as readonly string[]).includes(savedStatus);
}

/** DB 저장값 → 화면 표시용 (구 라벨 호환) */
function normalizeStatusDisplay(status: string | undefined): string {
  if (!status) return "접수";
  const map: Record<string, string> = {
    상담종단: "접수",
    현장실측: "현장상담실측",
    견적미팅: "견적서작성",
    견적완료: "견적서작성",
    자재미팅: "자재리스트",
    "계약서 작성": "계약서작성",
    디자인미팅: "디자인",
    계약완료: "계약",
    취소: "완료및정산",
    "취소/보류": "완료및정산",
    완료: "완료및정산",
  };
  return map[status] || status;
}

/** 목록 등에서 진행상태 표시 */
function displayStatusLabel(status: string | undefined): string {
  if (!status) return "-";
  return status;
}

function DetailModal({
  data,
  editId,
  picList,
  onClose,
  onSaved,
}: {
  data: Consultation;
  editId: number | null;
  /** 관리에서 설정한 담당자 목록 */
  picList: PicItem[];
  onClose: () => void;
  /** 저장 후 목록 갱신. Promise를 반환하면 완료 후 모달을 닫음 */
  onSaved: () => void | Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement | null>(null);
  const siteMeasurementInputRef = useRef<HTMLInputElement | null>(null);
  const estimateMeetingInputRef = useRef<HTMLInputElement | null>(null);
  const materialMeetingInputRef = useRef<HTMLInputElement | null>(null);
  const contractMeetingInputRef = useRef<HTMLInputElement | null>(null);
  const designMeetingInputRef = useRef<HTMLInputElement | null>(null);
  const [statusSelection, setStatusSelection] = useState(normalizeStatusDisplay(data.status) || "접수");
  const defaultScopeItems = [
    "샤시제외", "전체시공", "도배", "바닥", "거실욕실", "안방욕실", "싱크대", "전기조명",
    "중문", "확장", "방수", "신발장", "붙박이장", "화장대", "문교체",
  ];
  const [scopeItems, setScopeItems] = useState<string[]>(() =>
    data.scope?.length
      ? [...new Set([...defaultScopeItems, ...data.scope])]
      : defaultScopeItems
  );
  const [scopeEditOpen, setScopeEditOpen] = useState(false);
  const [scopeNewItem, setScopeNewItem] = useState("");
  const [postcode, setPostcode] = useState(() => {
    if (!data.address?.trim()) return "";
    return data.address.slice(0, 5).replace(/\D/g, "") || "";
  });
  const [roadAddress, setRoadAddress] = useState(() => {
    const rest = data.address?.replace(/^\d+\s*/, "").trim();
    if (!rest) return "";
    const parts = rest.split(/\s+/);
    const last = parts.pop() ?? "";
    return last ? parts.join(" ") || rest : rest;
  });
  const [detailAddress, setDetailAddress] = useState(() => {
    const rest = data.address?.replace(/^\d+\s*/, "").trim();
    if (!rest) return "";
    const parts = rest.split(/\s+/);
    const last = parts.pop() ?? "";
    return last || "";
  });
  const [budgetDisplay, setBudgetDisplay] = useState(() =>
    formatBudgetDisplay(data.budget ?? "33000000")
  );
  const [consultedDone, setConsultedDone] = useState(!!data.consultedDone);
  const [siteMeasurementDone, setSiteMeasurementDone] = useState(!!data.siteMeasurementDone);
  const [estimateMeetingDone, setEstimateMeetingDone] = useState(!!data.estimateMeetingDone);
  const [materialMeetingDone, setMaterialMeetingDone] = useState(!!data.materialMeetingDone);
  const [contractMeetingDone, setContractMeetingDone] = useState(!!data.contractMeetingDone);
  const [designMeetingDone, setDesignMeetingDone] = useState(!!data.designMeetingDone);
  const [saving, setSaving] = useState(false);
  /** 입주·공사시작일은 제어 컴포넌트로 두어 저장/재오픈 시 값이 유지되게 함 */
  const [constructionStartAt, setConstructionStartAt] = useState(() => {
    const fromData = toDateInputValue(data.constructionStartAt);
    return fromData || getTodayDateLocal();
  });
  const [moveInAt, setMoveInAt] = useState(() => {
    const fromData = toDateInputValue(data.moveInAt);
    return fromData || getTodayDateLocal();
  });

  useEffect(() => {
    if (data.consultedDone || data.siteMeasurementDone) {
      setSiteMeasurementDone(true);
      setConsultedDone(true);
    }
  }, [data.consultedDone, data.siteMeasurementDone]);

  const handleSearchAddress = () => {
    if (typeof window === "undefined") return;

    const openPostcode = () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { daum } = window as any;
      if (!daum || !daum.Postcode) return;

      new daum.Postcode({
        oncomplete: (result: {
          zonecode: string;
          roadAddress: string;
          buildingName?: string;
        }) => {
          setPostcode(result.zonecode);
          const road = result.roadAddress || "";
          setRoadAddress(
            result.buildingName ? `${road} ${result.buildingName}` : road
          );
          setDetailAddress("");
          markDirty();
        },
      }).open();
    };

    // 스크립트가 없으면 먼저 로드
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    if (!w.daum || !w.daum.Postcode) {
      const script = document.createElement("script");
      script.src =
        "//t1.daumcdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js";
      script.async = true;
      script.onload = openPostcode;
      document.body.appendChild(script);
    } else {
      openPostcode();
    }
  };

  const buildPayload = () => {
    if (!formRef.current) return null;
    const fd = new FormData(formRef.current);
    const road = roadAddress.trim();
    const detail = detailAddress.trim();
    // 상세주소가 이미 도로명 주소 끝에 있으면 중복으로 붙이지 않음
    const fullRoad = detail && road.endsWith(detail) ? road : [road, detail].filter(Boolean).join(" ");
    const address = `${postcode} ${fullRoad}`.trim();
    const scope = scopeItems.filter((label) => fd.get(`scope_${label}`) === "on");
    const budget = parseBudgetToSave(budgetDisplay);
    const siteConsultValue = siteMeasurementDone
      ? ((siteMeasurementInputRef.current?.value?.trim() || data.siteMeasurementAt || data.consultedAt) ?? undefined)
      : ((fd.get("siteMeasurementAt") as string)?.trim() || undefined);
    return {
      title: ((fd.get("title") as string) ?? data.title ?? "").trim(),
      customerName: (fd.get("customerName") as string) ?? data.customerName,
      contact: (fd.get("contact") as string) ?? data.contact,
      email: (fd.get("email") as string) ?? data.email ?? "",
      address,
      pyung: Number(fd.get("pyung")) || data.pyung,
      status: statusSelection,
      pic: (fd.get("pic") as string) ?? data.pic,
      note: (fd.get("note") as string) ?? "",
      consultedAt: siteConsultValue,
      siteMeasurementAt: siteConsultValue,
      estimateMeetingAt: estimateMeetingDone ? ((estimateMeetingInputRef.current?.value?.trim() || data.estimateMeetingAt) ?? undefined) : ((fd.get("estimateMeetingAt") as string)?.trim() || undefined),
      materialMeetingAt: materialMeetingDone ? ((materialMeetingInputRef.current?.value?.trim() || data.materialMeetingAt) ?? undefined) : ((fd.get("materialMeetingAt") as string)?.trim() || undefined),
      contractMeetingAt: contractMeetingDone ? ((contractMeetingInputRef.current?.value?.trim() || data.contractMeetingAt) ?? undefined) : ((fd.get("contractMeetingAt") as string)?.trim() || undefined),
      designMeetingAt: designMeetingDone ? ((designMeetingInputRef.current?.value?.trim() || data.designMeetingAt) ?? undefined) : ((fd.get("designMeetingAt") as string)?.trim() || undefined),
      // FormData가 아니라 state를 써서 날짜 변경이 항상 PATCH에 포함되게 함
      constructionStartAt: constructionStartAt.trim() || null,
      moveInAt: moveInAt.trim() || null,
      scope,
      budget: budget || undefined,
      completionYear: (fd.get("completionYear") as string)?.trim() || undefined,
      ...(editId !== null && editId > 0
        ? {
            consultedDone: siteMeasurementDone,
            siteMeasurementDone,
            estimateMeetingDone,
            materialMeetingDone,
            contractMeetingDone,
            designMeetingDone,
          }
        : {}),
    };
  };

  const persistConsultation = async (opts: { silent: boolean; closeOnSuccess: boolean }) => {
    const payload = buildPayload();
    if (!payload) return false;
    const isEdit = editId !== null && editId > 0;
    const url = isEdit ? `/api/consultations/${editId}` : "/api/consultations";
    const method = isEdit ? "PATCH" : "POST";
    setSaving(true);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string }).error || "저장 실패");
      if (!opts.silent) {
        alert(isEdit ? "상담이 수정되었습니다." : "상담이 등록되었습니다.");
      }
      const saved = onSaved();
      if (saved && typeof (saved as Promise<unknown>).then === "function") await saved;
      if (opts.closeOnSuccess) onClose();
      return true;
    } catch (e) {
      if (!opts.silent) {
        alert(e instanceof Error ? e.message : "저장 중 오류가 발생했습니다.");
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  const autoSaveEnabled = editId !== null && editId > 0;
  const { markDirty, markClean, autoSaveLabel } = useAutoSave({
    enabled: autoSaveEnabled,
    saving,
    onSave: async () => {
      const ok = await persistConsultation({ silent: true, closeOnSuccess: false });
      return ok;
    },
  });

  const printConsultingDetail = () => {
    const payload = buildPayload();
    if (!payload) return;

    const row = (label: string, value: string) =>
      `<tr><th>${escapeHtml(label)}</th><td>${value || "-"}</td></tr>`;

    const noteText = (payload.note ?? "").trim() || "-";
    const scopeText =
      payload.scope?.length > 0
        ? escapeHtml(payload.scope.join(", "))
        : "-";
    const budgetText = payload.budget
      ? `${Number(payload.budget).toLocaleString("ko-KR")} 원`
      : "-";

    const printRootId = "consulting-detail-print-only";
    document.getElementById(printRootId)?.remove();

    const wrap = document.createElement("div");
    wrap.id = printRootId;
    wrap.className = "consulting-detail-print-only-root";
    wrap.innerHTML = `
      <h1>상담 상세</h1>
      <table class="consulting-detail-print-table">
        <tbody>
          ${row("프로젝트 제목", escapeHtml(payload.title || "-"))}
          ${row("고객이름", escapeHtml(payload.customerName || "-"))}
          ${row("연락처", escapeHtml(payload.contact || "-"))}
          ${row("이메일", escapeHtml(payload.email || "-"))}
          ${row("주소", escapeHtml(payload.address || "-"))}
          ${row("평형", payload.pyung ? `${payload.pyung}평` : "-")}
          ${row("진행상태", escapeHtml(payload.status || "-"))}
          ${row("담당자", escapeHtml(payload.pic || "-"))}
          ${row("시공예산", escapeHtml(budgetText))}
          ${row("시공범위", scopeText)}
          ${row("준공년도", payload.completionYear ? `${escapeHtml(payload.completionYear)}년` : "-")}
          ${row("공사시작일", escapeHtml(formatPrintDateTime(payload.constructionStartAt)))}
          ${row("입주일자", escapeHtml(formatPrintDateTime(payload.moveInAt)))}
          ${row("현장상담실측", escapeHtml(formatPrintDateTime(payload.siteMeasurementAt)))}
          ${row("견적서작성", escapeHtml(formatPrintDateTime(payload.estimateMeetingAt)))}
          ${row("자재리스트", escapeHtml(formatPrintDateTime(payload.materialMeetingAt)))}
          ${row("계약서작성", escapeHtml(formatPrintDateTime(payload.contractMeetingAt)))}
          ${row("디자인", escapeHtml(formatPrintDateTime(payload.designMeetingAt)))}
        </tbody>
      </table>
      <section class="consulting-detail-print-note">
        <h2>요청사항</h2>
        <pre>${escapeHtml(noteText)}</pre>
      </section>
    `;
    document.body.appendChild(wrap);
    document.body.classList.add("consulting-detail-print");

    const prevTitle = document.title;
    const safeName = (payload.title || payload.customerName || "상담상세")
      .trim()
      .replace(/[/\\:*?"<>|]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "상담상세";
    document.title = `상담상세 ${safeName}`;
    window.print();

    const cleanup = () => {
      document.title = prevTitle;
      document.body.classList.remove("consulting-detail-print");
      document.getElementById(printRootId)?.remove();
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    setTimeout(cleanup, 2000);
  };

  const handleAction = (mode: "save" | "estimate") => {
    if (!formRef.current) return;

    if (mode === "save") {
      void persistConsultation({ silent: false, closeOnSuccess: true }).then((ok) => {
        if (ok) markClean();
      });
      return;
    }

    const q = data.id > 0 ? `?consultationId=${data.id}` : "";
    window.location.href = `/estimate${q}`;
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40">
      <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault();
            handleAction("save");
          }}
          onInput={() => markDirty()}
          onChange={() => markDirty()}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // 한글 조합 중 Enter는 저장하지 않음
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            const el = e.target as HTMLElement;
            if (el.tagName === "TEXTAREA") return;
            // 날짜 입력·버튼·체크는 Enter로 저장하지 않음
            if (el instanceof HTMLInputElement) {
              const t = el.type;
              if (
                t === "date" ||
                t === "datetime-local" ||
                t === "checkbox" ||
                t === "radio" ||
                t === "button" ||
                t === "submit"
              ) {
                return;
              }
            }
            e.preventDefault();
            handleAction("save");
          }}
        >
          {/* 상단 제목/닫기 */}
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-gray-900">상담 상세</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={printConsultingDetail}
                className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                인쇄
              </button>
              <button
                type="button"
                onClick={onClose}
                className="h-8 w-8 rounded-full text-gray-500 hover:bg-gray-100"
                aria-label="닫기"
              >
                ✕
              </button>
            </div>
          </div>

        {/* 진행상태 (칩 스타일 + 단계별 그룹) */}
        <section className="mb-5">
          <h3 className="mb-3 text-sm font-semibold text-gray-700">
            진행상태
          </h3>
          <div className="space-y-3">
            {STATUS_GROUPS.map((group) => (
              <div key={group.label}>
                <p className="mb-1.5 text-xs font-medium text-gray-500">
                  {group.label}
                </p>
                <div className="flex flex-wrap gap-2">
                  {group.options.map((label) => {
                    const disabled = ["접수", "현장상담실측", "견적서작성"].includes(label) && isStatusLockedEarly(normalizeStatusDisplay(data.status));
                    const displayLabel = label;
                    const selected = statusSelection === label;
                    return (
                      <label
                        key={label}
                        htmlFor={`status-${label}`}
                        className={`inline-flex cursor-pointer items-center rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${disabled ? "cursor-not-allowed opacity-50" : ""} ${selected ? "bg-blue-600 text-white" : "border border-gray-300 bg-white text-gray-700 hover:border-gray-400 hover:bg-gray-50"}`}
                        onClick={() => {
                          if (disabled) return;
                          setStatusSelection(label);
                          markDirty();
                        }}
                      >
                        <input
                          id={`status-${label}`}
                          type="radio"
                          name="status"
                          value={label}
                          checked={selected}
                          disabled={disabled}
                          onChange={() => !disabled && setStatusSelection(label)}
                          className="sr-only"
                        />
                        {displayLabel}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 자재리스트 날짜 */}
        {(statusSelection === "자재리스트" || data.materialMeetingAt) && (
          <section className="mb-5">
            <p className="mb-2 text-sm font-semibold text-gray-700">자재리스트 날짜</p>
            <div className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm md:flex-row md:items-center md:gap-4">
              <span className="whitespace-nowrap text-gray-700">자재리스트 날짜</span>
              <input
                ref={materialMeetingInputRef}
                name="materialMeetingAt"
                type="datetime-local"
                className={`w-72 max-w-[330px] rounded-lg border border-gray-300 px-3 py-2 text-sm ${materialMeetingDone ? "cursor-not-allowed bg-gray-100 text-gray-500" : "cursor-pointer bg-white"}`}
                defaultValue={data.materialMeetingAt ? data.materialMeetingAt.slice(0, 16) : getTodayDatetimeLocal()}
                disabled={materialMeetingDone}
                onClick={(e) => e.stopPropagation()}
              />
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={materialMeetingDone} onChange={() => setMaterialMeetingDone((v) => !v)} className="rounded border-gray-300" />
                <span className="text-gray-700">완료</span>
              </label>
            </div>
          </section>
        )}

        {/* 견적서작성 날짜 */}
        {(statusSelection === "견적서작성" || data.estimateMeetingAt) && (
          <section className="mb-5">
            <p className="mb-2 text-sm font-semibold text-gray-700">견적서작성 날짜</p>
            <div className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm md:flex-row md:items-center md:gap-4">
              <span className="whitespace-nowrap text-gray-700">견적서작성 날짜</span>
              <input
                ref={estimateMeetingInputRef}
                name="estimateMeetingAt"
                type="datetime-local"
                className={`w-72 max-w-[330px] rounded-lg border border-gray-300 px-3 py-2 text-sm ${estimateMeetingDone ? "cursor-not-allowed bg-gray-100 text-gray-500" : "cursor-pointer bg-white"}`}
                defaultValue={data.estimateMeetingAt ? data.estimateMeetingAt.slice(0, 16) : getTodayDatetimeLocal()}
                disabled={estimateMeetingDone}
                onClick={(e) => e.stopPropagation()}
              />
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={estimateMeetingDone} onChange={() => setEstimateMeetingDone((v) => !v)} className="rounded border-gray-300" />
                <span className="text-gray-700">완료</span>
              </label>
            </div>
          </section>
        )}

        {/* 계약서작성 날짜 */}
        {(statusSelection === "계약서작성" || data.contractMeetingAt) && (
          <section className="mb-5">
            <p className="mb-2 text-sm font-semibold text-gray-700">계약서작성 날짜</p>
            <div className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm md:flex-row md:items-center md:gap-4">
              <span className="whitespace-nowrap text-gray-700">계약서작성 날짜</span>
              <input
                ref={contractMeetingInputRef}
                name="contractMeetingAt"
                type="datetime-local"
                className={`w-72 max-w-[330px] rounded-lg border border-gray-300 px-3 py-2 text-sm ${contractMeetingDone ? "cursor-not-allowed bg-gray-100 text-gray-500" : "cursor-pointer bg-white"}`}
                defaultValue={data.contractMeetingAt ? data.contractMeetingAt.slice(0, 16) : getTodayDatetimeLocal()}
                disabled={contractMeetingDone}
                onClick={(e) => e.stopPropagation()}
              />
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={contractMeetingDone} onChange={() => setContractMeetingDone((v) => !v)} className="rounded border-gray-300" />
                <span className="text-gray-700">완료</span>
              </label>
            </div>
          </section>
        )}

        {/* 디자인 날짜 */}
        {(statusSelection === "디자인" || data.designMeetingAt) && (
          <section className="mb-5">
            <p className="mb-2 text-sm font-semibold text-gray-700">디자인 날짜</p>
            <div className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm md:flex-row md:items-center md:gap-4">
              <span className="whitespace-nowrap text-gray-700">디자인 날짜</span>
              <input
                ref={designMeetingInputRef}
                name="designMeetingAt"
                type="datetime-local"
                className={`w-72 max-w-[330px] rounded-lg border border-gray-300 px-3 py-2 text-sm ${designMeetingDone ? "cursor-not-allowed bg-gray-100 text-gray-500" : "cursor-pointer bg-white"}`}
                defaultValue={data.designMeetingAt ? data.designMeetingAt.slice(0, 16) : getTodayDatetimeLocal()}
                disabled={designMeetingDone}
                onClick={(e) => e.stopPropagation()}
              />
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={designMeetingDone} onChange={() => setDesignMeetingDone((v) => !v)} className="rounded border-gray-300" />
                <span className="text-gray-700">완료</span>
              </label>
            </div>
          </section>
        )}

        {/* 현장상담실측 날짜 */}
        {(statusSelection === "현장상담실측" || data.siteMeasurementAt || data.consultedAt) && (
          <section className="mb-5">
            <p className="mb-2 text-sm font-semibold text-gray-700">현장상담실측</p>
            <div className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm md:flex-row md:items-center md:gap-4">
              <span className="whitespace-nowrap text-gray-700">현장상담실측</span>
              <input
                ref={siteMeasurementInputRef}
                name="siteMeasurementAt"
                type="datetime-local"
                className={`w-72 max-w-[330px] rounded-lg border border-gray-300 px-3 py-2 text-sm ${siteMeasurementDone ? "cursor-not-allowed bg-gray-100 text-gray-500" : "cursor-pointer bg-white"}`}
                defaultValue={(data.siteMeasurementAt || data.consultedAt)?.slice(0, 16) ?? getTodayDatetimeLocal()}
                disabled={siteMeasurementDone}
                onClick={(e) => e.stopPropagation()}
              />
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={siteMeasurementDone}
                  onChange={() => {
                    const v = !siteMeasurementDone;
                    setSiteMeasurementDone(v);
                    setConsultedDone(v);
                  }}
                  className="rounded border-gray-300"
                />
                <span className="text-gray-700">완료</span>
              </label>
            </div>
          </section>
        )}

        {/* 기본 정보 */}
        <section className="mb-5 space-y-5">
          <div>
            <label className="mb-1 block text-sm font-semibold text-gray-700">
              프로젝트 제목
            </label>
            <input
              type="text"
              name="title"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              defaultValue={data.title ?? ""}
              placeholder="예: OO아파트 31평 전체 리모델링"
            />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                고객이름
              </label>
              <input
                type="text"
                name="customerName"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                defaultValue={data.customerName}
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                연락처
              </label>
              <input
                type="text"
                name="contact"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                defaultValue={data.contact}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold text-gray-700">
              이메일
            </label>
            <input
              type="email"
              name="email"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              defaultValue={data.email ?? ""}
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold text-gray-700">
              주소
            </label>
            <div className="mb-2 flex gap-2">
              <input
                type="text"
                className="w-32 rounded-lg border border-gray-300 px-3 py-2 text-sm"
                value={postcode}
                onChange={(e) => setPostcode(e.target.value)}
              />
              <button
                type="button"
                onClick={handleSearchAddress}
                className="rounded-lg bg-gray-800 px-3 py-2 text-sm text-white"
              >
                검색
              </button>
            </div>
            <input
              type="text"
              className="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              value={roadAddress}
              onChange={(e) => setRoadAddress(e.target.value)}
              placeholder="도로명 주소"
            />
            <label className="mb-1 block text-sm font-semibold text-gray-700">
              아파트명, 상세주소
            </label>
            <input
              type="text"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              value={detailAddress}
              onChange={(e) => setDetailAddress(e.target.value)}
              placeholder="예: L앞산아파트 202호"
            />
          </div>
        </section>

        {/* 평수, 준공연도, 공사 시작 날짜, 입주일자 */}
        <section className="mb-5 grid gap-4 md:grid-cols-2">
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                평수
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  name="pyung"
                  min={1}
                  max={999}
                  defaultValue={data.pyung || 0}
                  className="w-24 rounded-lg border border-gray-300 px-3 py-2 text-sm"
                />
                <span className="text-sm text-gray-600">평</span>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                공사 시작 날짜
              </label>
              <input
                type="date"
                name="constructionStartAt"
                value={constructionStartAt}
                onChange={(e) => {
                  setConstructionStartAt(e.target.value);
                  markDirty();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  try {
                    (e.currentTarget as HTMLInputElement).showPicker?.();
                  } catch {
                    /* 브라우저 미지원 시 무시 */
                  }
                }}
                className="w-full cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                준공년도
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  name="completionYear"
                  inputMode="numeric"
                  maxLength={4}
                  className="w-24 rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  defaultValue={data.completionYear ?? ""}
                  placeholder="2002"
                />
                <span className="text-sm text-gray-600">년</span>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                입주일자
              </label>
              <input
                type="date"
                name="moveInAt"
                value={moveInAt}
                onChange={(e) => {
                  setMoveInAt(e.target.value);
                  markDirty();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  try {
                    (e.currentTarget as HTMLInputElement).showPicker?.();
                  } catch {
                    /* 브라우저 미지원 시 무시 */
                  }
                }}
                className="w-full cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
        </section>

        {/* 시공범위 / 예산 / 담당자 / 요청사항 */}
        <section className="mb-5 space-y-4">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-sm font-semibold text-gray-700">
                시공범위
              </label>
              <button
                type="button"
                onClick={() => setScopeEditOpen(true)}
                className="rounded bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-200"
              >
                수정/추가
              </button>
            </div>
            <div className="flex flex-wrap gap-3 text-sm">
              {scopeItems.map((label, idx) => (
                <label
                  key={`${label}-${idx}`}
                  className="flex cursor-pointer items-center gap-1"
                >
                  <input
                    type="checkbox"
                    name={`scope_${label}`}
                    defaultChecked={data.scope ? data.scope.includes(label) : false}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>

          {scopeEditOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
              <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
                <h3 className="mb-4 text-base font-semibold text-gray-900">
                  시공범위 수정/추가
                </h3>
                <div className="mb-4 flex gap-2">
                  <input
                    type="text"
                    value={scopeNewItem}
                    onChange={(e) => setScopeNewItem(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (scopeNewItem.trim()) {
                          setScopeItems([...scopeItems, scopeNewItem.trim()]);
                          setScopeNewItem("");
                        }
                      }
                    }}
                    placeholder="새 항목 입력 후 추가"
                    className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (scopeNewItem.trim()) {
                        setScopeItems([...scopeItems, scopeNewItem.trim()]);
                        setScopeNewItem("");
                      }
                    }}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                  >
                    추가
                  </button>
                </div>
                <ul className="mb-4 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-gray-200 bg-gray-50 p-2 text-sm">
                  {scopeItems.map((item, idx) => (
                    <li
                      key={`${item}-${idx}`}
                      className="flex items-center justify-between rounded px-2 py-1.5 hover:bg-gray-100"
                    >
                      <span>{item}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setScopeItems(scopeItems.filter((_, i) => i !== idx))
                        }
                        className="rounded px-2 py-0.5 text-red-600 hover:bg-red-50"
                      >
                        삭제
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setScopeEditOpen(false);
                      setScopeNewItem("");
                    }}
                    className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    닫기
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                시공예산
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  value={budgetDisplay}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/\D/g, "");
                    setBudgetDisplay(raw ? Number(raw).toLocaleString("ko-KR") : "");
                  }}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-right tabular-nums"
                  placeholder="0"
                />
                <span className="text-sm text-gray-700">원</span>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-semibold text-gray-700">
                담당자
              </label>
              <select
                name="pic"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                defaultValue={data.pic}
              >
                <option value="">선택</option>
                {picList.map((p) => (
                  <option key={p.id} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-semibold text-gray-700">
              요청사항
            </label>
            <textarea
              name="note"
              className="min-h-[7.5rem] w-full resize-y rounded-lg border border-gray-300 px-3 py-2 text-sm leading-relaxed"
              defaultValue={data.note ?? "빠른시공"}
              ref={(el) => resizeNoteTextarea(el)}
              onInput={(e) => resizeNoteTextarea(e.currentTarget)}
            />
          </div>
        </section>

          {/* 하단 버튼 */}
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-gray-300 bg-white px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              닫기
            </button>
            <button
              type="button"
              onClick={printConsultingDetail}
              className="rounded-lg border border-gray-300 bg-white px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              인쇄
            </button>
            <button
              type="button"
              onClick={() => handleAction("estimate")}
              className="rounded-lg border border-gray-400 bg-white px-5 py-2.5 text-sm font-semibold text-gray-900 hover:bg-gray-50"
            >
              견적작성
            </button>
            <AutoSaveStatus label={autoSaveLabel} />
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              저장
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** 진행상태에 맞는 진행날짜 값 선택 (목록 표시용) */
function getProgressDateDisplay(item: Consultation): string {
  // 계약, 완료및정산, 보류는 진행날짜 표기 없음
  if (["계약", "완료및정산", "보류"].includes(item.status)) return "-";
  const raw =
    item.status === "자재리스트" && item.materialMeetingAt
      ? item.materialMeetingAt
      : item.status === "견적서작성" && item.estimateMeetingAt
        ? item.estimateMeetingAt
        : item.status === "계약서작성" && item.contractMeetingAt
          ? item.contractMeetingAt
          : item.status === "디자인" && item.designMeetingAt
            ? item.designMeetingAt
            : item.status === "현장상담실측" && item.siteMeasurementAt
              ? item.siteMeasurementAt
              : item.consultedAt || item.date || "";
  if (!raw) return "-";
  try {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return "-";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const h = d.getHours();
    const min = String(d.getMinutes()).padStart(2, "0");
    const ampm = h < 12 ? "AM" : "PM";
    const hour = h % 12 || 12;
    return `${y}.${m}.${day} ${ampm}${String(hour).padStart(2, "0")}:${min}`;
  } catch {
    return "-";
  }
}

const emptyConsultation: Consultation = {
  id: 0,
  title: "",
  customerName: "",
  contact: "",
  email: "",
  address: "",
  pyung: 0,
  status: "접수",
  pic: "",
  budget: undefined,
  completionYear: undefined,
  siteMeasurementAt: undefined,
  estimateMeetingAt: undefined,
  materialMeetingAt: undefined,
  contractMeetingAt: undefined,
  designMeetingAt: undefined,
  date: "",
  isImportant: false,
};

/** 접수기간 프리셋: 금일/작일/당월 날짜 범위 */
function getDatePresetRange(preset: "금일" | "작일" | "당월"): { from: string; to: string } {
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, "0");
  const d = String(today.getDate()).padStart(2, "0");
  const todayStr = `${y}-${m}-${d}`;
  if (preset === "금일") return { from: todayStr, to: todayStr };
  if (preset === "작일") {
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const yd = String(yesterday.getDate()).padStart(2, "0");
    const ym = String(yesterday.getMonth() + 1).padStart(2, "0");
    return { from: `${yesterday.getFullYear()}-${ym}-${yd}`, to: `${yesterday.getFullYear()}-${ym}-${yd}` };
  }
  const first = `${y}-${m}-01`;
  const last = new Date(y, today.getMonth() + 1, 0);
  const lastStr = `${y}-${String(last.getMonth() + 1).padStart(2, "0")}-${String(last.getDate()).padStart(2, "0")}`;
  return { from: first, to: lastStr };
}

const CONSULTING_LIST_COLUMN_WIDTHS_KEY = "consulting-list-column-widths";
const CONSULTING_LIST_COLUMN_DEFAULTS = {
  mobileTitle: 168,
  no: 56,
  title: 160,
  status: 88,
  date: 110,
  customer: 88,
  contact: 100,
  address: 180,
  pyung: 56,
} as const;
const CONSULTING_CHECKBOX_COL_WIDTH = 40;
const CONSULTING_IMPORTANT_COL_WIDTH = 40;
const CONSULTING_ORDER_COL_WIDTH = 44;

export default function ConsultingPage() {
  const [consultations, setConsultations] = useState<Consultation[]>([]);
  const [active, setActive] = useState<Consultation | null>(null);
  const [editId, setEditId] = useState<number | null>(null);
  const [picList, setPicList] = useState<PicItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [orderSaving, setOrderSaving] = useState(false);
  const [orderMessage, setOrderMessage] = useState("");
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [dragTargetId, setDragTargetId] = useState<number | null>(null);
  const activeDragRef = useRef<{ sourceId: number; pointerId: number } | null>(null);
  const orderSavingRef = useRef(false);

  const [filterCustomerName, setFilterCustomerName] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterPic, setFilterPic] = useState("");
  const [filterPyungMin, setFilterPyungMin] = useState("");
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [filterDatePreset, setFilterDatePreset] = useState<"" | "금일" | "작일" | "당월" | "전체">("전체");
  /** 완료 건 보기: 기본 꺼짐(완료 건 숨김) */
  const [showCompleted, setShowCompleted] = useState(false);
  /** 단계 필터: 기본 전부 켜짐. 모두 끄면 단계 제한 없음(완료 건 보기만 적용) */
  const [stageFilters, setStageFilters] = useState<Record<ListStageFilterId, boolean>>({
    receptionEstimate: true,
    materialContract: true,
    construction: true,
  });

  const { widths: colWidths, startResize: startColumnResize, resetWidths: resetColumnWidths, tableMinWidth } =
    useResizableTableColumns(CONSULTING_LIST_COLUMN_WIDTHS_KEY, { ...CONSULTING_LIST_COLUMN_DEFAULTS });

  const filteredConsultations = React.useMemo(() => {
    const activeStageStatuses = LIST_STAGE_FILTERS.filter((f) => stageFilters[f.id]).flatMap((f) => f.statuses);
    const stageFilterActive = LIST_STAGE_FILTERS.some((f) => stageFilters[f.id]);

    const filtered = consultations.filter((item) => {
      const closed = item.status === "완료및정산" || item.status === "보류";
      if (!showCompleted && closed) return false;
      if (stageFilterActive) {
        // 완료·보류 건은 단계 필터에 없고 showCompleted로만 노출
        if (!closed && !activeStageStatuses.includes(item.status)) return false;
      }
      if (filterCustomerName.trim()) {
        const q = filterCustomerName.trim().toLowerCase();
        const nameHit = item.customerName?.toLowerCase().includes(q);
        const titleHit = (item.title ?? "").toLowerCase().includes(q);
        if (!nameHit && !titleHit) return false;
      }
      if (filterStatus) {
        if (item.status !== filterStatus) return false;
      }
      if (filterPic) {
        if (item.pic !== filterPic) return false;
      }
      const pyungMin = filterPyungMin.replace(/\D/g, "");
      if (pyungMin && item.pyung < Number(pyungMin)) return false;
      if (filterDateFrom || filterDateTo) {
        const consultDate = item.consultedAt?.slice(0, 10) ?? item.date?.slice(0, 10) ?? "";
        if (filterDateFrom && consultDate < filterDateFrom) return false;
        if (filterDateTo && consultDate > filterDateTo) return false;
      }
      return true;
    });

    return sortConsultationList(filtered);
  }, [
    consultations,
    showCompleted,
    stageFilters,
    filterCustomerName,
    filterStatus,
    filterPic,
    filterPyungMin,
    filterDateFrom,
    filterDateTo,
  ]);

  /** 완료및정산 또는 보류 건이 있을 때만 '완료 건 보기' 활성화 */
  const hasCompletedSettled = useMemo(
    () => consultations.some((c) => c.status === "완료및정산" || c.status === "보류"),
    [consultations]
  );

  useEffect(() => {
    if (!hasCompletedSettled && showCompleted) setShowCompleted(false);
  }, [hasCompletedSettled, showCompleted]);

  const loadFromDb = (): Promise<void> => {
    return fetch("/api/consultations")
      .then((res) => res.json())
      .then((data) => {
        if (!Array.isArray(data)) return;
        setConsultations(
          data.map((item: Record<string, unknown>) => ({
            id: Number(item.id),
            title: item.title != null ? String(item.title) : "",
            customerName: String(item.customerName ?? item.customer_name ?? ""),
            contact: String(item.contact ?? ""),
            email: String(item.email ?? (item as { customer_email?: string }).customer_email ?? ""),
            address: String(item.address ?? ""),
            pyung: Number(item.pyung ?? 0),
            status: normalizeStatusDisplay(String(item.status ?? "")),
            pic: String(item.pic ?? ""),
            note: item.note != null ? String(item.note) : undefined,
            consultedAt: item.consultedAt != null ? String(item.consultedAt) : undefined,
            siteMeasurementAt: item.siteMeasurementAt != null ? String(item.siteMeasurementAt) : undefined,
            estimateMeetingAt: item.estimateMeetingAt != null ? String(item.estimateMeetingAt) : undefined,
            materialMeetingAt: item.materialMeetingAt != null ? String(item.materialMeetingAt) : undefined,
            contractMeetingAt: item.contractMeetingAt != null ? String(item.contractMeetingAt) : undefined,
            designMeetingAt: item.designMeetingAt != null ? String(item.designMeetingAt) : undefined,
            constructionStartAt:
              item.constructionStartAt != null ? String(item.constructionStartAt) : undefined,
            moveInAt: item.moveInAt != null ? String(item.moveInAt) : undefined,
            scope: Array.isArray(item.scope) ? (item.scope as string[]) : undefined,
            budget: item.budget != null ? String(item.budget) : undefined,
            completionYear: item.completionYear != null ? String(item.completionYear) : undefined,
            date: "",
            consultedDone: Boolean(item.consultedDone),
            siteMeasurementDone: Boolean(item.siteMeasurementDone),
            estimateMeetingDone: Boolean(item.estimateMeetingDone),
            materialMeetingDone: Boolean(item.materialMeetingDone),
            contractMeetingDone: Boolean(item.contractMeetingDone),
            designMeetingDone: Boolean(item.designMeetingDone),
            isImportant: Boolean(item.isImportant),
            listOrder: item.listOrder == null ? null : Number(item.listOrder),
          }))
        );
      })
      .catch((err) => {
        console.error("consultations load error", err);
      });
  };

  useEffect(() => {
    loadFromDb();
  }, []);

  useEffect(() => {
    fetch("/api/company/pics")
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) setPicList(data);
      })
      .catch(() => {});
  }, []);

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(filteredConsultations.map((c) => c.id)));
    } else {
      setSelectedIds(new Set());
    }
  };

  const moveConsultation = async (sourceId: number, targetId: number) => {
    if (orderSavingRef.current) return;
    const beforeIds = sortConsultationList(consultations).map((item) => item.id);
    const orderedIds = moveConsultationList(consultations, filteredConsultations.map((item) => item.id), sourceId, targetId);
    if (!orderedIds) return;
    orderSavingRef.current = true;
    setOrderSaving(true);
    setOrderMessage("순서 저장 중…");
    try {
      const res = await fetch("/api/consultations/order", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ beforeIds, orderedIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409) await loadFromDb();
        throw new Error(data.error || "순서 저장에 실패했습니다.");
      }
      if (!Array.isArray(data.orderedIds) || data.orderedIds.length !== orderedIds.length ||
          orderedIds.some((id, index) => id !== data.orderedIds[index])) {
        await loadFromDb();
        throw new Error("저장된 순서를 확인하지 못했습니다.");
      }
      const ranks = new Map(orderedIds.map((id, index) => [id, index + 1]));
      setConsultations((prev) => prev.map((item) => ranks.has(item.id) ? { ...item, listOrder: ranks.get(item.id)! } : item));
      setOrderMessage("순서 저장 완료");
    } catch (err) {
      setOrderMessage(err instanceof Error ? err.message : "순서 저장에 실패했습니다.");
    } finally {
      orderSavingRef.current = false;
      setOrderSaving(false);
      setDraggedId(null);
    }
  };

  // Pointer capture allows the same compact handle to work with mouse, touch and pen.
  const getDragTarget = (sourceId: number, x: number, y: number): number | null => {
    const row = document.elementFromPoint(x, y)?.closest("[data-consultation-order-id]");
    const targetId = Number(row?.getAttribute("data-consultation-order-id"));
    const source = filteredConsultations.find((item) => item.id === sourceId);
    const target = filteredConsultations.find((item) => item.id === targetId);
    if (!source || !target || source.id === target.id || Boolean(source.isImportant) !== Boolean(target.isImportant)) return null;
    return target.id;
  };

  const clearDrag = () => {
    activeDragRef.current = null;
    setDraggedId(null);
    setDragTargetId(null);
  };

  const handleSearch = () => {
    loadFromDb();
  };

  const handleDownload = () => {
    const rows = filteredConsultations.map((c) => ({
      No: c.id,
      진행상태: c.status,
      진행날짜: getProgressDateDisplay(c),
      프로젝트제목: c.title ?? "",
      고객명: c.customerName,
      연락처: c.contact,
      주소: c.address,
      평수: c.pyung,
    }));
    const header = "No,진행상태,진행날짜,프로젝트제목,고객명,연락처,주소,평수\n";
    const csv =
      header +
      rows
        .map(
          (r) =>
            `"${r.No}","${(r.진행상태 ?? "").replace(/"/g, '""')}","${(r.진행날짜 ?? "").replace(/"/g, '""')}","${(r.프로젝트제목 ?? "").replace(/"/g, '""')}","${(r.고객명 ?? "").replace(/"/g, '""')}","${(r.연락처 ?? "").replace(/"/g, '""')}","${(r.주소 ?? "").replace(/"/g, '""')}","${r.평수 ?? ""}"`
        )
        .join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `상담목록_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const handleToggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleImportant = (item: Consultation) => {
    if (orderSavingRef.current) return;
    const nextImportant = !item.isImportant;
    setConsultations((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, isImportant: nextImportant } : c))
    );
    fetch(`/api/consultations/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ isImportant: nextImportant }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error((data as { error?: string }).error || "중요 설정 저장에 실패했습니다.");
        }
      })
      .catch((err) => {
        setConsultations((prev) =>
          prev.map((c) => (c.id === item.id ? { ...c, isImportant: item.isImportant } : c))
        );
        alert(err instanceof Error ? err.message : "중요 설정 저장에 실패했습니다.");
      });
  };

  const handleDeleteSelected = () => {
    if (selectedIds.size === 0) {
      alert("삭제할 상담을 선택해 주세요.");
      return;
    }
    if (
      !confirm(
        `선택한 ${selectedIds.size}건을 삭제할까요?\n\n연결된 견적서·일정·계약서·자재발주/리스트·정산·채팅 등도 함께 삭제됩니다.`
      )
    )
      return;
    const ids = Array.from(selectedIds);
    Promise.all(
      ids.map((id) =>
        fetch(`/api/consultations/${id}`, { method: "DELETE" })
      )
    )
      .then((responses) => {
        const failed = responses.filter((r) => !r.ok);
        if (failed.length > 0) {
          alert(`일부 삭제에 실패했습니다. (${failed.length}건)`);
        } else {
          alert(`${ids.length}건 삭제되었습니다.`);
        }
        setSelectedIds(new Set());
        loadFromDb();
      })
      .catch(() => alert("삭제 중 오류가 발생했습니다."));
  };

  return (
    <div className="min-h-screen bg-white p-3 sm:p-6">
      <h2 className="mb-4 sm:mb-6 text-lg sm:text-xl font-bold text-gray-800">
        상담 <span className="text-blue-600">({filteredConsultations.length})</span>건
      </h2>

      <div className="mb-4 sm:mb-6 rounded-lg border border-gray-200 bg-white p-4 sm:p-5 shadow-sm">
        {/* 우측 진행상황 패널이 열려 본문이 좁아져도 칸이 서로 침범하지 않도록 min-w-0 + 3열 */}
        <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <div className="flex min-w-0 items-center gap-2">
            <label className="w-16 shrink-0 text-sm font-bold text-gray-600 sm:w-20">검색</label>
            <input
              type="text"
              value={filterCustomerName}
              onChange={(e) => setFilterCustomerName(e.target.value)}
              placeholder="고객명·프로젝트 제목"
              className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5 text-sm"
            />
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <label className="w-16 shrink-0 text-sm font-bold text-gray-600 sm:w-20">
              진행상태
            </label>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5 text-sm"
            >
              <option value="">선택</option>
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 items-center gap-2 sm:col-span-2 xl:col-span-1">
            <label className="w-16 shrink-0 text-sm font-bold text-gray-600 sm:w-20">
              담당자명
            </label>
            <select
              value={filterPic}
              onChange={(e) => setFilterPic(e.target.value)}
              className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5 text-sm"
            >
              <option value="">전체</option>
              {picList.map((p) => (
                <option key={p.id} value={p.name}>{p.name}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-2">
              <label className="w-20 shrink-0 text-sm font-bold text-gray-600">
                평수
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  value={filterPyungMin}
                  onChange={(e) => setFilterPyungMin(e.target.value.replace(/\D/g, ""))}
                  className="w-20 rounded border border-gray-300 px-2 py-1.5 text-right text-sm"
                />
                <span className="text-sm text-gray-600">평 이상</span>
              </div>
            </div>

            <div className="flex w-full items-center gap-2 sm:w-auto">
              <label className="w-20 shrink-0 text-sm font-bold text-gray-600">
                접수기간
              </label>
              <div className="flex min-w-0 flex-1 items-center gap-1 sm:flex-initial">
                <input
                  type="date"
                  value={filterDateFrom}
                  onChange={(e) => setFilterDateFrom(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5 text-sm sm:flex-initial"
                />
                <span className="text-gray-400">~</span>
                <input
                  type="date"
                  value={filterDateTo}
                  onChange={(e) => setFilterDateTo(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5 text-sm sm:flex-initial"
                />
              </div>
            </div>

            <div className="flex gap-2 text-sm">
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="radio"
                  name="datePreset"
                  checked={filterDatePreset === "전체"}
                  onChange={() => {
                    setFilterDatePreset("전체");
                    setFilterDateFrom("");
                    setFilterDateTo("");
                  }}
                />
                전체
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="radio"
                  name="datePreset"
                  checked={filterDatePreset === "금일"}
                  onChange={() => {
                    setFilterDatePreset("금일");
                    const { from, to } = getDatePresetRange("금일");
                    setFilterDateFrom(from);
                    setFilterDateTo(to);
                  }}
                />
                금일
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="radio"
                  name="datePreset"
                  checked={filterDatePreset === "작일"}
                  onChange={() => {
                    setFilterDatePreset("작일");
                    const { from, to } = getDatePresetRange("작일");
                    setFilterDateFrom(from);
                    setFilterDateTo(to);
                  }}
                />
                작일
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="radio"
                  name="datePreset"
                  checked={filterDatePreset === "당월"}
                  onChange={() => {
                    setFilterDatePreset("당월");
                    const { from, to } = getDatePresetRange("당월");
                    setFilterDateFrom(from);
                    setFilterDateTo(to);
                  }}
                />
                당월
              </label>
            </div>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleDownload}
              className="min-h-[44px] shrink-0 rounded border border-green-500 bg-white px-4 py-2 text-sm font-bold text-green-600 hover:bg-green-50 active:bg-green-100"
            >
              다운로드
            </button>
            <button
              type="button"
              onClick={handleSearch}
              className="min-h-[44px] shrink-0 rounded bg-blue-600 px-6 py-2 text-sm font-bold text-white hover:bg-blue-700 active:bg-blue-800"
            >
              검색
            </button>
          </div>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label
          className={`inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-sm ${hasCompletedSettled ? "cursor-pointer border-gray-300 bg-white" : "cursor-not-allowed border-gray-200 bg-gray-100"}`}
          title={hasCompletedSettled ? undefined : "완료및정산 또는 보류 건이 있을 때만 사용할 수 있습니다"}
        >
          <input
            type="checkbox"
            checked={showCompleted}
            onChange={(e) => setShowCompleted(e.target.checked)}
            disabled={!hasCompletedSettled}
            className="rounded border-gray-300"
          />
          <span className={hasCompletedSettled ? "text-gray-700" : "text-gray-400"}>완료 건 보기</span>
        </label>
        {LIST_STAGE_FILTERS.map((f) => (
          <label
            key={f.id}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm"
          >
            <input
              type="checkbox"
              checked={stageFilters[f.id]}
              onChange={(e) =>
                setStageFilters((prev) => ({
                  ...prev,
                  [f.id]: e.target.checked,
                }))
              }
              className="rounded border-gray-300"
            />
            <span className="text-gray-700">{f.label}</span>
          </label>
        ))}
      </div>

      <div className="mb-4 overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-3 py-2 text-xs text-gray-600">
          <span>순서: ≡를 끌어 이동 (중요 ★끼리 / 일반 상담끼리)</span>
          <span role="status" className="font-medium text-blue-700">{orderMessage}</span>
        </div>
        <p className="border-b border-gray-100 px-3 py-1.5 text-right text-[11px] text-gray-400">
          헤더 오른쪽 끝을 드래그하면 칸 너비를 조절할 수 있습니다.{" "}
          <button
            type="button"
            onClick={resetColumnWidths}
            className="text-gray-500 underline-offset-2 hover:text-gray-700 hover:underline"
          >
            너비 초기화
          </button>
        </p>
        <table
          className="w-full text-center text-sm table-fixed"
          style={{
            minWidth:
              tableMinWidth + CONSULTING_CHECKBOX_COL_WIDTH + CONSULTING_IMPORTANT_COL_WIDTH + CONSULTING_ORDER_COL_WIDTH,
          }}
        >
          <colgroup>
            <col className="sm:hidden" style={{ width: colWidths.mobileTitle }} />
            <col className="hidden sm:table-column" style={{ width: CONSULTING_CHECKBOX_COL_WIDTH }} />
            <col className="hidden sm:table-column" style={{ width: CONSULTING_IMPORTANT_COL_WIDTH }} />
            <col style={{ width: CONSULTING_ORDER_COL_WIDTH }} />
            <col style={{ width: colWidths.no }} />
            <col style={{ width: colWidths.title }} />
            <col style={{ width: colWidths.status }} />
            <col style={{ width: colWidths.date }} />
            <col className="hidden sm:table-column" style={{ width: colWidths.customer }} />
            <col style={{ width: colWidths.contact }} />
            <col style={{ width: colWidths.address }} />
            <col style={{ width: colWidths.pyung }} />
          </colgroup>
          <thead className="border-b border-gray-200 bg-gray-50 text-gray-700">
            <tr>
              <ResizableTh
                colId="mobileTitle"
                width={colWidths.mobileTitle}
                onResizeStart={startColumnResize}
                className="row-actions-sticky text-left sm:hidden"
              >
                <div className="flex items-center gap-2 pr-2">
                  <input
                    type="checkbox"
                    checked={filteredConsultations.length > 0 && selectedIds.size === filteredConsultations.length}
                    onChange={(e) => handleSelectAll(e.target.checked)}
                    className="cursor-pointer shrink-0"
                    aria-label="전체 선택"
                  />
                  <span>프로젝트 제목</span>
                </div>
              </ResizableTh>
              <th
                className="hidden p-2 sm:table-cell sm:p-3 whitespace-nowrap"
                style={{
                  width: CONSULTING_CHECKBOX_COL_WIDTH,
                  minWidth: CONSULTING_CHECKBOX_COL_WIDTH,
                  maxWidth: CONSULTING_CHECKBOX_COL_WIDTH,
                }}
              >
                <input
                  type="checkbox"
                  checked={filteredConsultations.length > 0 && selectedIds.size === filteredConsultations.length}
                  onChange={(e) => handleSelectAll(e.target.checked)}
                  className="cursor-pointer"
                  aria-label="전체 선택"
                />
              </th>
              <th
                className="hidden p-2 sm:table-cell sm:p-3 whitespace-nowrap text-xs font-medium"
                style={{
                  width: CONSULTING_IMPORTANT_COL_WIDTH,
                  minWidth: CONSULTING_IMPORTANT_COL_WIDTH,
                  maxWidth: CONSULTING_IMPORTANT_COL_WIDTH,
                }}
                title="중요 고정"
              >
                중요
              </th>
              <th className="p-2 whitespace-nowrap">순서</th>
              <ResizableTh colId="no" width={colWidths.no} onResizeStart={startColumnResize}>
                No.
              </ResizableTh>
              <ResizableTh
                colId="title"
                width={colWidths.title}
                onResizeStart={startColumnResize}
                className="text-left"
              >
                프로젝트 제목
              </ResizableTh>
              <ResizableTh colId="status" width={colWidths.status} onResizeStart={startColumnResize}>
                진행상태
              </ResizableTh>
              <ResizableTh colId="date" width={colWidths.date} onResizeStart={startColumnResize}>
                진행날짜
              </ResizableTh>
              <ResizableTh
                colId="customer"
                width={colWidths.customer}
                onResizeStart={startColumnResize}
                className="hidden sm:table-cell"
              >
                고객명
              </ResizableTh>
              <ResizableTh colId="contact" width={colWidths.contact} onResizeStart={startColumnResize}>
                연락처
              </ResizableTh>
              <ResizableTh
                colId="address"
                width={colWidths.address}
                onResizeStart={startColumnResize}
                className="text-left"
              >
                주소
              </ResizableTh>
              <ResizableTh colId="pyung" width={colWidths.pyung} onResizeStart={startColumnResize}>
                평수
              </ResizableTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filteredConsultations.map((item, idx) => {
              const openDetail = () => {
                setActive(item);
                setEditId(item.id);
              };
              const customerNameButton = (
                <button
                  type="button"
                  onClick={openDetail}
                  className="text-blue-600 underline-offset-2 hover:underline"
                >
                  {item.customerName}
                </button>
              );
              const titleLabel = (item.title ?? "").trim() || "-";
              const prevRow = filteredConsultations[idx - 1];
              const nextRow = filteredConsultations[idx + 1];
              const samePriority = (other?: Consultation) => !!other && Boolean(other.isImportant) === Boolean(item.isImportant);
              return (
                <tr
                  key={item.id}
                  data-consultation-order-id={item.id}
                  className={`text-gray-700 hover:bg-gray-50 ${item.isImportant ? "bg-amber-50/60" : ""} ${draggedId === item.id ? "opacity-50" : ""} ${dragTargetId === item.id ? "outline outline-2 outline-blue-400 -outline-offset-2" : ""}`}
                >
                  <td className="row-actions-sticky whitespace-nowrap p-2 align-middle font-medium sm:hidden">
                    <div className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(item.id)}
                        onChange={() => handleToggleSelect(item.id)}
                        className="cursor-pointer"
                        aria-label={`${item.customerName} 선택`}
                      />
                      <button
                        type="button"
                        onClick={() => handleToggleImportant(item)}
                        disabled={orderSaving}
                        className={`shrink-0 text-base leading-none ${
                          item.isImportant ? "text-amber-500" : "text-gray-300 hover:text-amber-400"
                        }`}
                        aria-label={item.isImportant ? "중요 해제" : "중요로 상단 고정"}
                        title={item.isImportant ? "중요 해제" : "중요로 상단 고정"}
                      >
                        ★
                      </button>
                      <button
                        type="button"
                        onClick={openDetail}
                        className="min-w-0 truncate text-left text-blue-600 underline-offset-2 hover:underline"
                        title={titleLabel}
                      >
                        {titleLabel}
                      </button>
                    </div>
                  </td>
                  <td className="hidden p-2 sm:table-cell sm:p-3 whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(item.id)}
                      onChange={() => handleToggleSelect(item.id)}
                      className="cursor-pointer"
                      aria-label={`${item.customerName} 선택`}
                    />
                  </td>
                  <td className="hidden p-2 sm:table-cell sm:p-3 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleToggleImportant(item)}
                        disabled={orderSaving}
                      className={`text-base leading-none ${
                        item.isImportant ? "text-amber-500" : "text-gray-300 hover:text-amber-400"
                      }`}
                      aria-label={item.isImportant ? "중요 해제" : "중요로 상단 고정"}
                      title={item.isImportant ? "중요 해제" : "중요로 상단 고정"}
                    >
                      ★
                    </button>
                  </td>
                  <td className="p-1 whitespace-nowrap">
                    <button
                      type="button"
                      disabled={orderSaving}
                      aria-label={`${titleLabel} 순서 변경 (드래그 또는 방향키)`}
                      title="끌어서 순서 변경"
                      style={{ touchAction: "none" }}
                      className="inline-flex h-8 w-8 cursor-grab touch-none select-none items-center justify-center rounded text-lg text-gray-500 hover:bg-gray-100 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-30"
                      onPointerDown={(event) => {
                        if (orderSavingRef.current || activeDragRef.current || !event.isPrimary || event.button !== 0) return;
                        event.preventDefault();
                        activeDragRef.current = { sourceId: item.id, pointerId: event.pointerId };
                        event.currentTarget.setPointerCapture(event.pointerId);
                        setDraggedId(item.id);
                      }}
                      onPointerMove={(event) => {
                        const drag = activeDragRef.current;
                        if (!drag || drag.pointerId !== event.pointerId) return;
                        setDragTargetId(getDragTarget(drag.sourceId, event.clientX, event.clientY));
                      }}
                      onPointerUp={(event) => {
                        const drag = activeDragRef.current;
                        if (!drag || drag.pointerId !== event.pointerId) return;
                        const targetId = getDragTarget(drag.sourceId, event.clientX, event.clientY);
                        clearDrag();
                        if (targetId !== null) void moveConsultation(drag.sourceId, targetId);
                      }}
                      onPointerCancel={clearDrag}
                      onLostPointerCapture={clearDrag}
                      onKeyDown={(event) => {
                        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                        event.preventDefault();
                        const target = event.key === "ArrowUp" ? prevRow : nextRow;
                        if (target && samePriority(target)) void moveConsultation(item.id, target.id);
                      }}
                    >≡</button>
                  </td>
                  <td className="p-2 sm:p-3 whitespace-nowrap truncate">{idx + 1}</td>
                  <td className="p-2 sm:p-3 text-left font-medium overflow-hidden">
                    <button
                      type="button"
                      onClick={openDetail}
                      className="block w-full truncate text-left text-blue-600 underline-offset-2 hover:underline"
                      title={titleLabel}
                    >
                      {titleLabel}
                    </button>
                  </td>
                  <td className="p-2 sm:p-3 whitespace-nowrap truncate">{displayStatusLabel(item.status) || "-"}</td>
                  <td className="p-2 sm:p-3 whitespace-nowrap truncate">{getProgressDateDisplay(item)}</td>
                  <td className="hidden p-2 sm:table-cell sm:p-3 font-medium whitespace-nowrap truncate">
                    {customerNameButton}
                  </td>
                  <td className="p-2 sm:p-3 whitespace-nowrap truncate">{item.contact}</td>
                  <td className="p-2 sm:p-3 truncate text-left">{item.address}</td>
                  <td className="p-2 sm:p-3 whitespace-nowrap">{item.pyung}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="w-20">
          <input
            type="text"
            value="20"
            readOnly
            className="w-full rounded border border-gray-300 px-2 py-1 text-center text-sm"
          />
        </div>

        <div className="flex gap-1">
          <button type="button" className="h-9 w-9 min-w-[36px] rounded border text-gray-500 hover:bg-gray-50 active:bg-gray-100" aria-label="처음">
            «
          </button>
          <button type="button" className="h-9 w-9 min-w-[36px] rounded border text-gray-500 hover:bg-gray-50 active:bg-gray-100" aria-label="이전">
            ‹
          </button>
          <button type="button" className="h-9 w-9 min-w-[36px] rounded border border-blue-200 bg-white font-bold text-blue-600">
            01
          </button>
          <button type="button" className="h-9 w-9 min-w-[36px] rounded border text-gray-500 hover:bg-gray-50 active:bg-gray-100" aria-label="다음">
            ›
          </button>
          <button type="button" className="h-9 w-9 min-w-[36px] rounded border text-gray-500 hover:bg-gray-50 active:bg-gray-100" aria-label="마지막">
            »
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-[44px] rounded border border-gray-300 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 active:bg-gray-100">
            고객평가 전송
          </button>
          <button
            type="button"
            onClick={handleDeleteSelected}
            className="min-h-[44px] rounded border border-red-400 bg-white px-4 py-2 text-sm text-red-500 hover:bg-red-50 active:bg-red-100"
          >
            선택삭제
          </button>
          <button
            type="button"
            onClick={() => {
              setActive(emptyConsultation);
              setEditId(null);
            }}
            className="min-h-[44px] rounded border border-blue-500 bg-white px-4 py-2 text-sm font-bold text-blue-600 hover:bg-blue-50 active:bg-blue-100"
          >
            신규등록
          </button>
        </div>
      </div>
      {active && (
        <DetailModal
          key={editId === null ? "new" : `edit-${editId}`}
          data={active}
          editId={editId}
          picList={picList}
          onClose={() => {
            setActive(null);
            setEditId(null);
          }}
          onSaved={loadFromDb}
        />
      )}
    </div>
  );
}
