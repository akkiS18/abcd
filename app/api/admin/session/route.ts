import { NextResponse } from "next/server";

import {
  ADMIN_SESSION_COOKIE,
  extractAdminToken,
  validateAdminToken,
} from "@/lib/admin-auth";

const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 8;

function clearSessionCookie(response: NextResponse) {
  response.cookies.set({
    name: ADMIN_SESSION_COOKIE,
    value: "",
    path: "/",
    maxAge: 0,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
}

export async function GET(request: Request) {
  const token = extractAdminToken(request);
  if (!token) {
    const response = NextResponse.json({ ok: false, authenticated: false }, { status: 200 });
    clearSessionCookie(response);
    return response;
  }

  const auth = await validateAdminToken(token);
  if (!auth.ok) {
    const response = NextResponse.json({ ok: false, authenticated: false }, { status: 200 });
    clearSessionCookie(response);
    return response;
  }

  return NextResponse.json({ ok: true, authenticated: true }, { status: 200 });
}

export async function POST(request: Request) {
  let payload: { token?: string } = {};
  try {
    payload = (await request.json()) as { token?: string };
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const token = payload.token?.trim();
  if (!token) {
    return NextResponse.json({ ok: false, error: "token is required" }, { status: 400 });
  }

  const auth = await validateAdminToken(token);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const response = NextResponse.json({ ok: true, authenticated: true }, { status: 200 });
  response.cookies.set({
    name: ADMIN_SESSION_COOKIE,
    value: encodeURIComponent(token),
    path: "/",
    maxAge: COOKIE_MAX_AGE_SECONDS,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });

  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true }, { status: 200 });
  clearSessionCookie(response);
  return response;
}
