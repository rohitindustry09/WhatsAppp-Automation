import type { IconName } from "@/components/ui/Icon";

export interface NavLeaf {
  url: string;
  label: string;
}

export interface NavItem extends NavLeaf {
  icon: IconName;
  /** Sub-pages, shown under the item when it is open. */
  children?: NavLeaf[];
}

export interface NavSection {
  id: string;
  /** Heading above the section; the first section has none. */
  title?: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    id: "main",
    items: [
      { url: "/inbox", label: "Chats", icon: "chat" },
      { url: "/orders", label: "Orders & COD", icon: "orders" },
      {
        url: "/contacts",
        label: "Customers",
        icon: "users",
        children: [
          { url: "/contacts", label: "Contacts" },
          { url: "/broadcasts", label: "Broadcasts" },
          { url: "/review-requests", label: "Review requests" },
        ],
      },
      { url: "/products", label: "Catalogue", icon: "box" },
      { url: "/overview", label: "Overview", icon: "home" },
    ],
  },
  {
    id: "automate",
    title: "Automate",
    items: [
      { url: "/automations", label: "Order messages", icon: "zap" },
      { url: "/test-chat", label: "Test chat", icon: "send" },
      { url: "/learning", label: "Learning", icon: "zap" },
    ],
  },
  {
    id: "setup",
    title: "Setup",
    items: [{ url: "/connect", label: "Connections", icon: "link" }],
  },
];

export interface FlatNavEntry {
  url: string;
  label: string;
  /** Parent item or section a sub-page lives under, for "Customers › Broadcasts" style search results. */
  group: string;
}

/** Every page in the navigation as one list, used by search and to work out which item is current. */
export function flattenNav(): FlatNavEntry[] {
  const entries: FlatNavEntry[] = [];
  for (const section of NAV_SECTIONS) {
    for (const item of section.items) {
      entries.push({ url: item.url, label: item.label, group: section.title ?? "" });
      for (const child of item.children ?? []) {
        if (child.url === item.url) continue;
        entries.push({ url: child.url, label: child.label, group: item.label });
      }
    }
  }
  return entries;
}

/** The nav URL that best matches the path: an exact match, else the longest URL the path sits under. */
export function activeNavUrl(pathname: string): string | null {
  let best: string | null = null;
  for (const entry of flattenNav()) {
    const matches = pathname === entry.url || (entry.url !== "/" && pathname.startsWith(`${entry.url}/`));
    if (matches && (best === null || entry.url.length > best.length)) best = entry.url;
  }
  return best;
}
