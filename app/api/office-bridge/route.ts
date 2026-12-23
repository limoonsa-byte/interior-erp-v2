import { sql } from "@vercel/postgres";
import { drawingOwner } from "@/lib/wall-drawing-session";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const failed = (status: number) => json({ ok: false }, status);
const positiveId = (id: number) => Number.isInteger(id) && id > 0 && id <= 2147483647;

function label(value: unknown, required = false) {
  if (value == null && !required) return "";
  if (typeof value !== "string" || value.length > 300 || (required && !value.trim()) ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value) ||
      /(?:\+82[ .-]?)?0?1[016789][ .-]?\d{3,4}[ .-]?\d{4}\b|\S+@\S+|https?:\/\/|\d{6}[- ]?[1-8]\d{6}\b|\d+동\s*\d+호/i.test(value)) {
    throw new Error("invalid item");
  }
  return value.trim();
}

function amount(value: unknown, quantity = false) {
  if (value == null || value === "") return "";
  if ((typeof value !== "number" && typeof value !== "string") ||
      !/^\d{1,16}(\.\d{1,6})?$/.test(String(value))) throw new Error("invalid amount");
  const n = Number(value);
  if (quantity ? n > 1e8 : !Number.isSafeInteger(n) || n > 1e12) throw new Error("amount out of range");
  return n;
}

function project(raw: unknown) {
  const list: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(list) || !list.length || list.length > 300) throw new Error("invalid items");
  return list.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("invalid item");
    const row = item as Record<string, unknown>;
    return {
      processGroup: label(row.processGroup),
      category: label(row.category, true),
      spec: label(row.spec),
      unit: label(row.unit),
      qty: amount(row.qty, true),
      materialUnitPrice: amount(row.materialUnitPrice ?? row.unitPrice),
      laborUnitPrice: amount(row.laborUnitPrice),
    };
  });
}

// Same-origin popup only. Re-check the login and current employee membership on
// every request. Do not query the estimate index or invoke its cleanup routine.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const source = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if (request.headers.get("x-oro-bridge") !== "1" ||
      (source && source !== "same-origin") || (origin && origin !== url.origin)) return failed(403);
  const owner = await drawingOwner().catch(() => null);
  if (!owner || !positiveId(owner.company) || !positiveId(owner.employee)) return failed(401);

  const params = url.searchParams;
  try {
    if (!params.toString()) {
      const membership = await sql`
        SELECT c.id
        FROM companies c
        JOIN company_pics p ON p.company_id = c.id
        WHERE c.id = ${owner.company} AND p.id = ${owner.employee}
        LIMIT 1
      `;
      if (membership.rows[0]?.id !== owner.company) return failed(403);
      return json({ ok: true, company: owner.company });
    }
    const id = Number(params.get("id"));
    if (Array.from(params.keys()).length !== 2 || !params.has("company") ||
        !positiveId(id) || params.get("id") !== String(id)) return failed(400);
    if (params.get("company") !== String(owner.company)) return failed(403);
    const result = await sql`
      SELECT e.id, e.items
      FROM estimates e
      JOIN company_pics p ON p.company_id = e.company_id
      WHERE e.id = ${id} AND e.company_id = ${owner.company} AND p.id = ${owner.employee}
      LIMIT 1
    `;
    const row = result.rows[0];
    if (!row || row.id !== id) return failed(404);
    try {
      return json({ id, items: project(row.items) });
    } catch {
      return failed(422);
    }
  } catch {
    return failed(503);
  }
}
