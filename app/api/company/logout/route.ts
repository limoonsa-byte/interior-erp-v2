import { NextResponse } from "next/server";

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response(null, { status: 403 });
  const response = NextResponse.json({ ok: true });
  for (const cookie of ["company", "wall-drive-session", "wall-drive-connect"]) response.cookies.delete(cookie);
  return response;
}
