import { db } from "./db";
import { DEFAULT_AUTOMATIONS } from "./automation-defaults";

let defaultsEnsured = false;

/**
 * Adds any default automation the workspace doesn't have yet. Workspaces created before a default
 * existed (e.g. the greeting) get it on the next start; edits to existing automations are never touched.
 */
async function ensureDefaultAutomations(workspaceId: string) {
  if (defaultsEnsured) return;
  const existing = await db.automation.findMany({ where: { workspaceId }, select: { key: true } });
  const have = new Set(existing.map((a) => a.key));
  for (const automation of DEFAULT_AUTOMATIONS) {
    if (have.has(automation.key)) continue;
    // A concurrent process may have just created it (unique per workspace + key): that is fine.
    await db.automation.create({ data: { ...automation, workspaceId } }).catch(() => undefined);
  }
  defaultsEnsured = true;
}

/** v1 is single-workspace: lazily create the one workspace with its default automations. */
export async function getWorkspace() {
  const existing = await db.workspace.findFirst();
  if (existing) {
    await ensureDefaultAutomations(existing.id);
    return existing;
  }

  const created = await db.workspace.create({
    data: {
      name: "The Brass Town",
      automations: { create: DEFAULT_AUTOMATIONS },
      whatsapp: { create: {} },
    },
  });
  defaultsEnsured = true;
  return created;
}
