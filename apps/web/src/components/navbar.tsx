"use client";

import { Button } from "@workspace/ui/components/button";
import { cn } from "@workspace/ui/lib/utils";
import { ChevronDown, Menu, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import useSWR from "swr";

import type {
  QueryGlobalSeoSettingsResult,
  QueryNavbarDataResult,
} from "@/lib/sanity/sanity.types";

import { SanityButtons } from "./elements/sanity-buttons";
import { SanityIcon } from "./elements/sanity-icon";
import { Logo } from "./logo";

// Type helpers using utility types
type NavigationData = {
  navbarData: QueryNavbarDataResult;
  settingsData: QueryGlobalSeoSettingsResult;
};

type NavColumn = NonNullable<
  NonNullable<QueryNavbarDataResult>["columns"]
>[number];

type ColumnLink =
  Extract<NavColumn, { type: "column" }>["links"] extends Array<infer T>
    ? T
    : never;

interface MenuLinkProps {
  name: string;
  href: string;
  description?: string;
  icon?: any;
  onClick?: () => void;
}

// Fetcher function
const fetcher = async (url: string): Promise<NavigationData> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Failed to fetch navigation data");
  return response.json();
};

function MenuLink({ name, href, description, icon, onClick }: MenuLinkProps) {
  return (
    <Link
      href={href || "#"}
      onClick={onClick}
      className="group flex items-start gap-3 rounded-xl p-3 transition-colors hover:bg-accent/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
    >
      {icon && (
        <SanityIcon
          icon={icon}
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
      )}
      <div className="grid gap-1">
        <div className="font-medium leading-none group-hover:text-accent-foreground">
          {name}
        </div>
        {description && (
          <div className="text-sm text-muted-foreground line-clamp-2">
            {description}
          </div>
        )}
      </div>
    </Link>
  );
}

