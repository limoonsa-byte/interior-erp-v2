import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { encode, decode } from "next-auth/jwt";
import { getCompanyFromCookie } from "./company-cookie";

const cookie = "wall-drive-session";
const age = 7 * 86400;
export function driveSecret() {
  const secret = process.env.NEXTAUTH_SECRET || process.env.GOOGLE_CLIENT_SECRET;
  if (!secret) throw new Error("구글 드라이브 인증 설정을 확인해 주세요.");
  return secret;
}
export const driveCookieOptions = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

export async function setDrawingSession(response: NextResponse, company: number, employee: number) {
  if (!process.env.NEXTAUTH_SECRET && !process.env.GOOGLE_CLIENT_SECRET) return;
  const token = await encode({ secret: cookie + ":" + driveSecret(), maxAge: age, token: { company, employee } });
  response.cookies.set(cookie, token, { ...driveCookieOptions, maxAge: age });
}
export async function drawingOwner() {
  const token = (await cookies()).get(cookie)?.value;
  const company = await getCompanyFromCookie();
  if (!company?.picId || !token) return null;
  const identity = await decode({ token, secret: cookie + ":" + driveSecret() }).catch(() => null);
  if (identity?.company !== company.id || identity?.employee !== company.picId) return null;
  return { company: company.id, employee: company.picId };
}
