"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  BarChart2,
  History,
  LayoutDashboard,
  Package,
  Palette,
  Printer,
  Settings,
} from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { SpoolMark } from "@/components/brand/SpoolMark";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { UserMenu } from "./UserMenu";

const navItems = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/dashboard/printers", label: "Printers", icon: Printer },
  { href: "/dashboard/prints", label: "Print Jobs", icon: History },
  { href: "/dashboard/filaments", label: "Filaments", icon: Palette },
  { href: "/dashboard/spools", label: "Spools", icon: Package },
  { href: "/dashboard/analytics", label: "Analytics", icon: BarChart2 },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];

export function AppSidebar() {
  const pathname = usePathname();
  const { setOpenMobile, isMobile, state } = useSidebar();
  const reducedMotion = useReducedMotion();
  const closeMobile = () => setOpenMobile(false);

  const menuRef = useRef<HTMLUListElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLLIElement | null>>({});
  const [pill, setPill] = useState<{ y: number; height: number } | null>(null);

  const activeHref =
    navItems.find((item) =>
      item.href === "/dashboard"
        ? pathname === "/dashboard"
        : pathname.startsWith(item.href),
    )?.href ?? null;

  const measurePill = useCallback(() => {
    if (isMobile) {
      setPill(null);
      return;
    }
    const menu = menuRef.current;
    const activeItem = activeHref ? itemRefs.current[activeHref] : null;
    if (!menu || !activeItem) {
      setPill(null);
      return;
    }
    const height = activeItem.offsetHeight;
    if (height <= 0) return;
    const y = activeItem.offsetTop;
    setPill((prev) =>
      prev && prev.y === y && prev.height === height ? prev : { y, height },
    );
  }, [activeHref, isMobile]);

  useLayoutEffect(() => {
    // Remeasure after route or sidebar state changes; the pill is mounted only
    // after the first measurement, so the initial position never slides in.
    void state;
    measurePill();
  }, [measurePill, pathname, state]);

  useEffect(() => {
    if (isMobile) return;
    const menu = menuRef.current;
    if (!menu) return;
    const observer = new ResizeObserver(() => measurePill());
    observer.observe(menu);
    const activeItem = activeHref ? itemRefs.current[activeHref] : null;
    if (activeItem) observer.observe(activeItem);
    window.addEventListener("resize", measurePill);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measurePill);
    };
  }, [activeHref, isMobile, measurePill]);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              render={<Link href="/dashboard" />}
              onClick={closeMobile}
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-primary/15 text-primary ring-1 ring-primary/20">
                <SpoolMark className="size-5!" />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">Open Print</span>
                <span className="truncate text-xs text-muted-foreground">
                  Dashboard
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu
              ref={menuRef}
              className="relative"
              data-active-pill={!isMobile && pill ? "true" : undefined}
            >
              {!isMobile && pill ? (
                <li
                  aria-hidden="true"
                  data-slot="sidebar-active-pill"
                  className="opd-sidebar-pill pointer-events-none absolute inset-x-0 top-0 z-0 rounded-md bg-primary/10"
                  style={{
                    height: pill.height,
                    transform: `translate3d(0, ${pill.y}px, 0)`,
                    transition: reducedMotion ? "none" : undefined,
                  }}
                />
              ) : null}
              {navItems.map((item) => {
                const isActive = item.href === activeHref;
                return (
                  <SidebarMenuItem
                    key={item.href}
                    ref={(node) => {
                      if (node) itemRefs.current[item.href] = node;
                      else delete itemRefs.current[item.href];
                    }}
                    className="relative z-10"
                  >
                    <SidebarMenuButton
                      render={<Link href={item.href} />}
                      isActive={isActive}
                      tooltip={item.label}
                      onClick={closeMobile}
                    >
                      <item.icon />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <UserMenu />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
