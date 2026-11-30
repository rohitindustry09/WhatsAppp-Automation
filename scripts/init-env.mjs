// Creates .env with freshly generated secrets (never overwrites an existing .env).
import { existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

if (existsSync(".env")) {
  console.log(".env already exists, leaving it alone");
  process.exit(0);
}

writeFileSync(
  ".env",
  [
    'DATABASE_URL="file:./dev.db"',
    `ENCRYPTION_KEY=${randomBytes(32).toString("hex")}`,
    `SESSION_SECRET=${randomBytes(24).toString("hex")}`,
    `ADMIN_PASSWORD=${randomBytes(9).toString("base64url")}`,
    "SHOPIFY_WEBHOOK_SECRET=",
    "DEFAULT_COUNTRY_CODE=91",
    "CAMPAIGN_DAILY_CAP=200",
    "",
  ].join("\n"),
);
console.log(".env created. Open it to see your ADMIN_PASSWORD.");
