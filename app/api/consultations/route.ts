import { sql } from "@vercel/postgres";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ensureConsultationsColumns } from "@/lib/consultations-migrate";
import { cleanupOrphanEstimates } from "@/lib/cleanupOrphanEstimates";

async function getCompanyFromCookie() {
  const cookieStore = await cookies();
  const cookie = cookieStore.get("company");
  if (!cookie) return null;
  try {
    return JSON.parse(cookie.value) as { id: number; code: string; name: string };
  } catch {
    return null;
  }
}

// 회사별 상담 조회
export async function GET() {
  try {
    const company = await getCompanyFromCookie();
    if (!company) {
      return NextResponse.json([], { status: 200 });
    }

    await ensureConsultationsColumns();

    try {
      await cleanupOrphanEstimates(company.id);
    } catch (cleanupErr) {
      console.error("consultations GET cleanup error:", cleanupErr);
    }

    const result =
      await sql`SELECT * FROM consultations WHERE company_id = ${company.id} ORDER BY is_important DESC NULLS LAST, id DESC`;

    const formatted = result.rows.map((row) => {
      let scope: string[] | undefined;
      if (row.scope != null && String(row.scope).trim() !== "") {
        try {
          scope = JSON.parse(String(row.scope)) as string[];
        } catch {
          scope = undefined;
        }
      }
      return {
        id: row.id,
        title:
          (row as { title?: string }).title != null
            ? String((row as { title?: string }).title)
            : undefined,
        customerName: row.customer_name,
        contact: row.contact,
        email: (row as { email?: string }).email != null ? String((row as { email?: string }).email) : undefined,
        address: row.address,
        pyung: row.pyung,
        status: row.status,
        pic: row.pic,
        note: row.note,
        isImportant: Boolean((row as { is_important?: boolean }).is_important),
        listOrder: row.consultation_list_order == null ? null : Number(row.consultation_list_order),
        consultedAt: row.consulted_at != null ? String(row.consulted_at) : undefined,
        scope,
        budget: row.budget != null ? String(row.budget) : undefined,
        completionYear: row.completion_year != null ? String(row.completion_year) : undefined,
        siteMeasurementAt: row.site_measurement_at != null ? String(row.site_measurement_at) : undefined,
        estimateMeetingAt: row.estimate_meeting_at != null ? String(row.estimate_meeting_at) : undefined,
        materialMeetingAt: row.material_meeting_at != null ? String(row.material_meeting_at) : undefined,
        contractMeetingAt: row.contract_meeting_at != null ? String(row.contract_meeting_at) : undefined,
        designMeetingAt: row.design_meeting_at != null ? String(row.design_meeting_at) : undefined,
        constructionStartAt: (row as { construction_start_at?: string }).construction_start_at != null ? String((row as { construction_start_at?: string }).construction_start_at) : undefined,
        moveInAt: (row as { move_in_at?: string }).move_in_at != null ? String((row as { move_in_at?: string }).move_in_at) : undefined,
        schedulePhases: (row as { schedule_phases?: string }).schedule_phases != null && String((row as { schedule_phases?: string }).schedule_phases).trim() !== "" ? (() => { try { return JSON.parse(String((row as { schedule_phases?: string }).schedule_phases)) as { name: string; start: string; end: string }[]; } catch { return undefined; } })() : undefined,
        consultedDone: Boolean((row as { consulted_done?: boolean }).consulted_done),
        siteMeasurementDone: Boolean((row as { site_measurement_done?: boolean }).site_measurement_done),
        estimateMeetingDone: Boolean((row as { estimate_meeting_done?: boolean }).estimate_meeting_done),
        materialMeetingDone: Boolean((row as { material_meeting_done?: boolean }).material_meeting_done),
        materialOrderedAt: (row as { material_ordered_at?: string }).material_ordered_at != null ? String((row as { material_ordered_at?: string }).material_ordered_at) : undefined,
        contractMeetingDone: Boolean((row as { contract_meeting_done?: boolean }).contract_meeting_done),
        designMeetingDone: Boolean((row as { design_meeting_done?: boolean }).design_meeting_done),
        scheduleListColor:
          (row as { schedule_list_color?: string }).schedule_list_color != null &&
          String((row as { schedule_list_color?: string }).schedule_list_color).trim() !== ""
            ? String((row as { schedule_list_color?: string }).schedule_list_color).trim()
            : undefined,
        scheduleMemo:
          (row as { schedule_memo?: string }).schedule_memo != null
            ? String((row as { schedule_memo?: string }).schedule_memo)
            : undefined,
      };
    });

    return NextResponse.json(formatted);
  } catch (error) {
    console.error("DB Error:", error);
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}

// 회사별 상담 저장
export async function POST(request: Request) {
  try {
    const company = await getCompanyFromCookie();
    if (!company) {
      return NextResponse.json({ error: "로그인 필요" }, { status: 401 });
    }

    const body = await request.json();
    const {
      title,
      customerName,
      contact,
      email,
      address,
      pyung,
      status,
      pic,
      note,
      consultedAt,
      scope,
      budget,
      completionYear,
      siteMeasurementAt,
      estimateMeetingAt,
      materialMeetingAt,
      contractMeetingAt,
      designMeetingAt,
      constructionStartAt,
      moveInAt,
    } = body;
    const titleStr = title != null ? String(title).trim() || null : null;

    const scopeJson = Array.isArray(scope) ? JSON.stringify(scope) : null;
    const budgetStr = budget != null ? String(budget) : null;
    const completionYearStr = completionYear != null ? String(completionYear) : null;
    const siteMeasurementAtStr = siteMeasurementAt != null ? String(siteMeasurementAt) : null;
    const estimateMeetingAtStr = estimateMeetingAt != null ? String(estimateMeetingAt) : null;
    const materialMeetingAtStr = materialMeetingAt != null ? String(materialMeetingAt) : null;
    const contractMeetingAtStr = contractMeetingAt != null ? String(contractMeetingAt) : null;
    const designMeetingAtStr = designMeetingAt != null ? String(designMeetingAt) : null;
    const constructionStartAtStr = constructionStartAt != null ? String(constructionStartAt) : null;
    const moveInAtStr = moveInAt != null ? String(moveInAt) : null;

    await ensureConsultationsColumns();

    await sql`
      INSERT INTO consultations (company_id, title, customer_name, contact, email, address, pyung, status, pic, note, consulted_at, scope, budget, completion_year, site_measurement_at, estimate_meeting_at, material_meeting_at, contract_meeting_at, design_meeting_at, construction_start_at, move_in_at)
      VALUES (${company.id}, ${titleStr}, ${customerName}, ${contact}, ${email ?? null}, ${address}, ${pyung}, ${status}, ${pic}, ${note}, ${consultedAt ?? null}, ${scopeJson}, ${budgetStr}, ${completionYearStr}, ${siteMeasurementAtStr}, ${estimateMeetingAtStr}, ${materialMeetingAtStr}, ${contractMeetingAtStr}, ${designMeetingAtStr}, ${constructionStartAtStr}, ${moveInAtStr})
    `;

    return NextResponse.json({ message: "Success" }, { status: 200 });
  } catch (error) {
    console.error("DB Error:", error);
    const message =
      error instanceof Error && /consulted_at|scope|budget|column/i.test(error.message)
        ? "DB에 consulted_at, scope, budget 등 컬럼이 없을 수 있습니다. sql 마이그레이션을 실행해 주세요."
        : "Server Error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

