import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { sql } from "@vercel/postgres";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { encode, decode } from "next-auth/jwt";
import { drawingOwner, driveCookieOptions, driveSecret } from "@/lib/wall-drawing-session";

export const dynamic = "force-dynamic";
const flowCookie = "wall-drive-connect";
const scopes = "openid email https://www.googleapis.com/auth/drive.file";
type Owner = { company: number; employee: number };
const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
function json(body: object, status = 200) { return NextResponse.json(body, { status, headers: noStore }); }
function context(owner: Owner) { return owner.company + "/" + owner.employee; }
function encryptionKey() { return createHash("sha256").update("wall-drive:refresh:" + driveSecret()).digest(); }
function seal(value: string, owner: Owner) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(context(owner)));
  const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), bytes].map(b => b.toString("base64url")).join(".");
}
function unseal(value: string, owner: Owner) {
  const [iv, tag, bytes] = value.split(".").map(part => Buffer.from(part, "base64url"));
  const cipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(context(owner)));
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(bytes), cipher.final()]).toString("utf8");
}
function client() {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!id || !secret) throw new Error("OAuth configuration missing");
  return { id, secret };
}
function callback(request: Request) {
  return new URL("/api/wall-drive/callback", process.env.NEXT_PUBLIC_APP_URL || request.url).href;
}
async function exchange(params: Record<string, string>) {
  const { id, secret } = client();
  return fetch("https://oauth2.googleapis.com/token", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: id, client_secret: secret }) });
}
function finished(message: string, status: number) {
  const response = new NextResponse(message + "\n이 탭을 닫고 월스튜디오로 돌아가세요.", { status, headers: { ...noStore, "Content-Type": "text/plain; charset=utf-8" } });
  response.cookies.delete(flowCookie);
  return response;
}
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  try {
    const owner = await drawingOwner();
    if (!owner) return json({ error: "ERP에 다시 로그인해 주세요." }, 401);
    if (!new URL(request.url).pathname.endsWith("/callback")) {
      const result = await sql`SELECT email FROM wall_drive_accounts WHERE company_id=${owner.company} AND employee_id=${owner.employee}`;
      return json({ email: result.rows[0]?.email ?? null });
    }
    const token = (await cookies()).get(flowCookie)?.value;
    const flow = token ? await decode({ token, secret: "drive-flow:" + driveSecret() }).catch(() => null) : null;
    if (!flow || flow.owner !== context(owner) || typeof flow.verifier !== "string" || flow.state !== params.get("state")) return finished("연결 요청이 만료되었습니다. 월스튜디오에서 다시 연결하세요.", 403);
    const code = params.get("code");
    if (!code) return finished("구글 드라이브 연결을 취소했습니다.", 400);
    const result = await exchange({ code, code_verifier: flow.verifier, grant_type: "authorization_code", redirect_uri: callback(request) });
    if (!result.ok) {
      const failure = await result.json().catch(() => ({}));
      const allowed = ["invalid_client", "unauthorized_client", "invalid_grant", "invalid_request", "redirect_uri_mismatch", "access_denied", "temporarily_unavailable", "server_error"];
      const reason = allowed.includes(failure.error) ? failure.error : "token_exchange_failed";
      console.warn("Wall Drive OAuth exchange failed", { status: result.status, reason });
      return finished("구글 승인 처리 실패 (" + reason + "). ERP 관리자에게 이 오류명만 전달해 주세요.", 400);
    }
    const grant = await result.json();
    if (!grant.refresh_token || !String(grant.scope).split(" ").includes("https://www.googleapis.com/auth/drive.file")) return finished("도면 파일 접근을 승인한 뒤 다시 연결하세요.", 400);
    const user = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: "Bearer " + grant.access_token }, cache: "no-store" });
    if (!user.ok) return finished("구글 계정을 확인할 수 없습니다.", 400);
    const identity = await user.json();
    if (typeof identity.sub !== "string" || typeof identity.email !== "string" || !identity.email_verified) return finished("구글 계정을 확인할 수 없습니다.", 400);
    const encrypted = seal(grant.refresh_token, owner);
    const saved = await sql`INSERT INTO wall_drive_accounts (company_id, employee_id, google_id, email, refresh_cipher)
      VALUES (${owner.company}, ${owner.employee}, ${identity.sub}, ${identity.email}, ${encrypted})
      ON CONFLICT (company_id, employee_id) DO UPDATE SET refresh_cipher=EXCLUDED.refresh_cipher, email=EXCLUDED.email
      WHERE wall_drive_accounts.google_id=EXCLUDED.google_id RETURNING email`;
    if (!saved.rows.length) return finished("이미 다른 드라이브가 연결돼 있습니다. 월스튜디오에서 연결을 해제한 뒤 다시 시도하세요.", 409);
    return finished("구글 드라이브를 연결했습니다.", 200);
  } catch { return json({ error: "구글 드라이브 연결 설정을 확인해 주세요." }, 503); }
}
export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "허용되지 않은 요청입니다." }, 403);
  try {
    const owner = await drawingOwner();
    if (!owner) return json({ error: "ERP에 다시 로그인해 주세요." }, 401);
    const { action } = await request.json();
    if (action === "connect") {
      const state = randomBytes(24).toString("base64url");
      const verifier = randomBytes(40).toString("base64url");
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({ client_id: client().id, redirect_uri: callback(request), response_type: "code",
        scope: scopes, access_type: "offline", prompt: "consent select_account", state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" }).toString();
      const response = json({ url: url.href });
      const token = await encode({ secret: "drive-flow:" + driveSecret(), maxAge: 600, token: { owner: context(owner), state, verifier } });
      response.cookies.set(flowCookie, token, { ...driveCookieOptions, maxAge: 600 });
      return response;
    }
    if (action === "disconnect") {
      await sql`DELETE FROM wall_drive_accounts WHERE company_id=${owner.company} AND employee_id=${owner.employee}`;
      return json({ ok: true });
    }
    if (action !== "token") return json({ error: "알 수 없는 요청입니다." }, 400);
    const rows = await sql`SELECT refresh_cipher, email FROM wall_drive_accounts WHERE company_id=${owner.company} AND employee_id=${owner.employee}`;
    const row = rows.rows[0];
    if (!row) return json({ error: "구글 드라이브를 먼저 연결하세요." }, 409);
    const result = await exchange({ grant_type: "refresh_token", scope: scopes, refresh_token: unseal(row.refresh_cipher, owner) });
    if (!result.ok) return json({ error: "구글 드라이브 연결을 다시 승인해 주세요." }, 403);
    const grant = await result.json();
    return json({ access: grant.access_token, email: row.email, appId: client().id.split("-")[0], pickerKey: process.env.GOOGLE_PICKER_API_KEY || "" });
  } catch { return json({ error: "구글 드라이브 연결 설정을 확인해 주세요." }, 503); }
}
