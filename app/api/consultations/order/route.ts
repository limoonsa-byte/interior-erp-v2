import { db } from "@vercel/postgres";
import { NextResponse } from "next/server";
import { getCompanyFromCookie } from "@/lib/company-cookie";
import { drawingOwner } from "@/lib/wall-drawing-session";
import { ensureConsultationsColumns } from "@/lib/consultations-migrate";
import { isOrderIdArray, isValidConsultationOrder, sortConsultationList } from "@/lib/consultation-list-order";

export async function PUT(request: Request) {
  const company = await getCompanyFromCookie();
  const session = await drawingOwner().catch(() => null);
  if (!company || !Number.isSafeInteger(company.id) || company.id <= 0 ||
      !session || session.company !== company.id || session.employee !== company.picId) {
    return NextResponse.json({ error: "순서를 저장하려면 ERP에 다시 로그인해 주세요." }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  if (!isOrderIdArray(body?.beforeIds) || !isOrderIdArray(body?.orderedIds)) {
    return NextResponse.json({ error: "잘못된 순서입니다." }, { status: 400 });
  }
  try {
    await ensureConsultationsColumns();
    const client = await db.connect();
    try {
      await client.sql`BEGIN`;
      // Serialize the company's reorder operations, and validate their original snapshot under the lock.
      const owner = await client.sql`SELECT id FROM companies WHERE id = ${company.id} AND code = ${company.code} FOR UPDATE`;
      const employee = await client.sql`SELECT id FROM company_pics WHERE company_id = ${company.id} AND id = ${session.employee}`;
      if (owner.rows.length !== 1 || employee.rows.length !== 1) {
        await client.sql`ROLLBACK`;
        return NextResponse.json({ error: "로그인 필요" }, { status: 401 });
      }
      const result = await client.sql`
        SELECT id, is_important, consultation_list_order FROM consultations
        WHERE company_id = ${company.id} FOR UPDATE
      `;
      const current = sortConsultationList(result.rows.map((row) => ({
        id: Number(row.id),
        isImportant: Boolean(row.is_important),
        listOrder: row.consultation_list_order == null ? null : Number(row.consultation_list_order),
      })));
      if (current.length !== body.beforeIds.length || current.some((row, index) => row.id !== body.beforeIds[index])) {
        await client.sql`ROLLBACK`;
        return NextResponse.json({ error: "다른 곳에서 목록이 변경되었습니다. 목록을 다시 불러온 뒤 이동해 주세요." }, { status: 409 });
      }
      if (!isValidConsultationOrder(current, body.orderedIds)) {
        await client.sql`ROLLBACK`;
        return NextResponse.json({ error: "중요 고정 또는 상담 목록이 일치하지 않습니다." }, { status: 400 });
      }
      // Only the dedicated rank changes: no edits to consultation IDs, project status, estimates or other fields.
      await client.sql`
        UPDATE consultations AS c SET consultation_list_order = ordering.position::integer
        FROM jsonb_array_elements_text(${JSON.stringify(body.orderedIds)}::jsonb) WITH ORDINALITY AS ordering(id, position)
        WHERE c.company_id = ${company.id} AND c.id = ordering.id::integer
          AND c.consultation_list_order IS DISTINCT FROM ordering.position::integer
      `;
      await client.sql`COMMIT`;
      return NextResponse.json({ orderedIds: body.orderedIds });
    } catch (error) {
      await client.sql`ROLLBACK`.catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("consultations order save error:", error);
    return NextResponse.json({ error: "순서 저장에 실패했습니다. 다시 시도해 주세요." }, { status: 500 });
  }
}
