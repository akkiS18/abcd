import { createHash, randomBytes } from "node:crypto";

import { prisma } from "@/lib/prisma";

const ADMIN_TOKEN_PREFIX = "adm_";
export const ADMIN_SESSION_COOKIE = "admin_session";

export function hashAdminToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateAdminTokenValue(): string {
  return `${ADMIN_TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
}

export async function createAdminToken(params?: {
  label?: string;
  expiresAt?: Date | null;
}): Promise<{ id: string; token: string }> {
  const token = generateAdminTokenValue();
  const tokenHash = hashAdminToken(token);

  const created = await prisma.adminToken.create({
    data: {
      tokenHash,
      label: params?.label?.trim() || null,
      expiresAt: params?.expiresAt ?? null,
    },
    select: {
      id: true,
    },
  });

  return {
    id: created.id,
    token,
  };
}

export function extractBearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization) {
    return null;
  }

  const [scheme, token] = authorization.split(" ");
  if (!scheme || !token || scheme.toLowerCase() !== "bearer") {
    return null;
  }

  const normalized = token.trim();
  return normalized.length > 0 ? normalized : null;
}

export function extractCookieToken(request: Request, cookieName = ADMIN_SESSION_COOKIE): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }

  const cookies = cookieHeader.split(";").map((item) => item.trim());
  const match = cookies.find((item) => item.startsWith(`${cookieName}=`));
  if (!match) {
    return null;
  }

  const value = match.slice(cookieName.length + 1).trim();
  return value.length > 0 ? decodeURIComponent(value) : null;
}

export function extractAdminToken(request: Request): string | null {
  return extractBearerToken(request) ?? extractCookieToken(request);
}

export async function validateAdminToken(
  token: string
): Promise<{ ok: true; tokenId: string } | { ok: false }> {
  const tokenHash = hashAdminToken(token);
  const record = await prisma.adminToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      expiresAt: true,
      revokedAt: true,
    },
  });

  if (!record) {
    return { ok: false };
  }

  if (record.revokedAt) {
    return { ok: false };
  }

  if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
    return { ok: false };
  }

  void prisma.adminToken
    .update({
      where: { id: record.id },
      data: { lastUsedAt: new Date() },
    })
    .catch(() => undefined);

  return { ok: true, tokenId: record.id };
}
