import { createAdminToken } from "@/lib/admin-auth";

function readArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const exact = process.argv.find((item) => item.startsWith(prefix));
  if (exact) {
    return exact.slice(prefix.length);
  }

  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0) {
    return process.argv[index + 1];
  }

  return undefined;
}

function parseExpiresAt(daysRaw: string | undefined): Date | null | undefined {
  if (daysRaw === undefined) {
    return undefined;
  }

  const days = Number(daysRaw);
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error("--expires-days must be a positive number");
  }

  const date = new Date(Date.now() + Math.floor(days * 24 * 60 * 60 * 1000));
  return date;
}

async function main() {
  const label = readArg("label");
  const expiresAt = parseExpiresAt(readArg("expires-days"));

  const created = await createAdminToken({
    label,
    expiresAt: expiresAt ?? null,
  });

  console.log("Admin token created");
  console.log(`id: ${created.id}`);
  console.log(`token: ${created.token}`);
  if (expiresAt) {
    console.log(`expiresAt: ${expiresAt.toISOString()}`);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  console.error(`Failed to create admin token: ${message}`);
  process.exit(1);
});

