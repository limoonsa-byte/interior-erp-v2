/** 정산 화면과 결제 승인서가 같은 공정 목록을 쓰도록 공유하는 계산 로직 */

export type SettlementEstimateItem = {
  processGroup?: string;
  qty?: number | string;
  materialUnitPrice?: number | string;
  laborUnitPrice?: number | string;
  unitPrice?: number;
};

export type SettlementEstimateLike = {
  items?: SettlementEstimateItem[];
  processOrder?: string[];
};

export function settlementItemAmount(item: SettlementEstimateItem): number {
  const q = Number(item.qty) || 0;
  const mat = Number(item.materialUnitPrice ?? item.unitPrice ?? 0) || 0;
  const labor = Number(item.laborUnitPrice ?? 0) || 0;
  return q * (mat + labor);
}

/** 견적 항목에서 공정별 금액 계산 (processOrder 순서 유지) */
export function buildPhasesFromEstimate(
  estimate: SettlementEstimateLike
): { phaseName: string; estimateAmount: number }[] {
  const order =
    estimate.processOrder && estimate.processOrder.length > 0
      ? estimate.processOrder.filter((n) => !String(n).startsWith("\u200B"))
      : [];
  const sumByGroup = new Map<string, number>();
  (estimate.items || []).forEach((item) => {
    const g = (item.processGroup ?? "").trim();
    if (!g || String(g).startsWith("\u200B")) return;
    const amt = settlementItemAmount(item);
    sumByGroup.set(g, (sumByGroup.get(g) ?? 0) + amt);
  });
  if (order.length > 0) {
    return order.map((name) => ({
      phaseName: name,
      estimateAmount: sumByGroup.get(name) ?? 0,
    }));
  }
  return Array.from(sumByGroup.entries()).map(([phaseName, estimateAmount]) => ({
    phaseName,
    estimateAmount,
  }));
}

/** 정산 화면에 실제로 행이 생기는 공정(견적 금액 > 0)만 */
export function settlementPhaseNames(estimate: SettlementEstimateLike): string[] {
  return buildPhasesFromEstimate(estimate)
    .filter((p) => p.estimateAmount > 0)
    .map((p) => p.phaseName);
}

/** 결제 승인서(approval_v1)에서 '결제 확인'이 끝난 항목만 뽑는다. */
export type PaidApprovalEntry = {
  phase: string;
  amount: number;
  date: string;
  content: string;
};

export function extractPaidApprovalEntries(raw: unknown): PaidApprovalEntry[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as {
      schema?: string;
      sections?: {
        date?: unknown;
        entries?: {
          item?: unknown;
          memo?: unknown;
          amount?: unknown;
          paid?: unknown;
          paidAt?: unknown;
          phase?: unknown;
        }[];
      }[];
    };
    if (!parsed || parsed.schema !== "approval_v1" || !Array.isArray(parsed.sections)) return [];
    const out: PaidApprovalEntry[] = [];
    for (const section of parsed.sections) {
      const sectionDate = typeof section?.date === "string" ? section.date.trim().slice(0, 10) : "";
      for (const entry of Array.isArray(section?.entries) ? section.entries : []) {
        if (entry?.paid !== true) continue;
        const phase = typeof entry.phase === "string" ? entry.phase.trim() : "";
        const amount = Number(entry.amount) || 0;
        if (!phase || amount === 0) continue;
        const paidAt = typeof entry.paidAt === "string" ? entry.paidAt.trim().slice(0, 10) : "";
        const item = typeof entry.item === "string" ? entry.item.trim() : "";
        const memo = typeof entry.memo === "string" ? entry.memo.trim() : "";
        out.push({
          phase,
          amount,
          date: /^\d{4}-\d{2}-\d{2}$/.test(paidAt) ? paidAt : sectionDate,
          content: memo ? `${item || "결제"} (${memo})` : item || "결제",
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}
