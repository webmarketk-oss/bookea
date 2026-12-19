import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { followUpLeadStatuses, inactiveLeadStatuses } from "@/lib/lead-statuses";
import {
  addDaysIso,
  isLeadCreatedBetween,
  isLeadCreatedOn,
  isLeadAcompteReceivedOn,
  isLeadCreatedSince,
  isLeadRdvTakenBetween,
  isLeadRdvTakenOn,
  monthEndIso,
  monthStartIso,
  threeMonthStartIso,
  todayIso,
  type CrmQuickFilter,
} from "@/lib/crm-stats";
import { Lead, LeadStatus } from "@/types/lead";
import {
  CalendarCheck2,
  CalendarDays,
  CircleCheck,
  CircleX,
  History,
  Hourglass,
  Phone,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";

const rdvBookedSubtitle = "Y compris devis, vendu, annulation, PVPP";

type DashboardCardsProps = {
  leads: Lead[];
  counts?: Record<string, number>;
  activeStatus: "Tous" | LeadStatus;
  onStatusFilter: (status: "Tous" | LeadStatus) => void;
  activeQuickFilter: CrmQuickFilter;
  onQuickFilter: (filter: CrmQuickFilter) => void;
};

type StatCard = {
  id: string;
  title: string;
  value: number;
  subtitle?: string;
  icon: typeof Users;
  color: string;
  status?: LeadStatus | null;
  quickFilter?: Exclude<CrmQuickFilter, "Tous">;
};

export default function DashboardCards({
  leads,
  counts,
  activeStatus,
  onStatusFilter,
  activeQuickFilter,
  onQuickFilter,
}: DashboardCardsProps) {
  const today = todayIso();
  const yesterday = addDaysIso(today, -1);
  const sevenDaysAgo = addDaysIso(today, -6);
  const monthStart = monthStartIso(today);
  const threeMonthStart = threeMonthStartIso(today);
  const monthEnd = monthEndIso(today);
  const monthLastDay = Number(monthEnd.slice(8));

  const acquisitionStats: StatCard[] = [
    {
      id: "acquiredToday",
      title: "Nouveaux",
      value: leads.filter((lead) => isLeadCreatedOn(lead, today)).length,
      subtitle: "Prospects acquis aujourd'hui",
      icon: Users,
      color: "text-blue-600",
      quickFilter: "Aujourd'hui",
    },
    {
      id: "acquiredYesterday",
      title: "Hier",
      value: leads.filter((lead) => isLeadCreatedOn(lead, yesterday)).length,
      subtitle: "Prospects acquis hier",
      icon: History,
      color: "text-slate-600",
      quickFilter: "Hier",
    },
    {
      id: "acquired7d",
      title: "7 derniers jours",
      value: leads.filter((lead) =>
        isLeadCreatedBetween(lead, sevenDaysAgo, today),
      ).length,
      subtitle: "Prospects acquis",
      icon: CalendarDays,
      color: "text-cyan-600",
      quickFilter: "7 derniers jours",
    },
    {
      id: "acquiredMonth",
      title: "Ce mois",
      value: leads.filter((lead) => isLeadCreatedSince(lead, monthStart)).length,
      subtitle: "Depuis le 1er du mois",
      icon: CalendarDays,
      color: "text-indigo-600",
      quickFilter: "Ce mois",
    },
  ];

  const rdvStats: StatCard[] = [
    {
      id: "rdvToday",
      title: "RDV pris aujourd'hui",
      value: leads.filter((lead) => isLeadRdvTakenOn(lead, today)).length,
      subtitle: rdvBookedSubtitle,
      icon: CalendarCheck2,
      color: "text-violet-600",
      quickFilter: "RDV aujourd'hui",
    },
    {
      id: "rdvYesterday",
      title: "RDV pris hier",
      value: leads.filter((lead) => isLeadRdvTakenOn(lead, yesterday)).length,
      subtitle: rdvBookedSubtitle,
      icon: CalendarCheck2,
      color: "text-fuchsia-600",
      quickFilter: "RDV hier",
    },
    {
      id: "rdv7d",
      title: "RDV pris 7 jours",
      value: leads.filter((lead) =>
        isLeadRdvTakenBetween(lead, sevenDaysAgo, today),
      ).length,
      subtitle: rdvBookedSubtitle,
      icon: CalendarCheck2,
      color: "text-purple-600",
      quickFilter: "RDV 7 jours",
    },
    {
      id: "rdvMonth",
      title: "Tous les RDV pris",
      value: leads.filter((lead) =>
        isLeadRdvTakenBetween(lead, monthStart, monthEnd),
      ).length,
      subtitle: `Du 1er au ${monthLastDay}`,
      icon: CalendarCheck2,
      color: "text-violet-800",
      quickFilter: "RDV ce mois",
    },
    {
      id: "acomptePending",
      title: "Acompte envoyé",
      value: leads.filter(
        (lead) => lead.status === "Acompte envoyé" || lead.status === "Acompte en attente",
      ).length,
      subtitle: "À relancer pour encaisser",
      icon: Wallet,
      color: "text-amber-600",
      status: "Acompte envoyé",
    },
  ];

  const followUpStats: StatCard[] = [
    {
      id: "statusNouveau",
      title: "Nouveaux",
      value: leads.filter((lead) => lead.status === "Nouveau").length,
      subtitle: "Encore en statut Nouveau",
      icon: Sparkles,
      color: "text-blue-600",
      status: "Nouveau",
    },
    {
      id: "followUp3m",
      title: "À recontacter",
      value: leads.filter(
        (lead) =>
          followUpLeadStatuses.includes(lead.status) &&
          isLeadCreatedSince(lead, threeMonthStart),
      ).length,
      subtitle: "Sur 3 mois · nouveau, absents, SMS, mail, WhatsApp, msg vocal",
      icon: Phone,
      color: "text-orange-500",
      status: "À relancer",
    },
    {
      id: "willReturn3m",
      title: "Reviendra vers nous",
      value: leads.filter(
        (lead) =>
          lead.status === "Reviendra vers nous" &&
          isLeadCreatedSince(lead, threeMonthStart),
      ).length,
      subtitle: "Sur 3 mois · pas de relance, on attend leur retour",
      icon: Hourglass,
      color: "text-indigo-600",
      status: "Reviendra vers nous",
    },
    {
      id: "acompteReceivedToday",
      title: "Acompte reçu aujd",
      value: leads.filter((lead) => isLeadAcompteReceivedOn(lead, today)).length,
      icon: CircleCheck,
      color: "text-green-600",
      quickFilter: "Acompte reçu aujourd'hui",
    },
    {
      id: "lost3m",
      title: "Perdus",
      value: leads.filter((lead) =>
        (inactiveLeadStatuses.includes(lead.status) || lead.status === "Annulation") &&
        isLeadCreatedSince(lead, threeMonthStart),
      ).length,
      subtitle: "Leads rouge sur 3 mois",
      icon: CircleX,
      color: "text-red-600",
      status: "Prospect perdu",
    },
  ];

  return (
    <div className="space-y-5">
      <StatGroup title="Prospects acquis" cards={acquisitionStats} columns="xl:grid-cols-4">
        {(stat) =>
          renderStatCard(counted(stat, counts), activeStatus, activeQuickFilter, onStatusFilter, onQuickFilter)
        }
      </StatGroup>
      <StatGroup
        title="RDV pris"
        hint="À la date où le rendez-vous a été pris. Tous les RDV pris couvre le mois en cours, du 1er au dernier jour."
        cards={rdvStats}
        columns="xl:grid-cols-5"
      >
        {(stat) =>
          renderStatCard(counted(stat, counts), activeStatus, activeQuickFilter, onStatusFilter, onQuickFilter)
        }
      </StatGroup>
      <StatGroup title="Suivi" cards={followUpStats} columns="xl:grid-cols-5">
        {(stat) =>
          renderStatCard(counted(stat, counts), activeStatus, activeQuickFilter, onStatusFilter, onQuickFilter)
        }
      </StatGroup>
    </div>
  );
}

function counted(stat: StatCard, counts?: Record<string, number>) {
  if (counts && Object.prototype.hasOwnProperty.call(counts, stat.id)) {
    return { ...stat, value: counts[stat.id] };
  }
  return stat;
}

function StatGroup({
  title,
  hint,
  cards,
  columns,
  children,
}: {
  title: string;
  hint?: string;
  cards: StatCard[];
  columns: string;
  children: (stat: StatCard) => ReactNode;
}) {
  return (
    <section>
      <div className="mb-3">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-slate-500">
          {title}
        </p>
        {hint ? (
          <p className="mt-1 text-xs font-medium text-slate-500">{hint}</p>
        ) : null}
      </div>
      <div className={`grid gap-5 md:grid-cols-2 ${columns}`}>
        {cards.map(children)}
      </div>
    </section>
  );
}

function renderStatCard(
  stat: StatCard,
  activeStatus: "Tous" | LeadStatus,
  activeQuickFilter: CrmQuickFilter,
  onStatusFilter: (status: "Tous" | LeadStatus) => void,
  onQuickFilter: (filter: CrmQuickFilter) => void,
) {
  const Icon = stat.icon;
  const active =
    (stat.status != null && activeStatus === stat.status) ||
    (stat.quickFilter != null && activeQuickFilter === stat.quickFilter);

  return (
    <button
      key={stat.id}
      type="button"
      onClick={() => {
        if (stat.quickFilter) {
          onQuickFilter(active ? "Tous" : stat.quickFilter);
          return;
        }

        if (stat.status) {
          onStatusFilter(active ? "Tous" : stat.status);
        }
      }}
      className="cursor-pointer text-left"
      aria-label={`Filtrer les prospects : ${stat.title}`}
    >
      <Card
        className={`h-full border-0 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:shadow-lg ${
          active ? "ring-2 ring-violet-400" : ""
        }`}
      >
        <CardContent className="p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground">{stat.title}</p>
              <h2 className={`mt-3 text-4xl font-bold ${stat.color}`}>
                {stat.value}
              </h2>
              {stat.subtitle ? (
                <p className="mt-3 text-sm text-muted-foreground">{stat.subtitle}</p>
              ) : null}
            </div>
            <div className="rounded-xl bg-slate-100 p-3">
              <Icon className={`h-6 w-6 ${stat.color}`} />
            </div>
          </div>
        </CardContent>
      </Card>
    </button>
  );
}
