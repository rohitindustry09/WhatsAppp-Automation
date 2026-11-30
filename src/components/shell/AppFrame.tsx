"use client";

import "./shell.css";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useApi } from "@/lib/use-api";
import { Icon } from "@/components/ui/Icon";
import { CommandPalette } from "./CommandPalette";
import { NAV_SECTIONS, activeNavUrl, type NavItem } from "./navItems";
import { ThemeToggle } from "./ThemeToggle";
import { useSidebarCollapsed } from "./useSidebarCollapsed";

const WA_LABEL: Record<string, string> = {
  CONNECTED: "WhatsApp connected",
  WAITING_QR: "Waiting for QR scan",
  CONNECTING: "Starting WhatsApp…",
  RECONNECTING: "Reconnecting…",
  IDLE: "WhatsApp not linked",
  LOGGED_OUT: "WhatsApp logged out",
  STOPPED: "Worker offline",
};

/**
 * The app shell, WhatsApp Web style: an icon rail (search, navigation, theme, account menu) with the page
 * beside it, edge to edge. The rail opens to show labels (button or Ctrl/⌘ B); on a phone it becomes a
 * slide-in drawer. The Chats item carries the unread count.
 */
export function AppFrame({ workspaceName, children }: { workspaceName: string; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  // Groups the user opened or closed by hand; a group whose page is open always shows open.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const nav = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const { data: wa } = useApi<{ status: string }>("/api/whatsapp", 5000);
  const waStatus = wa?.status ?? "IDLE";
  const { data: unread } = useApi<{ conversations: unknown[] }>("/api/conversations?filter=unread", 8000);
  const unreadCount = unread?.conversations.length ?? 0;

  const current = activeNavUrl(pathname);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  // Ctrl/⌘ K opens search, Ctrl/⌘ B collapses the sidebar, Escape closes the drawer and menu.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (modifier && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleCollapsed();
      } else if (event.key === "Escape") {
        setDrawerOpen(false);
        setMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleCollapsed]);

  // Close the account menu on an outside click.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  // The brass marker follows the open page, and keeps following while a group opens or the sidebar collapses.
  const toggledKey = JSON.stringify(toggled);
  useEffect(() => {
    const place = () => {
      const el = nav.current;
      const active = el?.querySelector<HTMLElement>('.shell-item[data-active="true"], .shell-subitem[data-active="true"]');
      if (!el || !active) {
        el?.style.setProperty("--pill-o", "0");
        return;
      }
      const top = active.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      el.style.setProperty("--pill-y", `${top + active.offsetHeight / 2 - 8}px`);
      el.style.setProperty("--pill-o", "1");
    };
    place();
    // Enable the marker's glide only after its first placement, so it appears in place on load.
    const ready = requestAnimationFrame(() => nav.current?.setAttribute("data-ready", ""));
    const timer = window.setTimeout(place, 380); // after a group has finished opening
    return () => {
      cancelAnimationFrame(ready);
      window.clearTimeout(timer);
    };
  }, [current, toggledKey, collapsed]);

  const isGroupOpen = (item: NavItem): boolean => {
    const containsCurrent = Boolean(current && (item.url === current || item.children?.some((child) => child.url === current)));
    return toggled[item.url] ?? containsCurrent;
  };

  async function signOut() {
    await fetch("/api/login", { method: "DELETE" });
    router.replace("/login");
    router.refresh();
  }

  const initials = workspaceName.slice(0, 2).toUpperCase();

  return (
    <div className="shell">
      <aside className="shell-sidebar" data-open={drawerOpen} aria-label="Sidebar">
        <div className="shell-top">
          <button
            type="button"
            className="shell-icon-button shell-collapse"
            onClick={toggleCollapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            title={`${collapsed ? "Expand" : "Collapse"} sidebar (Ctrl B)`}
          >
            <Icon name="sidebar" />
          </button>
          <button type="button" className="shell-search" onClick={() => setPaletteOpen(true)} aria-label="Search pages (Ctrl K)" title="Search (Ctrl K)">
            <span className="shell-item-icon">
              <Icon name="search" />
            </span>
            <span className="shell-search-label">Search</span>
            <kbd className="shell-kbd">Ctrl K</kbd>
          </button>
        </div>

        <nav ref={nav} className="shell-nav" aria-label="Main navigation">
          <div className="shell-pill" aria-hidden="true" />
          {NAV_SECTIONS.map((section) => (
            <div key={section.id} className="shell-section">
              {section.title && <div className="shell-section-title">{section.title}</div>}
              <ul className="shell-list">
                {section.items.map((item) => {
                  const open = isGroupOpen(item);
                  const isActive = current === item.url;
                  const hasChildren = Boolean(item.children?.length);
                  return (
                    <li key={item.url}>
                      <div className="shell-row">
                        <Link
                          href={item.url}
                          className="shell-item"
                          data-active={isActive}
                          aria-current={isActive ? "page" : undefined}
                          title={item.label}
                          onClick={closeDrawer}
                        >
                          <span className="shell-item-icon">
                            <Icon name={item.icon} />
                          </span>
                          <span className="shell-item-label">{item.label}</span>
                          {item.url === "/inbox" && unreadCount > 0 && (
                            <span className="shell-badge" aria-label={`${unreadCount} unread chats`}>
                              {unreadCount > 99 ? "99+" : unreadCount}
                            </span>
                          )}
                        </Link>
                        {hasChildren && (
                          <button
                            type="button"
                            className="shell-chevron"
                            aria-expanded={open}
                            aria-label={`${open ? "Collapse" : "Expand"} ${item.label}`}
                            onClick={() => setToggled((prev) => ({ ...prev, [item.url]: !open }))}
                          >
                            <span className="shell-chevron-icon" data-open={open}>
                              <Icon name="chevron" size={16} />
                            </span>
                          </button>
                        )}
                      </div>
                      {hasChildren && (
                        // Always rendered and opened with a height transition, so a group glides open instead of popping in.
                        // `inert` keeps a closed group out of reach of the keyboard.
                        <div className="shell-sub-wrap" data-open={open}>
                          <div className="shell-sub-clip">
                            <ul className="shell-sublist" inert={!open}>
                              {item.children?.map((child) => (
                                <li key={child.url + child.label}>
                                  <Link
                                    href={child.url}
                                    className="shell-subitem"
                                    data-active={current === child.url}
                                    aria-current={current === child.url ? "page" : undefined}
                                    onClick={closeDrawer}
                                  >
                                    {child.label}
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="shell-bottom">
          <ThemeToggle />
          <div className="shell-account" ref={menuRef}>
            {menuOpen && (
              <div className="shell-menu card pop" role="menu">
                <Link href="/connect" role="menuitem" className="shell-menu-item" onClick={() => { setMenuOpen(false); closeDrawer(); }}>
                  <Icon name="link" size={16} /> Connections
                </Link>
                <button type="button" role="menuitem" className="shell-menu-item" onClick={signOut}>
                  <Icon name="logout" size={16} /> Sign out
                </button>
              </div>
            )}
            <button
              type="button"
              className="shell-store"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title={workspaceName}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span className="shell-avatar" aria-hidden="true">
                {initials}
              </span>
              <span className="shell-store-text">
                <span className="shell-store-name">{workspaceName}</span>
                <span className="shell-store-domain">
                  <span className="shell-status-dot" data-on={waStatus === "CONNECTED"} aria-hidden="true" />
                  {WA_LABEL[waStatus] ?? waStatus}
                </span>
              </span>
              <span className="shell-store-more">
                <Icon name="more" size={16} />
              </span>
            </button>
          </div>
        </div>
      </aside>

      {drawerOpen && <button type="button" className="shell-backdrop" aria-label="Close menu" onClick={closeDrawer} />}

      <div className="shell-main">
        <div className="shell-mobilebar">
          <button type="button" className="shell-icon-button" onClick={() => setDrawerOpen(true)} aria-label="Open menu" aria-expanded={drawerOpen}>
            <span className="shell-hamburger" aria-hidden="true" />
          </button>
        </div>
        <main className="shell-panel" id="main-content">
          {/* Keyed by the page, so every navigation replays the entrance. */}
          <div className="shell-content" key={pathname}>
            {children}
          </div>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