function DesktopColumnDropdown({
  column,
}: {
  column: Extract<NavColumn, { type: "column" }>;
}) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="relative group">
      <button
        onMouseEnter={() => setIsOpen(true)}
        onMouseLeave={() => setIsOpen(false)}
        className="flex items-center gap-1 rounded-full px-3 py-2 text-sm font-bold text-muted-foreground transition-colors hover:bg-primary/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
      >
        {column.title}
        <ChevronDown className="size-3 transition-transform group-hover:rotate-180" />
      </button>

      {isOpen && (
        <div
          onMouseEnter={() => setIsOpen(true)}
          onMouseLeave={() => setIsOpen(false)}
          className="absolute left-0 top-full z-50 min-w-[280px] rounded-2xl border border-primary/10 bg-popover/95 p-2 shadow-xl backdrop-blur animate-in fade-in-0 zoom-in-95"
        >
          <div className="grid gap-1">
            {column.links?.map((link: ColumnLink) => (
              <MenuLink
                key={link._key}
                name={link.name || ""}
                href={link.href || "#"}
                description={link.description || ""}
                icon={link.icon}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function DesktopColumnLink({
  column,
}: {
  column: Extract<NavColumn, { type: "link" }>;
}) {
  return (
    <Link
      href={column.href || "#"}
      className="rounded-full px-3 py-2 text-sm font-bold text-muted-foreground transition-colors hover:bg-primary/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
    >
      {column.name}
    </Link>
  );
}

function MobileMenu({ navbarData }: Pick<NavigationData, "navbarData">) {
  const [isOpen, setIsOpen] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const menuId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);

  function toggleDropdown(key: string) {
    setOpenDropdown(openDropdown === key ? null : key);
  }

  const closeMenu = useCallback(() => {
    setIsOpen(false);
    setOpenDropdown(null);
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;

      event.preventDefault();
      closeMenu();
      toggleRef.current?.focus();
    }

    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [isOpen, closeMenu]);

  const { columns, buttons } = navbarData || {};

  return (
    <div
      className="flex md:hidden"
      onBlur={(event) => {
        if (
          isOpen &&
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          closeMenu();
        }
      }}
    >
      {/* Mobile menu button */}
      <Button
        ref={toggleRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-controls={menuId}
        aria-expanded={isOpen}
        onClick={(event) => {
          if (isOpen) {
            closeMenu();
            return;
          }
          event.currentTarget.focus();
          setIsOpen(true);
        }}
      >
        {isOpen ? <X className="size-4" /> : <Menu className="size-4" />}
        <span className="sr-only">Toggle menu</span>
      </Button>

      <nav
        id={menuId}
        aria-label="Mobile navigation"
        hidden={!isOpen}
        className="fixed inset-0 top-16 z-50 bg-background/80 backdrop-blur-sm"
      >
        {isOpen && (
          <div className="fixed left-0 top-16 h-[calc(100vh-4rem)] w-full border-r bg-background p-6 shadow-lg">
            <div className="grid gap-6">
              {/* Navigation items */}
              <div className="grid gap-4">
                {columns?.map((column) => {
                  if (column.type === "link") {
                    return (
                      <Link
                        key={column._key}
                        href={column.href || "#"}
                        onClick={closeMenu}
                        className="flex items-center py-2 text-sm font-medium transition-colors hover:text-primary"
                      >
                        {column.name}
                      </Link>
                    );
                  }

                  if (column.type === "column") {
                    const isDropdownOpen = openDropdown === column._key;
                    return (
                      <div key={column._key} className="grid gap-2">
                        <button
                          type="button"
                          aria-expanded={isDropdownOpen}
                          onClick={() => toggleDropdown(column._key)}
                          className="flex items-center justify-between py-2 text-sm font-medium transition-colors hover:text-primary"
                        >
                          {column.title}
                          <ChevronDown
                            className={cn(
                              "size-3 transition-transform",
                              isDropdownOpen && "rotate-180",
                            )}
                          />
                        </button>
                        {isDropdownOpen && (
                          <div className="grid gap-1 pl-4 border-l-2 border-border">
                            {column.links?.map((link: ColumnLink) => (
                              <MenuLink
                                key={link._key}
                                name={link.name || ""}
                                href={link.href || "#"}
                                description={link.description || ""}
                                icon={link.icon}
                                onClick={closeMenu}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  }

                  return null;
                })}
              </div>

              {/* Action buttons */}
              <div className="grid gap-3 pt-4 border-t">
                <SanityButtons
                  buttons={buttons || []}
                  className="grid gap-3"
                  buttonClassName="w-full justify-center"
                />
              </div>
            </div>
          </div>
        )}
      </nav>
    </div>
  );
}

function NavbarSkeleton() {
  return (
    <header className="sticky top-0 z-40 w-full border-b bg-background/80 backdrop-blur-sm">
      <div className="container mx-auto px-4">
        <div className="flex items-center justify-between">
          {/* Logo skeleton - flexible for different logo shapes */}
          <div className="flex items-center">
            <div className="h-8 w-[120px] rounded bg-muted/50 animate-pulse" />
          </div>

          {/* Desktop nav skeleton - matches nav gap-1 and px-3 py-2 buttons */}
          {/* <nav className="hidden md:flex items-center gap-1">
            {Array.from({ length: 2 }).map((_, i) => (
              <div
                key={`nav-${i}`}
                className="h-9 px-3 py-2 rounded bg-muted/50 animate-pulse min-w-[60px]"
              />
            ))}
          </nav> */}

          {/* Desktop actions skeleton - matches gap-4, ModeToggle (icon button) + SanityButtons */}
          {/* <div className="hidden md:flex items-center gap-4">
            <div className="h-9 w-9 rounded bg-muted/50 animate-pulse" />
            <div className="h-9 px-4 rounded-lg bg-muted/50 animate-pulse min-w-[80px]" />
          </div> */}

          {/* Mobile menu button skeleton - matches Button size="icon" */}
          <div className="md:hidden h-10 w-10 rounded bg-muted/50 animate-pulse" />
        </div>
      </div>
    </header>
  );
}

export function Navbar({
  navbarData: initialNavbarData,
  settingsData: initialSettingsData,
}: NavigationData) {
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setIsMounted(true);

    const handleScroll = () => {
      setIsScrolled(window.scrollY > 50);
    };

    // Set initial scroll state
    handleScroll();

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const { data, error, isLoading } = useSWR<NavigationData>(
    "/api/navigation",
    fetcher,
    {
      fallbackData: {
        navbarData: initialNavbarData,
        settingsData: initialSettingsData,
      },
      revalidateOnFocus: false,
      revalidateOnMount: false,
      revalidateOnReconnect: true,
      errorRetryCount: 3,
      errorRetryInterval: 5000,
    },
  );

  const navigationData = data || {
    navbarData: initialNavbarData,
    settingsData: initialSettingsData,
  };
  const { navbarData, settingsData } = navigationData;
  const { columns, buttons } = navbarData || {};
  const { logo, siteTitle } = settingsData || {};

  // Show skeleton only on initial mount when no fallback data is available
  if (isLoading && !data && (!initialNavbarData || !initialSettingsData)) {
    return <NavbarSkeleton />;
  }

  return (
    <header
      className={`sticky top-0 z-40 w-full border-b border-primary/10 backdrop-blur-md ${isScrolled ? "bg-background/95 shadow-sm" : "bg-background/85"} transition-all duration-300`}
    >
      <div className="container mx-auto py-2 md:py-4 px-4">
        <div className="flex items-center justify-between">
          {/* Logo */}
          <div className="flex items-center">
            {logo && (
              <Logo
                alt={siteTitle || ""}
                image={logo}
                priority
                className={cn(
                  "w-auto transition-all duration-300",
                  isMounted && isScrolled
                    ? "h-6 !max-h-[50px] md:!max-h-[60px]"
                    : "h-8 !max-h-[60px] md:!max-h-[70px]",
                )}
              />
            )}
          </div>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-1">
            {columns?.map((column) => {
              if (column.type === "column") {
                return (
                  <DesktopColumnDropdown key={column._key} column={column} />
                );
              }
              if (column.type === "link") {
                return <DesktopColumnLink key={column._key} column={column} />;
              }
              return null;
            })}
          </nav>

          {/* Desktop Actions */}
          <div className="hidden md:flex items-center gap-4">
            <SanityButtons
              buttons={buttons || []}
              className="flex items-center gap-2"
              buttonClassName="rounded-lg"
            />
          </div>

          {/* Mobile Menu */}
          <MobileMenu navbarData={navbarData} />
        </div>
      </div>

      {/* Error boundary for SWR */}
      {error && process.env.NODE_ENV === "development" && (
        <div className="bg-destructive/10 border-b border-destructive/20 px-4 py-2 text-xs text-destructive">
          Navigation data fetch error: {error.message}
        </div>
      )}
    </header>
  );
}
