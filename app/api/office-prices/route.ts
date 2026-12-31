import { sql } from "@vercel/postgres";
import { decode, encode } from "next-auth/jwt";
import { drawingOwner, driveSecret } from "@/lib/wall-drawing-session";

export const dynamic = "force-dynamic";

const ERP = "https://interior-erp-v2.vercel.app";
const OFFICE = "https://oro-ai-office-36.limusqchi.chatgpt.site";
const scope = "office-prices-199";
const duration = 7 * 86400;
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const fail = (status: number) => Response.json({ ok: false }, { status, headers });
const positive = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 2147483647;
const secret = () => scope + ":" + driveSecret();

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.origin !== ERP || url.search) return fail(400);
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const csp = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'";
  return new Response(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>자재 단가 참조 | 오로</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f6f6f1;color:#112b34;font:16px/1.6 system-ui,sans-serif;word-break:keep-all}
main{max-width:31rem;margin:4vh auto;padding:24px}h1{font-size:1.45rem}p{color:#415862}
input[type=number],button{width:100%;padding:13px;border:1px solid #859697;border-radius:8px;font:inherit}
input[type=number]{margin:6px 0 20px}label{display:block}input[type=checkbox]{width:18px;height:18px;vertical-align:middle}
button{margin-top:20px;background:#123c39;border:none;color:white;font-weight:700;cursor:pointer}button:disabled{opacity:.55}
</style></head><body><main><strong>오로인테리어 ERP</strong><h1>견적 한 건의 자재 단가 연결</h1>
<p>오로 AI 사무실이 7일 동안 이 견적의 제품번호·규격·단위·거래처·단가와 출처를 자동으로 읽습니다. 고객 정보와 로그인 정보는 보내지 않습니다. 발주나 결제는 진행하지 않습니다.</p>
<p>단가 기준일이 없으면 과거 가격으로만 표시합니다.</p>
<form><label>ERP 견적 ID<input name="estimate" type="number" inputmode="numeric" min="1" max="2147483647" required></label>
<label><input type="checkbox" name="consent" required> 이 견적의 7일간 자동 참조에 동의합니다.</label>
<button type="submit" disabled>선택한 견적 연결</button></form><p role="status" aria-live="polite"></p></main>
<script nonce="${nonce}">
const nonce=location.hash.slice(1), form=document.querySelector('form'), button=document.querySelector('button'), statusLine=document.querySelector('[role=status]');
history.replaceState(null,'',location.pathname);
const valid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce);
if(valid&&window.opener)button.disabled=false;
else statusLine.textContent='오로 AI 사무실에서 연결 창을 다시 열어 주세요.';
form.addEventListener('submit',async e=>{
 e.preventDefault();
 const input=form.elements.estimate.value, estimateId=Number(input);
 if(!valid||button.disabled||!window.opener||window.opener.closed||!form.elements.consent.checked||!form.reportValidity()||String(estimateId)!==input)return;
 button.disabled=true;
 statusLine.textContent='로그인과 견적 접근 권한을 확인하고 있습니다.';
 try{
  const response=await fetch('/api/office-prices',{method:'POST',mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/json','x-oro-bridge':'1'},body:JSON.stringify({action:'grant',estimateId})});
  if(!response.ok){
   statusLine.textContent=response.status===401?'ERP에 로그인한 뒤 다시 시도하세요.':response.status===403||response.status===404?'견적 ID와 소속 회사의 조회 권한을 확인하세요.':'잠시 후 다시 시도하세요.';
   button.disabled=false;return;
  }
  const {grant,expires}=await response.json();
  if(!grant||!Number.isSafeInteger(expires)||expires<=Date.now()||window.opener.closed)throw new Error();
  window.opener.postMessage({type:'ORO-PRICES-199',nonce,grant,estimateId,expires},'${OFFICE}');
  statusLine.textContent='승인 정보를 보냈습니다. 사무실에서 연결 결과를 확인하세요.';
 }catch{statusLine.textContent='보내지 못했습니다. 사무실에서 연결 창을 다시 열어 주세요.';button.disabled=false;}
});
</script></body></html>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": csp } });
}

type Row = Record<string, unknown>;
type Item = {
  trade: string; name: string; spec: string; unit: string; sku: string;
  material: string; vendor: string; priceDate: string; priceSource: string; price: string;
};
const record = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const raw = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const unsafe = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>|@]|^[=+\-]|(?:https?:|www\.|javascript:|tel:)|(?:\+82[ .-]?)?0?1[016789][ .-]?\d{3,4}[ .-]?\d{4}\b|\b0\d{1,2}[- .]\d{3,4}[- .]\d{4}\b|\d{6}[- ]?[1-8]\d{6}|\d+동\s*\d+호|ORO-[a-f0-9]{8}/i;
function text(value: unknown) {
  const s = raw(value);
  return s.length <= 120 && !unsafe.test(s.normalize("NFKC")) ? s : "";
}
function code(value: unknown) {
  const s = text(value);
  return /^[a-zA-Z0-9가-힣][a-zA-Z0-9가-힣._/ -]*$/.test(s) && !/^(?:미정|미확인|보류|없음|TBD|N\/A)$/i.test(s) ? s : "";
}
function amount(value: unknown) {
  const s = raw(value);
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0{1,6})?\s*원?$/.test(s)) return "";
  const price = Number(s.replace(/[,\s원]/g, ""));
  return Number.isSafeInteger(price) && price > 0 && price <= 1e12 ? String(price) : "";
}
function date(value: unknown) {
  const s = raw(value);
  if (!/^20\d\d-\d\d-\d\d$/.test(s)) return "";
  const n = Date.parse(s);
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === s &&
    s <= new Date(Date.now() + 32400000).toISOString().slice(0, 10) ? s : "";
}
function projected(r: Row, source: string, fallback = ""): Item | null {
  let invalid = false;
  function one(f: (x: unknown) => string, ...keys: string[]) {
    const values = keys.filter(k => r[k] != null && r[k] !== "").map(k => f(r[k]));
    if (values.some(v => !v || v !== values[0])) invalid = true;
    return values[0] || "";
  }
  const sku = one(code, "sku", "SKU", "productNameCode", "productCode", "productNumber", "product", "제품번호") || fallback;
  const unit = one(text, "unit", "단위");
  const name = one(text, "category", "name", "품명");
  if (!sku || !unit || !name) return null;
  const item = {
    sku, name, unit,
    trade: one(text, "processGroup", "trade", "공종"),
    spec: one(text, "spec", "규격"),
    material: one(code, "materialCode", "materialNumber", "material", "자재번호"),
    vendor: one(text, "vendor", "supplier", "거래처"),
    priceDate: one(date, "priceDate", "effectiveDate", "priceAsOf", "단가기준일", "기준일"),
    priceSource: source,
    price: one(amount, "materialUnitPrice", "unitPrice", "자재단가"),
  };
  if (invalid || (fallback && sku !== fallback)) item.price = item.priceDate = "";
  return item;
}
const nameKey = (v: unknown) => text(v).replace(/\s+/g, "");
function prices(estimate: Row) {
  const items: Item[] = [];
  const rows = typeof estimate.items === "string" ? JSON.parse(estimate.items || "[]") : estimate.items ?? [];
  const list = estimate.materials ?? [], groups = estimate.added ?? {};
  if (!Array.isArray(rows) || !Array.isArray(list) || !record(groups) || list.length > 300) throw Error();
  const orders: Row[] = [];
  for (const group of Object.values(groups)) {
    if (!Array.isArray(group)) throw Error();
    for (const row of group) if (record(row) && raw(row.spec)) orders.push(row);
  }
  // A specification alone is not a SKU. Accept an exact product code from
  // this estimate's material list only when the order name and amount agree.
  const byCode = (sku: string) => list.filter(r => record(r) && code(r.product_name_code) === sku);
  const bySpec = (sku: string) => orders.filter(r => raw(r.spec) === sku);
  for (const r of rows) {
    if (!record(r)) continue;
    const item = projected(r, "ERP 견적 품목");
    if (item) items.push(item);
  }
  for (const r of list) {
    if (!record(r)) continue;
    const sku = code(r.product_name_code);
    if (!sku) continue;
    const matching = bySpec(sku);
    const order = matching[0];
    if (!order || !nameKey(r.item_name) || nameKey(order.category) !== nameKey(r.item_name)) continue;
    const item = projected(order, "ERP 자재리스트·자재발주", sku);
    if (!item || item.sku !== sku) continue;
    if (matching.length !== 1 || byCode(sku).length !== 1 || !amount(r.remarks) ||
        amount(r.remarks) !== item.price || !/^\d+(?:\.\d+)?$/.test(raw(order.qty)) || Number(order.qty) <= 0) {
      item.price = item.priceDate = "";
    }
    const existing = items.filter(e => e.sku === item.sku);
    if (!existing.length) items.push(item);
    else for (const e of existing) {
      if (e.unit !== item.unit || nameKey(e.name) !== nameKey(item.name) || e.price !== item.price ||
          (e.priceDate && item.priceDate && e.priceDate !== item.priceDate)) {
        e.price = e.priceDate = "";
      } else e.priceSource = "ERP 견적 품목·자재리스트·자재발주";
    }
  }
  if (items.length > 300) throw Error();
  const seen = new Map<string, Item>();
  for (const item of items) {
    const prior = seen.get(item.sku);
    if (prior) prior.price = prior.priceDate = item.price = item.priceDate = "";
    seen.set(item.sku, item);
  }
  return { estimateId: estimate.id, quoteDate: date(estimate.quote_date), items };
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  if (url.origin !== ERP || url.search || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return fail(400);
  let body: unknown;
  try {
    if (Number(request.headers.get("content-length")) > 4096) return fail(413);
    const s = await request.text();
    if (s.length > 4096) return fail(413);
    body = JSON.parse(s);
  } catch { return fail(400); }
  if (!record(body)) return fail(400);
  const origin = request.headers.get("origin"), source = request.headers.get("sec-fetch-site");
  try {
    if (body.action === "grant") {
      if (origin !== ERP || request.headers.get("x-oro-bridge") !== "1" || (source && source !== "same-origin")) return fail(403);
      if (Object.keys(body).length !== 2 || !positive(body.estimateId)) return fail(400);
      const who = await drawingOwner().catch(() => null);
      if (!who || !positive(who.company) || !positive(who.employee)) return fail(401);
      const found = await sql`
        SELECT e.id FROM estimates e
        JOIN company_pics p ON p.company_id = e.company_id
        WHERE e.id = ${body.estimateId} AND e.company_id = ${who.company} AND p.id = ${who.employee}
        LIMIT 1`;
      if (found.rows[0]?.id !== body.estimateId) return fail(403);
      const expires = (Math.floor(Date.now() / 1000) + duration) * 1000;
      const grant = await encode({ secret: secret(), maxAge: duration,
        token: { scope, aud: OFFICE, company: who.company, employee: who.employee, estimate: body.estimateId, expires } });
      return Response.json({ grant, estimateId: body.estimateId, expires }, { headers });
    }
    if (body.action !== "prices" || Object.keys(body).length !== 2 || typeof body.grant !== "string" || body.grant.length > 3072) return fail(400);
    if ((origin && origin !== OFFICE) || source || request.headers.has("cookie")) return fail(403);
    const token = await decode({ secret: secret(), token: body.grant }).catch(() => null);
    if (!token || token.scope !== scope || token.aud !== OFFICE || !positive(token.company) || !positive(token.employee) ||
        !positive(token.estimate) || typeof token.expires !== "number" || !Number.isSafeInteger(token.expires) ||
        token.expires <= Date.now() || token.expires > Date.now() + duration * 1000) return fail(401);
    // One snapshot. Only the scoped item arrays are selected, never contact
    // fields, delivery instructions, files, the estimate index or its cleanup.
    const result = await sql`
      SELECT e.id, e.estimate_date::text AS quote_date, e.items,
        (SELECT json_agg(lines) FROM (
          SELECT item_name, product_name_code, remarks
          FROM site_material_list_items
          WHERE company_id = e.company_id AND estimate_id = e.id AND product_name_code <> ''
          ORDER BY sort_order, id LIMIT 301
        ) lines) AS materials,
        (SELECT d.data_json::jsonb -> 'addedRowsByLabel' FROM material_order_drafts d
          WHERE d.company_id = e.company_id AND d.estimate_id = e.id LIMIT 1) AS added
      FROM estimates e JOIN company_pics p ON p.company_id = e.company_id
      WHERE e.id = ${token.estimate} AND e.company_id = ${token.company} AND p.id = ${token.employee}
      LIMIT 1`;
    const row = result.rows[0];
    if (!row || row.id !== token.estimate) return fail(403);
    try { return Response.json(prices(row), { headers }); } catch { return fail(422); }
  } catch { return fail(503); }
}
