"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  BadgeEuro,
  BarChart3,
  Bot,
  Calendar,
  LayoutDashboard,
  LogOut,
  Menu,
  ReceiptText,
  ShieldCheck,
  UserRound,
  Users,
} from "lucide-react";
import { BookeaLogo } from "@/components/bookea-logo";
import { clearCenterAccessCache, loadIsBookeaAdmin } from "@/lib/center-access";
import { createClient } from "@/lib/supabase";
import { cn } from "@/lib/utils";

const primaryItems = [
  { href: "/dashboard", label: "Accueil", icon: LayoutDashboard },
  { href: "/dashboard/crm-leads", label: "Leads", icon: Users },
  { href: "/dashboard/crm-clients", label: "Clients", icon: UserRound },
  { href: "/dashboard/agenda", label: "Agenda", icon: Calendar },
  { href: "/dashboard/facturation", label: "Caisse", icon: ReceiptText },
];

const commercialItems = [
  { href: "/dashboard/seya-crm", label: "Seya", icon: Bot },
  { href: "/dashboard/tarifs/whatsapp", label: "Tarifs", icon: BadgeEuro },
  { href: "/dashboard/statistiques", label: "Stats", icon: BarChart3 },
];

export function MobileDashboardNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [isBookeaAdmin, setIsBookeaAdmin] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadIsBookeaAdmin().then((admin) => {
      if (alive) setIsBookeaAdmin(admin);
    });
    return () => {
      alive = false;
    };
  }, []);

  const items = isBookeaAdmin
    ? [...primaryItems, ...commercialItems, { href: "/dashboard/admin-centres", label: "Admin", icon: ShieldCheck }]
    : [...primaryItems, ...commercialItems];

  async function handleLogout() {
    const supabase = createClient();
    clearCenterAccessCache();
    await supabase.auth.signOut();
    router.replace("/login");
  }

  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#11152e] px-4 py-3 text-white shadow-lg shadow-[#11152e]/15 lg:hidden">
      <div className="flex items-center justify-between gap-3">
        <BookeaLogo size="sm" showSlogan={false} />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 text-white/80"
            aria-label="Déconnexion"
          >
            <LogOut className="h-5 w-5" />
          </button>
          <Link
            href="/dashboard/parametres-centre"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 text-white/80"
            aria-label="Ouvrir les paramètres"
          >
            <Menu className="h-5 w-5" />
          </Link>
        </div>
      </div>

      <nav className="mt-3 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((item) => {
          const Icon = item.icon;
          const active =
            pathname === item.href ||
            (item.href !== "/dashboard" && pathname.startsWith(item.href));

          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex min-w-fit items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium",
                active
                  ? "bookea-gradient text-white"
                  : "bg-white/8 text-white/70"
              )}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
