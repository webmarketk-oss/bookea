"use client";

import {
  BadgeEuro,
  BarChart3,
  Bell,
  Bot,
  Calendar,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  Mail,
  MessageCircle,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptText,
  Scissors,
  Settings,
  ShieldCheck,
  UserRound,
  Users,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type MutableRefObject, type Ref } from "react";
import { BookeaLogo } from "@/components/bookea-logo";
import { canOpenWebkPilotage } from "@/api/pilotage/webk-logic";
import { useCenterActivity } from "@/hooks/use-center-activity";
import { activityNavVisibility } from "@/lib/activity-profile";
import { clearCenterAccessCache, loadIsBookeaAdmin } from "@/lib/center-access";
import { createClient } from "@/lib/supabase";
import { CenterSwitcher } from "./center-switcher";
import NavItem from "./nav-item";
import NavGroup from "./nav-group";

type SidebarProps = {
  collapsed: boolean;
  isDragging?: boolean;
  width?: number;
  sidebarRef?: Ref<HTMLElement | null>;
  didDragRef?: MutableRefObject<boolean>;
  onCollapsedChange: (collapsed: boolean) => void;
};

export default function Sidebar({
  collapsed,
  isDragging = false,
  width,
  sidebarRef,
  didDragRef,
  onCollapsedChange,
}: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [isBookeaAdmin, setIsBookeaAdmin] = useState(false);
  const [showPilotage, setShowPilotage] = useState(false);
  const { activity } = useCenterActivity();
  const nav = activityNavVisibility(activity);
  const showHairCatalog = nav.showHairCatalog;
  const showHairPlanning = nav.showHairPlanning;
  const showHairSettings = nav.showHairSettings;
  const crmOpen =
    pathname.startsWith("/dashboard/crm-leads") ||
    pathname.startsWith("/dashboard/crm-clients") ||
    pathname.startsWith("/dashboard/seya-crm") ||
    pathname.startsWith("/dashboard/messagerie") ||
    pathname.startsWith("/dashboard/mailing") ||
    pathname.startsWith("/dashboard/sms") ||
    pathname.startsWith("/dashboard/documents") ||
    pathname.startsWith("/dashboard/statistiques") ||
    pathname.startsWith("/dashboard/facturation");

  useEffect(() => {
    let alive = true;
    void loadIsBookeaAdmin().then((allowed) => {
      if (alive) {
        setIsBookeaAdmin(allowed);
      }
    });
    void (async () => {
      const supabase = createClient();
      const { data } = await supabase.auth.getUser();
      const user = data.user;
      if (!user || !alive) {
        return;
      }
      const [{ data: admin }, { data: profile }] = await Promise.all([
        supabase.from("bookea_admins").select("label").eq("profile_id", user.id).maybeSingle(),
        supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
      ]);
      if (!alive) {
        return;
      }
      setShowPilotage(
        canOpenWebkPilotage({
          isAdmin: Boolean(admin),
          email: user.email,
          fullName: profile?.full_name,
          adminLabel: admin?.label,
        }),
      );
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function handleLogout() {
    const supabase = createClient();
    clearCenterAccessCache();
    await supabase.auth.signOut();
    router.replace("/login");
  }

  function openSidebarFromColumn(event: React.MouseEvent<HTMLElement>) {
    if (!collapsed || didDragRef?.current) {
      return;
    }

    const target = event.target;

    if (!(target instanceof Element)) {
      return;
    }

    if (target.closest("a, button, input, select, textarea, [data-sidebar-logout='true']")) {
      return;
    }

    onCollapsedChange(false);
  }

  return (
    <aside
      ref={sidebarRef}
      className={`fixed inset-y-0 left-0 z-40 hidden flex-col overflow-hidden border-r border-white/10 bg-[#11152e] text-white overscroll-x-none lg:flex ${
        isDragging ? "cursor-grabbing select-none" : "cursor-grab transition-[width,padding] duration-200"
      } ${collapsed ? "p-2" : "p-4"} ${
        typeof width === "number" ? "" : collapsed ? "w-20" : "w-72"
      }`}
      style={typeof width === "number" ? { width } : undefined}
      title={collapsed ? "Glisser vers la droite pour ouvrir le menu" : "Glisser vers la gauche pour fermer le menu"}
      onClick={openSidebarFromColumn}
    >
      <div className={`mb-8 flex items-center ${collapsed ? "flex-col gap-3" : "justify-between gap-3"}`}>
        {collapsed ? (
          <BookeaLogo size="sm" showText={false} />
        ) : (
          <BookeaLogo size="md" showSlogan />
        )}

        <button
          type="button"
          onClick={() => onCollapsedChange(!collapsed)}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 text-white/70 transition-colors hover:bg-white/10 hover:text-white"
          aria-label={collapsed ? "Ouvrir le menu" : "Réduire le menu"}
        >
          {collapsed ? (
            <PanelLeftOpen className="h-5 w-5" />
          ) : (
            <PanelLeftClose className="h-5 w-5" />
          )}
        </button>
      </div>

      <CenterSwitcher
        collapsed={collapsed}
        onExpand={() => onCollapsedChange(false)}
      />

      <nav className="min-h-0 flex-1 space-y-2 overflow-y-auto">
        <NavItem
          href="/dashboard"
          label="Dashboard"
          icon={LayoutDashboard}
          active={pathname === "/dashboard"}
          collapsed={collapsed}
          onExpand={() => onCollapsedChange(false)}
        />

        <NavGroup
          label="CRM Leads"
          icon={Users}
          collapsed={collapsed}
          href="/dashboard/crm-leads"
          active={crmOpen}
          defaultOpen={crmOpen}
          onExpand={() => onCollapsedChange(false)}
        >
          <NavItem
            href="/dashboard/crm-leads"
            label="Prospects / KPI"
            icon={Users}
            active={pathname.startsWith("/dashboard/crm-leads")}
          />
          <NavItem
            href="/dashboard/crm-clients"
            label="Clients"
            icon={UserRound}
            active={pathname.startsWith("/dashboard/crm-clients")}
          />
          <NavItem
            href="/dashboard/seya-crm"
            label="Seya CRM"
            icon={Bot}
            active={pathname.startsWith("/dashboard/seya-crm")}
          />
          <div className="px-3 pt-3 pb-1 text-xs font-medium text-white/40">
            Messagerie Bookea
          </div>
          <NavItem
            href="/dashboard/messagerie"
            label="Mes messages"
            icon={MessageCircle}
            active={pathname.startsWith("/dashboard/messagerie")}
          />
          <div className="px-3 pt-3 pb-1 text-xs font-medium text-white/40">
            Marketing
          </div>
          <NavItem
            href="/dashboard/mailing"
            label="Mailing"
            icon={Mail}
            active={pathname.startsWith("/dashboard/mailing")}
          />
          <NavItem
            href="/dashboard/sms"
            label="Envoi SMS"
            icon={MessageCircle}
            active={pathname.startsWith("/dashboard/sms")}
          />
          <div className="px-3 pt-3 pb-1 text-xs font-medium text-white/40">
            Facturation
          </div>
          <NavItem
            href="/dashboard/facturation"
            label="Facturation"
            icon={ReceiptText}
            active={pathname.startsWith("/dashboard/facturation")}
          />
          <NavItem
            href="/dashboard/statistiques"
            label="Statistiques"
            icon={BarChart3}
            active={pathname.startsWith("/dashboard/statistiques")}
          />
          <NavItem
            href="/dashboard/documents"
            label="Documents"
            icon={FolderOpen}
            active={pathname.startsWith("/dashboard/documents")}
          />
        </NavGroup>

        {nav.showAestheticAgenda ? (
          <NavItem
            href="/dashboard/agenda"
            label="Agenda"
            icon={Calendar}
            active={pathname.startsWith("/dashboard/agenda")}
            collapsed={collapsed}
            onExpand={() => onCollapsedChange(false)}
          />
        ) : null}

        {showHairPlanning ? (
          <NavItem
            href="/dashboard/planning-coiffure"
            label="Planning coiffure"
            icon={Scissors}
            active={pathname.startsWith("/dashboard/planning-coiffure")}
            collapsed={collapsed}
            onExpand={() => onCollapsedChange(false)}
          />
        ) : null}

        {showHairCatalog ? (
          <NavItem
            href="/dashboard/catalogue-coiffure"
            label="Catalogue coiffure"
            icon={Scissors}
            active={pathname.startsWith("/dashboard/catalogue-coiffure")}
            collapsed={collapsed}
            onExpand={() => onCollapsedChange(false)}
          />
        ) : null}

        {nav.showAestheticSettings ? (
          <NavItem
            href="/dashboard/parametres-centre"
            label="Paramètres du centre"
            icon={Settings}
            active={pathname.startsWith("/dashboard/parametres-centre")}
            collapsed={collapsed}
            onExpand={() => onCollapsedChange(false)}
          />
        ) : null}

        {showHairSettings ? (
          <NavItem
            href="/dashboard/parametres-coiffure"
            label="Réglages coiffure"
            icon={Settings}
            active={pathname.startsWith("/dashboard/parametres-coiffure")}
            collapsed={collapsed}
            onExpand={() => onCollapsedChange(false)}
          />
        ) : null}

        <NavGroup
          label="Tarifs"
          icon={BadgeEuro}
          collapsed={collapsed}
          href="/dashboard/tarifs"
          active={pathname.startsWith("/dashboard/tarifs")}
          defaultOpen={pathname.startsWith("/dashboard/tarifs")}
          onExpand={() => onCollapsedChange(false)}
        >
          <NavItem
            href="/dashboard/tarifs/whatsapp"
            label="Tarif WhatsApp"
            icon={MessageCircle}
            active={pathname.startsWith("/dashboard/tarifs/whatsapp")}
          />
          <NavItem
            href="/dashboard/tarifs/sms"
            label="Tarif SMS"
            icon={Mail}
            active={pathname.startsWith("/dashboard/tarifs/sms")}
          />
          <NavItem
            href="/dashboard/tarifs/crm"
            label="CRM + SMS"
            icon={Users}
            active={pathname.startsWith("/dashboard/tarifs/crm")}
          />
        </NavGroup>

        {isBookeaAdmin ? (
          <>
            <NavItem
              href="/dashboard/admin-gestion"
              label="Facturation WebK / Bookea"
              icon={ReceiptText}
              active={pathname.startsWith("/dashboard/admin-gestion")}
              collapsed={collapsed}
              onExpand={() => onCollapsedChange(false)}
            />
            <NavItem
              href="/dashboard/admin-notifications"
              label="Centre de notifications"
              icon={Bell}
              active={pathname.startsWith("/dashboard/admin-notifications")}
              collapsed={collapsed}
              onExpand={() => onCollapsedChange(false)}
            />
            <NavItem
              href="/dashboard/admin-centres"
              label="Admin centres"
              icon={ShieldCheck}
              active={pathname.startsWith("/dashboard/admin-centres")}
              collapsed={collapsed}
              onExpand={() => onCollapsedChange(false)}
            />
            <NavItem
              href="/dashboard/seya-v2"
              label="Seya V2"
              icon={Bot}
              active={pathname.startsWith("/dashboard/seya-v2")}
              collapsed={collapsed}
              onExpand={() => onCollapsedChange(false)}
            />
          </>
        ) : null}
        {showPilotage ? (
          <NavItem
            href="/dashboard/pilotage-webk"
            label="Pilotage WEBK"
            icon={BarChart3}
            active={pathname.startsWith("/dashboard/pilotage-webk")}
            collapsed={collapsed}
            onExpand={() => onCollapsedChange(false)}
          />
        ) : null}
      </nav>

      <button
        type="button"
        onClick={() => void handleLogout()}
        title="Déconnexion"
        data-sidebar-logout="true"
        className={`mt-auto flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-bold text-white/62 transition-colors hover:bg-white/10 hover:text-white ${
          collapsed ? "justify-center" : ""
        }`}
      >
        <LogOut size={20} />
        {!collapsed && <span>Déconnexion</span>}
      </button>
    </aside>
  );
}
