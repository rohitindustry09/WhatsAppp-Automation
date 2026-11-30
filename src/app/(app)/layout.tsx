import { AppFrame } from "@/components/shell/AppFrame";
import { getWorkspace } from "@/lib/workspace";

// Every page here reads the database, so none is built ahead of time (a build has no database to read).
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const workspace = await getWorkspace();
  return <AppFrame workspaceName={workspace.name}>{children}</AppFrame>;
}
