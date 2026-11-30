import { AppFrame } from "@/components/shell/AppFrame";
import { getWorkspace } from "@/lib/workspace";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const workspace = await getWorkspace();
  return <AppFrame workspaceName={workspace.name}>{children}</AppFrame>;
}
