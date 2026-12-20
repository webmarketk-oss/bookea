"use client";

import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Euro,
  FileText,
  Flame,
  MousePointerClick,
  Receipt,
  Sparkles,
  Star,
  TrendingDown,
  TrendingUp,
  Users,
  XCircle,
} from "lucide-react";

import { YearlyTtcChart } from "@/components/stats/yearly-ttc-chart";
import { YearlyKpiCurves } from "@/components/crm/kpi-dashboard";
import { SeyaKpiPanel } from "@/components/stats/seya-kpi-panel";
import { confirmationStatsFromConversations } from "@/api/seya/v2/confirmation";
import { loadCrmAppointments } from "@/lib/agenda-supabase";
import {
  loadBillingInvoices,
  type BillingInvoice,
} from "@/lib/billing-supabase";
import {
  defaultCenterDayHours,
  loadCenterHours,
  type CenterDayHours,
} from "@/lib/center-hours";
import { getActiveCenterContext } from "@/lib/center-access";
import { timezoneForCenter } from "@/lib/center-timezone";
import { loadCenterStats, loadPractitionerStats, readCenterEgressFlags, type CenterStats } from "@/lib/center-egress";
import { isOpenReminderDue, monthEndIso, monthStartIso, todayIso } from "@/lib/crm-stats";
import { careFamilyLabel } from "@/lib/care-family-label";
import {
  currentMonthPeriod,
  formatRate,
  isoDayInPeriod,
  periodFromMonth,
  periodFromPreset,
  type StatsPeriod,
  type StatsPeriodPreset,
} from "@/lib/stats-period";
import { loadCrmLeads, loadLeadIdentities } from "@/lib/crm-supabase";
import { buildRequestedSlots } from "@/lib/requested-slots";
import { buildSeyaKpi } from "@/lib/seya-kpi";
import { loadSeyaCommercialStats } from "@/lib/load-seya-commercial-stats";
import type { SeyaCommercialComparison } from "@/lib/seya-commercial-stats";
import {
  loadSeyaAgentSettings,
  type SeyaConversation,
} from "@/lib/seya-settings";
import {
  attendanceRateFromAppointments,
  buildPractitionerStats,
  practitionerRowsFromSummary,
  isLeadWithBookedRdv,
  practitionerSoldStatuses as soldStatuses,
  summarizePractitionerStats,
} from "@/lib/practitioner-stats";
import { findDuplicateLeadGroups } from "@/lib/public-bookings";
import { loadTeamPlanning } from "@/lib/team-planning";
import { practitioners as defaultPractitioners } from "@/lib/agenda-data";
import { Lead } from "@/types/lead";
import type { Appointment, Practitioner } from "@/types/agenda";

const redStatuses = ["Perdu", "Prospect perdu", "Numéro invalide", "Doublon", "Hors zone", "No show", "Annulation"];

type StatsTab = "overview" | "practitioners" | "seya";

export default function StatisticsPage() {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [practitionerList, setPractitionerList] = useState<Practitioner[]>(
    defaultPractitioners,
  );
  const [activeTab, setActiveTab] = useState<StatsTab>("overview");
  const [period, setPeriod] = useState<StatsPeriod>(() => currentMonthPeriod());
  const [customFrom, setCustomFrom] = useState(() => monthStartIso());
  const [customTo, setCustomTo] = useState(() => monthEndIso());
  const [showAllServices, setShowAllServices] = useState(false);
  const [showAllCampaigns, setShowAllCampaigns] = useState(false);
  const [centerHours, setCenterHours] = useState<CenterDayHours[]>(
    defaultCenterDayHours,
  );
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [seyaConversations, setSeyaConversations] = useState<SeyaConversation[]>(
    [],
  );
  const [commercial, setCommercial] = useState<SeyaCommercialComparison | null>(null);
  const [summary, setSummary] = useState<CenterStats | null>(null);
  const [identityRows, setIdentityRows] = useState<
    Array<{
      id: string;
      phone: string;
      email: string;
      createdAt: string;
      status: string;
    }>
  >([]);
  const heavyTabLoaded = useRef({ practitioners: false, seya: false });

  useEffect(() => {
    let cancelled = false;

    async function loadLegacy() {
      const [leadData, appointmentData, team, hours, billing, seya] =
        await Promise.all([
          loadCrmLeads(),
          loadCrmAppointments(),
          loadTeamPlanning().catch(() => null),
          loadCenterHours().catch(() => defaultCenterDayHours),
          loadBillingInvoices().catch(() => []),
          loadSeyaAgentSettings().catch(() => null),
        ]);
      if (cancelled) {
        return;
      }
      setSummary(null);
      setIdentityRows([]);
      setLeads(leadData.leads);
      setAppointments(appointmentData);
      setCenterHours(hours);
      setInvoices(billing);
      setSeyaConversations(seya?.conversations || []);
      if (team?.practitioners.length) {
        setPractitionerList(team.practitioners);
      }
    }

    async function load() {
      try {
        const context = await getActiveCenterContext();
        const flags = await readCenterEgressFlags(context.centerId);
        if (flags.sqlStats) {
          const zone =
            timezoneForCenter({
              name: context.centerName,
              slug: context.centerSlug,
            }) || "Europe/Paris";
          const [stats, practitioners, identities, appointmentData, team, hours, billing] =
            await Promise.all([
              loadCenterStats(context.centerId, todayIso(), zone, period),
              loadPractitionerStats(context.centerId, zone, period).catch(() => null),
              loadLeadIdentities(context.centerId),
              loadCrmAppointments(),
              loadTeamPlanning().catch(() => null),
              loadCenterHours().catch(() => defaultCenterDayHours),
              loadBillingInvoices().catch(() => []),
            ]);
          if (practitioners) {
            stats.practitioners = practitioners;
          }
          if (cancelled) {
            return;
          }
          setSummary(stats);
          setIdentityRows(identities);
          setLeads([]);
          setAppointments(appointmentData);
          setCenterHours(hours);
          setInvoices(billing);
          setSeyaConversations([]);
          heavyTabLoaded.current = { practitioners: false, seya: false };
          if (team?.practitioners.length) {
            setPractitionerList(team.practitioners);
          }
          return;
        }
        await loadLegacy();
      } catch {
        try {
          await loadLegacy();
        } catch {
          if (!cancelled) {
            setSummary(null);
            setLeads([]);
            setAppointments([]);
          }
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [period.from, period.to]);

  useEffect(() => {
    if (!summary) {
      return;
    }
    if (activeTab === "seya" && !heavyTabLoaded.current.seya) {
      heavyTabLoaded.current.seya = true;
      void loadSeyaAgentSettings()
        .then((seya) => setSeyaConversations(seya?.conversations || []))
        .catch(() => setSeyaConversations([]));
      void getActiveCenterContext()
        .then((context) =>
          loadSeyaCommercialStats(
            context.centerId,
            new Date(),
            timezoneForCenter({ name: context.centerName, slug: context.centerSlug }) || "Europe/Paris",
          ),
        )
        .then((stats) => setCommercial(stats))
        .catch(() => setCommercial(null));
    }
    if (activeTab === "practitioners" && !heavyTabLoaded.current.practitioners) {
      heavyTabLoaded.current.practitioners = true;
      if (Array.isArray(summary.practitioners)) {
        return;
      }
      void loadCrmLeads()
        .then((data) => setLeads(data.leads))
        .catch(() => setLeads([]));
    }
  }, [activeTab, summary]);

  const today = todayIso();
  const periodAppointments = appointments.filter((appointment) =>
    isoDayInPeriod(appointment.date, period),
  );
  const todayAppointments = appointments.filter(
    (appointment) =>
      appointment.date === today &&
      (!appointment.kind || appointment.kind === "Rendez-vous") &&
      appointment.status !== "Annulation",
  );
  const campaignLeads = leads.filter(
    (lead) => !lead.imported && isoDayInPeriod(lead.createdDate, period),
  );
  const importedLeads = leads.filter(
    (lead) => lead.imported && isoDayInPeriod(lead.createdDate, period),
  );
  const leadCount = summary ? summary.leadCount : campaignLeads.length;
  const rdvLeads = summary ? summary.booked : campaignLeads.filter(isLeadWithBookedRdv).length;
  const soldLeads = summary
    ? summary.sold
    : campaignLeads.filter((lead) => soldStatuses.includes(lead.status)).length;
  const redLeads = summary
    ? summary.red
    : campaignLeads.filter((lead) => redStatuses.includes(lead.status)).length;
  const revenue = summary
    ? summary.revenue
    : campaignLeads.reduce((total, lead) => total + lead.dealAmount, 0);
  const importedCount = summary ? summary.importedCount : importedLeads.length;
  const importedRdv = summary
    ? summary.importedBooked
    : importedLeads.filter(isLeadWithBookedRdv).length;
  const totalAppointmentMinutes = todayAppointments.reduce(
    (total, appointment) => total + appointment.duration,
    0,
  );
  const cabinCount = Math.max(
    new Set(
      appointments
        .map((appointment) => appointment.cabinId)
        .filter(Boolean),
    ).size,
    1,
  );
  const todayHours = centerHours.find(
    (day) => day.weekday === new Date(`${today}T12:00:00`).getDay(),
  );
  const openMinutes =
    todayHours && !todayHours.closed
      ? minutesBetween(todayHours.startTime, todayHours.endTime)
      : 0;
  const capacityMinutes = cabinCount * openMinutes;
  const fillRate = capacityMinutes
    ? Math.round((totalAppointmentMinutes / capacityMinutes) * 100)
    : 0;
  const attendanceRate = attendanceRateFromAppointments(periodAppointments);
  const conversionRate = ratio(soldLeads, leadCount);
  const noShowRate = ratio(redLeads, leadCount);
  const sourceRows = summary
    ? summaryGroups(summary.sources, summary.leadCount)
    : groupByLeadField(campaignLeads, "source");
  const campaignRows = summary
    ? summaryGroups(summary.campaigns, summary.leadCount)
    : groupByLeadField(campaignLeads, "campaign");
  const organicAppointments = periodAppointments.filter(
    (appointment) => appointment.source === "Organique",
  );
  const facebookLeads = summary
    ? summary.sources
        .filter((item) => /facebook|save\s*my\s*leads/i.test(item.label))
        .reduce((total, item) => total + item.count, 0)
    : campaignLeads.filter((lead) => /facebook|save\s*my\s*leads/i.test(lead.source)).length;
  const unknownSourceLeads = summary
    ? summary.sources
        .filter((item) => !item.label.trim() || item.label === "Non renseignée")
        .reduce((total, item) => total + item.count, 0)
    : campaignLeads.filter(
        (lead) => !lead.source.trim() || lead.source === "Non renseignée",
      ).length;
  const familyRows = useMemo(() => {
    const grouped = new Map<string, { count: number; sold: number; devis: number; revenue: number }>();
    for (const lead of campaignLeads) {
      const family = careFamilyLabel(lead.treatment);
      const current = grouped.get(family) || { count: 0, sold: 0, devis: 0, revenue: 0 };
      current.count += 1;
      if (soldStatuses.includes(lead.status)) current.sold += 1;
      if (lead.status === "Devis") current.devis += 1;
      current.revenue += Number(lead.dealAmount) || 0;
      grouped.set(family, current);
    }
    if (grouped.size === 0 && summary?.services.length) {
      for (const service of summary.services) {
        const family = careFamilyLabel(service.name);
        const current = grouped.get(family) || { count: 0, sold: 0, devis: 0, revenue: 0 };
        current.count += Number(service.count) || 0;
        current.sold += Number(service.sold) || 0;
        current.devis += Number(service.devis) || 0;
        current.revenue += Number(service.revenue) || 0;
        grouped.set(family, current);
      }
    }
    return [...grouped.entries()]
      .map(([label, row]) => ({ label, ...row }))
      .sort((left, right) => right.count - left.count || right.revenue - left.revenue);
  }, [campaignLeads, summary]);
  const organicBookings = organicAppointments.length;
  const organicShare = ratio(organicBookings, appointments.length);
  const servicePerformance = useMemo(() => {
    const rows = buildServicePerformance(periodAppointments, campaignLeads);
    if (!summary) {
      return rows;
    }
    return rows.map((row) => {
      const match = summary.services.find((service) => service.name === row.name);
      return match ? { ...row, revenue: match.revenue } : row;
    });
  }, [periodAppointments, campaignLeads, summary]);
  const requestedSlots = useMemo(
    () => buildRequestedSlots(appointments, centerHours),
    [appointments, centerHours],
  );
  const duplicateCount = summary
    ? findDuplicateLeadGroups(identityRows).length
    : findDuplicateLeadGroups(leads).length;
  const practitionerStats = useMemo(
    () =>
      Array.isArray(summary?.practitioners)
        ? practitionerRowsFromSummary(summary.practitioners, practitionerList)
        : buildPractitionerStats(
            periodAppointments,
            campaignLeads,
            practitionerList,
            invoices,
          ),
    [campaignLeads, invoices, periodAppointments, practitionerList, summary],
  );
  const practitionerTotals = useMemo(
    () => summarizePractitionerStats(practitionerStats),
    [practitionerStats],
  );
  const seyaKpi = useMemo(
    () => buildSeyaKpi(seyaConversations, leads, invoices),
    [invoices, leads, seyaConversations],
  );
  const confirmationStats = useMemo(
    () => confirmationStatsFromConversations(seyaConversations),
    [seyaConversations],
  );
  const reminderCount = summary
    ? summary.reminderCount
    : leads.filter((lead) => lead.reminderDate === today).length;
  const overdueReminderCount = summary
    ? summary.overdueReminderCount
    : leads.filter(
        (lead) =>
          Boolean(lead.reminderDate) &&
          String(lead.reminderDate) < today &&
          isOpenReminderDue(lead, today),
      ).length;
  const unconfirmedCount = todayAppointments.filter(
    (appointment) => appointment.status === "À confirmer",
  ).length;
  const seyaActivity = [
    {
      label: "Relances du jour",
      value: reminderCount,
      detail: "Prospects à rappeler aujourd'hui",
      color: "text-violet-600",
    },
    {
      label: "RDV à confirmer",
      value: unconfirmedCount,
      detail: "Planning du jour",
      color: "text-emerald-600",
    },
    {
      label: "Remplissage jour",
      value: capacityMinutes ? `${Math.max(0, fillRate)}%` : "Non disponible",
      detail: "Cabines du centre",
      color: "text-blue-600",
    },
    {
      label: "Doublons détectés",
      value: duplicateCount,
      detail: "Même téléphone ou email",
      color: "text-orange-600",
    },
    {
      label: "RDV organiques",
      value: organicBookings,
      detail: "Réservations organiques Bookea",
      color: "text-cyan-600",
    },
    {
      label: "CA leads",
      value: formatCurrency(revenue),
      detail: "Montants enregistrés CRM",
      color: "text-emerald-700",
    },
  ];
  const organicRevenue = [
    ...new Map(
      campaignLeads
        .filter(
          (lead) =>
            soldStatuses.includes(lead.status) &&
            Number(lead.dealAmount) > 0 &&
            organicAppointments.some(
              (appointment) => appointment.treatment === lead.treatment,
            ),
        )
        .map((lead) => [lead.id, Number(lead.dealAmount) || 0]),
    ).values(),
  ].reduce((total, amount) => total + amount, 0);
  const yearlyLeads = useMemo(() => {
    if (leads.length > 0) {
      return leads;
    }
    return identityRows.map((row) => ({
      id: row.id,
      firstName: "",
      lastName: "",
      phone: row.phone,
      email: row.email,
      source: "",
      campaign: "",
      treatment: "",
      status: row.status,
      commercial: "",
      createdAt: row.createdAt,
      createdDate: String(row.createdAt || "").slice(0, 10),
      nextAction: "",
      dealAmount: 0,
      activityLog: [],
      appointments: appointments
        .filter((appointment) => appointment.leadId === row.id)
        .map((appointment) => ({
          id: appointment.id,
          bookedOn: appointment.date,
          date: appointment.date,
        })),
    })) as unknown as Lead[];
  }, [appointments, identityRows, leads]);
  const emptyService = {
    name: "Aucune prestation",
    reservations: 0,
    honored: 0,
    missed: 0,
    revenue: 0,
    trend: "0%",
  };
  const organicPerformance = useMemo(
    () => buildServicePerformance(organicAppointments, campaignLeads),
    [campaignLeads, organicAppointments],
  );
  const organicTop = organicBookings ? organicPerformance[0] : null;
  const organicRows = [
    {
      label: "Réservations organiques",
      value: `${organicBookings}`,
      sub: "RDV pris directement depuis Bookea, sans campagne",
      percent: organicShare,
      progressLabel: `${organicShare}% du planning`,
    },
    {
      label: "Prestation organique #1",
      value: organicTop?.name || "Aucune",
      sub: "Soin le plus réservé sans relance commerciale",
      percent: organicTop
        ? ratio(organicTop.reservations, Math.max(organicBookings, 1))
        : 0,
      progressLabel: organicTop
        ? `${organicTop.reservations} réservation${organicTop.reservations > 1 ? "s" : ""}`
        : "pas encore de data",
    },
    ...(organicRevenue > 0
      ? [
          {
            label: "CA organique enregistré",
            value: formatCurrency(organicRevenue),
            sub: "Montants CRM déjà renseignés, hors campagnes",
            percent: ratio(organicRevenue, Math.max(revenue, 1)),
            progressLabel: "montants renseignés",
          },
        ]
      : []),
  ];
  const topService = servicePerformance.reduce(
    (best, item) => (item.reservations > best.reservations ? item : best),
    emptyService,
  );
  const weakestService = servicePerformance.reduce((worst, item) => {
    const worstRate = worst.reservations ? worst.missed / worst.reservations : 0;
    const itemRate = item.reservations ? item.missed / item.reservations : 0;
    return itemRate > worstRate ? item : worst;
  }, emptyService);

  return (
    <main className="min-h-screen bg-[#f4f7fb] text-slate-950">
      <div className="mx-auto max-w-[1800px] space-y-6 p-8">
        <header className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <p className="text-sm font-medium text-violet-600">
              Bookea Statistiques
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">
              Statistiques
            </h1>
            <p className="mt-3 max-w-4xl text-sm text-slate-500">
              Statistiques globales du centre, puis statistiques équipes avec
              les taux de chaque praticien(ne) : transformation, présentiel et
              RDV posés.
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <select
              className="h-12 rounded-2xl border border-slate-200 bg-white px-4 font-semibold text-slate-700 shadow-sm outline-none"
              value={period.preset}
              onChange={(event) => {
                const preset = event.target.value as StatsPeriodPreset;
                setPeriod(periodFromPreset(preset, todayIso(), customFrom, customTo));
              }}
            >
              <option value="month">Ce mois-ci</option>
              <option value="previousMonth">Mois dernier</option>
              <option value="last15">15 derniers jours</option>
              <option value="last30">30 derniers jours</option>
              <option value="custom">Période personnalisée</option>
            </select>
            <input
              type="month"
              value={period.from.slice(0, 7)}
              onChange={(event) => {
                const next = periodFromMonth(event.target.value);
                setCustomFrom(next.from);
                setCustomTo(next.to);
                setPeriod(next);
              }}
              className="h-12 rounded-2xl border border-slate-200 bg-white px-4 font-semibold text-slate-700 shadow-sm outline-none"
              aria-label="Consulter un mois"
            />
            {period.preset === "custom" ? (
              <>
                <input
                  type="date"
                  value={customFrom}
                  onChange={(event) => {
                    const next = event.target.value;
                    setCustomFrom(next);
                    setPeriod(periodFromPreset("custom", todayIso(), next, customTo));
                  }}
                  className="h-12 rounded-2xl border border-slate-200 bg-white px-4 font-semibold text-slate-700 shadow-sm outline-none"
                />
                <input
                  type="date"
                  value={customTo}
                  onChange={(event) => {
                    const next = event.target.value;
                    setCustomTo(next);
                    setPeriod(periodFromPreset("custom", todayIso(), customFrom, next));
                  }}
                  className="h-12 rounded-2xl border border-slate-200 bg-white px-4 font-semibold text-slate-700 shadow-sm outline-none"
                />
              </>
            ) : null}
            <button
              type="button"
              onClick={() => setActiveTab("seya")}
              className="inline-flex h-12 items-center gap-2 rounded-2xl bg-slate-950 px-5 font-semibold text-white shadow-sm"
            >
              <Sparkles className="h-5 w-5" />
              Analyse Seya
            </button>
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200">
          <StatsTabButton
            active={activeTab === "overview"}
            onClick={() => setActiveTab("overview")}
          >
            Statistiques globales
          </StatsTabButton>
          <StatsTabButton
            active={activeTab === "practitioners"}
            onClick={() => setActiveTab("practitioners")}
          >
            Statistiques équipes
          </StatsTabButton>
          <StatsTabButton
            active={activeTab === "seya"}
            onClick={() => setActiveTab("seya")}
          >
            Analyse Seya
          </StatsTabButton>
        </div>

        {activeTab === "practitioners" ? (
          <>
            <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <MetricCard
                title="RDV posés"
                value={practitionerTotals.appointments}
                detail="Rendez-vous de toute l'équipe"
                icon={<CalendarClock />}
                color="text-violet-600"
              />
              <MetricCard
                title="Taux de RDV posé"
                value={formatRate(practitionerTotals.rdvLeads, practitionerTotals.leads)}
                detail={`${practitionerTotals.rdvLeads}/${practitionerTotals.leads} leads attribués · ${period.from} → ${period.to}`}
                icon={<CalendarClock />}
                tone={rateTone(practitionerTotals.rdvRate)}
              />
              <MetricCard
                title="Taux de transformation"
                value={formatRate(practitionerTotals.sold, practitionerTotals.honored)}
                detail={`${practitionerTotals.sold} ventes / ${practitionerTotals.honored} RDV honorés`}
                icon={<TrendingUp />}
                tone={rateTone(practitionerTotals.conversionRate)}
              />
              <MetricCard
                title="Taux de présentiel"
                value={formatRate(practitionerTotals.honored, practitionerTotals.pastAppointments)}
                detail={`${practitionerTotals.honored} honorés sur ${practitionerTotals.pastAppointments} RDV passés`}
                icon={<CheckCircle2 />}
                tone={rateTone(practitionerTotals.attendanceRate)}
              />
              <MetricCard
                title="NB devis"
                value={practitionerTotals.devis}
                detail="Leads au statut Devis"
                icon={<FileText />}
                color="text-amber-600"
              />
              <MetricCard
                title="NB ventes"
                value={practitionerTotals.sold}
                detail="Leads Vendu ou Client converti"
                icon={<Receipt />}
                color="text-cyan-600"
              />
            </section>

            <Panel
              title="Statistiques par praticien(ne)"
              subtitle={`Période ${period.from} → ${period.to}. Transformation, présentiel, RDV posés, devis et ventes selon les statuts CRM.`}
              icon={<Users className="h-6 w-6 text-violet-600" />}
            >
              {practitionerStats.length === 0 ? (
                <p className="rounded-3xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-500">
                  Aucun RDV ni lead attribué pour le moment.
                </p>
              ) : (
                <div className="grid gap-4 xl:grid-cols-2">
                  {practitionerStats.map((row) => (
                    <article
                      key={row.id}
                      className="rounded-3xl border border-slate-200 bg-slate-50 p-5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <span
                            className={`h-3.5 w-3.5 shrink-0 rounded-full ${row.color}`}
                          />
                          <div>
                            <h3 className="text-lg font-semibold">{row.name}</h3>
                            <p className="mt-1 text-sm font-bold text-slate-500">
                              {row.appointments} RDV posé{row.appointments > 1 ? "s" : ""} · {row.leads}{" "}
                              lead{row.leads > 1 ? "s" : ""} ·{" "}
                              {formatCurrency(row.revenue)}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                          <Badge
                            tone={row.pastAppointments ? rateTone(row.attendanceRate) : "orange"}
                          >
                            {row.pastAppointments
                              ? `${formatRate(row.honored, row.pastAppointments)} présentiel`
                              : "Pas encore de RDV passé"}
                          </Badge>
                          <Badge tone={row.honored ? rateTone(row.conversionRate) : "orange"}>
                            {row.honored
                              ? `${formatRate(row.sold, row.honored)} transfo`
                              : "Non disponible"}
                          </Badge>
                        </div>
                      </div>

                      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                        <div className="rounded-2xl border border-white bg-white p-3">
                          <p className="text-xs font-bold uppercase text-slate-400">
                            RDV posés
                          </p>
                          <p className="mt-2 text-2xl font-semibold text-violet-600">
                            {row.appointments}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            {row.honored} honoré{row.honored > 1 ? "s" : ""}
                            {row.pastAppointments
                              ? ` / ${row.pastAppointments} passé${row.pastAppointments > 1 ? "s" : ""}`
                              : ""}
                          </p>
                        </div>
                        <div className="rounded-2xl border border-white bg-white p-3">
                          <p className="text-xs font-bold uppercase text-slate-400">
                            Taux de transfo
                          </p>
                          <p
                            className={`mt-2 text-2xl font-semibold ${toneTextClass[rateTone(row.conversionRate)]}`}
                          >
                              {formatRate(row.sold, row.honored)}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            {row.sold}/{row.honored || 0} vendu
                            {row.sold > 1 ? "s" : ""}
                          </p>
                        </div>
                        <div className="rounded-2xl border border-white bg-white p-3">
                          <p className="text-xs font-bold uppercase text-slate-400">
                            Taux de présentiel
                          </p>
                          <p
                            className={`mt-2 text-2xl font-semibold ${toneTextClass[rateTone(row.attendanceRate)]}`}
                          >
                            {formatRate(row.honored, row.pastAppointments)}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            sur les RDV passés
                          </p>
                        </div>
                        <div className="rounded-2xl border border-white bg-white p-3">
                          <p className="text-xs font-bold uppercase text-slate-400">
                            NB devis
                          </p>
                          <p className="mt-2 text-2xl font-semibold text-amber-600">
                            {row.devis}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            Statut Devis
                          </p>
                        </div>
                        <div className="rounded-2xl border border-white bg-white p-3">
                          <p className="text-xs font-bold uppercase text-slate-400">
                            NB ventes
                          </p>
                          <p className="mt-2 text-2xl font-semibold text-cyan-600">
                            {row.sold}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            Vendu ou Client converti
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 grid gap-3">
                        <div>
                          <div className="mb-1 flex items-center justify-between text-sm font-bold text-slate-500">
                            <span>Taux de RDV posé</span>
                            <span>
                              {row.leads
                                ? `${row.rdvLeads}/${row.leads}`
                                : "Non disponible"}
                            </span>
                          </div>
                          <Progress
                            value={row.leads ? row.rdvRate : 0}
                            color={toneBarClass[rateTone(row.rdvRate)]}
                          />
                        </div>
                        <div>
                          <div className="mb-1 flex items-center justify-between text-sm font-bold text-slate-500">
                            <span>Taux de transformation</span>
                            <span>
                              {row.honored
                                ? `${row.sold}/${row.honored}`
                                : "Non disponible"}
                            </span>
                          </div>
                          <Progress
                            value={row.honored ? row.conversionRate : 0}
                            color={toneBarClass[rateTone(row.conversionRate)]}
                          />
                        </div>
                        <div>
                          <div className="mb-1 flex items-center justify-between text-sm font-bold text-slate-500">
                            <span>Taux de présentiel</span>
                            <span>
                              {row.pastAppointments
                                ? `${row.honored}/${row.pastAppointments}`
                                : "Non disponible"}
                            </span>
                          </div>
                          <Progress
                            value={row.pastAppointments ? row.attendanceRate : 0}
                            color={toneBarClass[rateTone(row.attendanceRate)]}
                          />
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </Panel>
          </>
        ) : activeTab === "seya" ? (
          <SeyaKpiPanel kpi={seyaKpi} commercial={commercial} confirmation={confirmationStats} />
        ) : (
          <>

        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
          <MetricCard title="Leads CRM" value={leadCount} detail={`Prospects des campagnes, hors imports · ${period.from} → ${period.to}`} icon={<Users />} color="text-blue-600" />
          <MetricCard title="Prospects importés" value={importedCount} detail={`${importedRdv} passé${importedRdv > 1 ? "s" : ""} en RDV · ${period.from} → ${period.to}`} icon={<Users />} color="text-slate-600" />
          <MetricCard title="RDV via leads" value={rdvLeads} detail={`Leads passés en RDV · ${period.from} → ${period.to}`} icon={<CalendarClock />} color="text-violet-600" />
          <MetricCard title="Organique Bookea" value={organicBookings} detail={`Réservations organiques · Facebook ${facebookLeads} · source inconnue ${unknownSourceLeads}`} icon={<MousePointerClick />} color="text-cyan-600" />
          <MetricCard
            title="Conversion leads"
            value={formatRate(soldLeads, leadCount)}
            detail="Leads devenus clients"
            icon={<TrendingUp />}
            tone={rateTone(conversionRate)}
          />
          <MetricCard
            title="Présentiel"
            value={formatRate(
              periodAppointments.filter((appointment) =>
                ["Confirmé", "Présent", "Terminé", "Vendu", "En cours"].includes(appointment.status),
              ).length,
              periodAppointments.filter((appointment) => appointment.status !== "Annulation").length,
            )}
            detail="RDV honorés"
            icon={<CheckCircle2 />}
            tone={rateTone(attendanceRate)}
          />
          <MetricCard
            title="No-show / rouge"
            value={formatRate(redLeads, leadCount)}
            detail="À réduire"
            icon={<XCircle />}
            tone={rateTone(noShowRate, true)}
          />
          <MetricCard title="CA leads" value={formatCurrency(revenue)} detail="Depuis CRM + factures" icon={<Euro />} color="text-emerald-600" />
          <MetricCard
            title="Remplissage"
            value={capacityMinutes ? `${Math.max(0, fillRate)}%` : "Non disponible"}
            detail={`Planning du ${today}`}
            icon={<BarChart3 />}
            tone={rateTone(fillRate)}
          />
          <MetricCard title="Activité Seya" value={reminderCount + unconfirmedCount + duplicateCount} detail="Relances, confirmations, doublons" icon={<Sparkles />} color="text-violet-600" />
        </section>

        <Panel
          title="Chiffre facturé TTC"
          subtitle="Uniquement les factures finales et les avoirs. Le chiffre d’affaires commercial du CRM reste dans les indicateurs ci-dessus."
          icon={<Euro className="h-6 w-6 text-emerald-600" />}
        >
          <YearlyTtcChart invoices={invoices} />
          {invoices.length > 0 ? (
            <p className="mt-3 text-xs font-medium text-slate-500">
              Comparez les années avec les pastilles. Une année masquée disparaît de la courbe.
            </p>
          ) : null}
        </Panel>

        {yearlyLeads.length > 0 ? (
          <Panel
            title="Évolution annuelle"
            subtitle="Leads et RDV pris par mois, une courbe par année."
            icon={<TrendingUp className="h-6 w-6 text-violet-600" />}
          >
            <YearlyKpiCurves leads={yearlyLeads} />
          </Panel>
        ) : null}

        <section className="grid gap-6 xl:grid-cols-[1.2fr_0.8fr]">
          <Panel
            title="Prestations"
            subtitle="Réservation, présence, CA et perte d'opportunité par soin."
            icon={<Flame className="h-6 w-6 text-orange-500" />}
          >
            <div className="grid gap-3">
              {servicePerformance.length === 0 ? (
                <p className="rounded-3xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-500">
                  Aucune prestation enregistrée sur ce centre.
                </p>
              ) : null}
              {(showAllServices
                ? servicePerformance
                : servicePerformance.slice(0, 4)
              ).map((service) => {
                const honoredRate = ratio(service.honored, service.reservations);
                const missedRate = ratio(service.missed, service.reservations);

                return (
                  <div key={service.name} className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div>
                        <h3 className="text-base font-semibold">{service.name}</h3>
                        <p className="mt-1 text-sm font-bold text-slate-500">
                          {service.reservations} réservations · {formatCurrency(service.revenue)}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Badge tone={service.trend.startsWith("+") ? "green" : "red"}>
                          {service.trend}
                        </Badge>
                        <Badge tone={rateTone(honoredRate)}>
                          {honoredRate}% honoré
                        </Badge>
                        <Badge tone={rateTone(missedRate, true)}>
                          {missedRate}% non honoré
                        </Badge>
                      </div>
                    </div>
                    <div className="mt-4 grid gap-2 md:grid-cols-[1fr_100px] md:items-center">
                      <Progress value={honoredRate} color={toneBarClass[rateTone(honoredRate)]} />
                      <p className="text-right text-sm font-medium text-slate-600">
                        {service.honored}/{service.reservations}
                      </p>
                    </div>
                  </div>
                );
              })}
              {servicePerformance.length > 4 ? (
                <button
                  type="button"
                  onClick={() => setShowAllServices((current) => !current)}
                  className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                >
                  {showAllServices
                    ? "Voir moins"
                    : `Voir plus (${servicePerformance.length - 4})`}
                </button>
              ) : null}
            </div>
          </Panel>

          <Panel
            title="À surveiller"
            icon={<AlertTriangle className="h-6 w-6 text-amber-500" />}
          >
            <div className="grid gap-3">
              {topService.reservations > 0 ? (
                <InsightCard
                  title="Prestation la plus réservée"
                  value={topService.name}
                  detail={`${topService.reservations} réservations · période ${period.from} → ${period.to}`}
                  tone="blue"
                />
              ) : null}
              {weakestService.missed > 0 ? (
                <InsightCard
                  title="Prestation la moins honorée"
                  value={weakestService.name}
                  detail={`${weakestService.missed} absences ou pertes à relancer`}
                  tone="red"
                />
              ) : null}
              {reminderCount > 0 || overdueReminderCount > 0 ? (
                <a href="/dashboard/crm-leads?status=%C3%80%20relancer">
                  <InsightCard
                    title="Relances"
                    value={`${reminderCount} aujourd'hui · ${overdueReminderCount} en retard`}
                    detail="Ouvrir les prospects à relancer"
                    tone="orange"
                  />
                </a>
              ) : null}
              <a
                href="/dashboard/crm-leads?status=Devis"
                className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700"
              >
                Voir les devis
              </a>
              <a
                href="/dashboard/crm-leads?status=No%20show"
                className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700"
              >
                Voir les no-show
              </a>
              <a
                href="/dashboard/crm-leads?status=%C3%80%20relancer"
                className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700"
              >
                Voir les relances
              </a>
            </div>
          </Panel>
        </section>

        <section className="grid gap-6 xl:grid-cols-2 2xl:grid-cols-4">
          <Panel
            title="Créneaux les plus demandés"
            subtitle="Selon les horaires du planning de ce centre."
            icon={<Clock3 className="h-6 w-6 text-blue-600" />}
          >
            <RankList
              rows={requestedSlots.map((slot) => ({
                label: slot.slot,
                value: `${slot.demand}%`,
                sub: `${slot.bookings} réservations · ${slot.missed} absences`,
                percent: slot.demand,
              }))}
            />
          </Panel>

          <Panel
            title="Organique Bookea"
            subtitle="Réservations naturelles depuis la page publique, sans campagne."
            icon={<Sparkles className="h-6 w-6 text-cyan-600" />}
          >
            <RankList rows={organicRows} />
          </Panel>

          <Panel
            title="Sources leads CRM"
            subtitle="D'où viennent les leads enregistrés dans le CRM."
            icon={<MousePointerClick className="h-6 w-6 text-emerald-600" />}
          >
            <RankList
              rows={sourceRows.map((row) => ({
                label: row.label,
                value: `${row.count} lead${row.count > 1 ? "s" : ""}`,
                sub: `${formatCurrency(row.revenue)} CA · ${row.sold} converti${row.sold > 1 ? "s" : ""} · ${row.conversion}% conversion`,
                percent: row.percent,
                progressLabel: `${row.percent}% des leads`,
                valueTone: rateTone(row.conversion),
              }))}
            />
          </Panel>

          <Panel
            title="Campagnes leads"
            subtitle="Comparer les campagnes rattachées aux leads CRM."
            icon={<Star className="h-6 w-6 text-amber-500" />}
          >
            <RankList
              rows={(showAllCampaigns
                ? campaignRows
                : campaignRows.slice(0, 4)
              ).map((row) => ({
                label: row.label,
                value: `${row.count} lead${row.count > 1 ? "s" : ""}`,
                sub: `${formatCurrency(row.revenue)} CA · ${row.sold} converti${row.sold > 1 ? "s" : ""} · ${row.devis} devis · ${row.conversion}% conversion`,
                percent: row.percent,
                progressLabel: `${row.percent}% des leads`,
                tone: rateTone(row.conversion),
              }))}
            />
              {campaignRows.length > 4 ? (
                <button
                  type="button"
                  onClick={() => setShowAllCampaigns((current) => !current)}
                  className="mt-4 w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                >
                  {showAllCampaigns
                    ? "Voir moins"
                    : `Voir plus (${campaignRows.length - 4})`}
                </button>
              ) : null}
          </Panel>
        </section>

        {familyRows.length > 0 ? (
          <Panel
            title="Familles de prestations"
            subtitle="Minceur, visage, épilation définitive et autres catégories du centre. Le détail des campagnes reste disponible."
            icon={<Flame className="h-6 w-6 text-orange-500" />}
          >
            <RankList
              rows={familyRows.map((row) => ({
                label: row.label,
                value: `${row.count} lead${row.count > 1 ? "s" : ""}`,
                sub: `${row.devis} devis · ${row.sold} vente${row.sold > 1 ? "s" : ""} · ${formatCurrency(row.revenue)} CA`,
                percent: Math.round((row.count / Math.max(leadCount, 1)) * 100),
                progressLabel: `${row.count} lead${row.count > 1 ? "s" : ""}`,
              }))}
            />
          </Panel>
        ) : null}

        <section className="grid gap-6 xl:grid-cols-[0.9fr_1.1fr]">
          <Panel
            title="Activité Seya"
            subtitle="Impact de l'IA sur les relances, le planning, les doublons et le chiffre."
            icon={<Sparkles className="h-6 w-6 text-violet-600" />}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {seyaActivity.map((item) => (
                <div key={item.label} className="rounded-3xl border border-violet-100 bg-violet-50/60 p-4">
                  <p className="text-sm font-medium text-slate-600">{item.label}</p>
                  <p className={`mt-3 text-2xl font-semibold ${item.color}`}>{item.value}</p>
                  <p className="mt-2 text-sm font-bold text-slate-500">{item.detail}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 rounded-3xl border border-violet-100 bg-white p-4">
              <p className="text-xs font-medium tracking-wide text-violet-600">
                Lecture rapide
              </p>
              <p className="mt-2 text-sm font-bold leading-6 text-slate-600">
                Cette zone mesure uniquement ce que Seya prépare, détecte ou
                aide à déclencher. Elle reste séparée des statistiques de
                réservations, des campagnes et de l'organique.
              </p>
            </div>
          </Panel>

          {capacityMinutes > 0 ||
          weakestService.missed > 0 ||
          reminderCount > 0 ||
          overdueReminderCount > 0 ||
          duplicateCount > 0 ? (
          <Panel
            title="Diagnostic activité"
            subtitle={`Indicateurs du ${today}, hors période des statistiques si précisé.`}
            icon={<TrendingDown className="h-6 w-6 text-rose-500" />}
          >
            <div className="grid gap-3">
              {(
                [
                  capacityMinutes > 0
                    ? `Planning du ${today} rempli à ${Math.max(0, fillRate)}% (${totalAppointmentMinutes} min réservées sur ${capacityMinutes} min ouvertes).`
                    : "",
                  weakestService.missed > 0
                    ? `${weakestService.name} : ${weakestService.missed} absence${weakestService.missed > 1 ? "s" : ""} sur la période ${period.from} → ${period.to}.`
                    : "",
                  reminderCount > 0 || overdueReminderCount > 0
                    ? `${reminderCount} relance${reminderCount > 1 ? "s" : ""} aujourd'hui · ${overdueReminderCount} en retard.`
                    : "",
                  duplicateCount > 0
                    ? `${duplicateCount} groupe${duplicateCount > 1 ? "s" : ""} de doublons à fusionner.`
                    : "",
                ] as string[]
              )
                .filter(Boolean)
                .map((text, index) => (
                <div key={text} className="flex gap-3 rounded-3xl border border-slate-200 bg-white p-4">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-slate-950 text-sm font-medium text-white">
                    {index + 1}
                  </span>
                  <p className="font-bold leading-7 text-slate-700">{text}</p>
                </div>
              ))}
            </div>
          </Panel>
          ) : null}
        </section>
          </>
        )}
      </div>
    </main>
  );
}

function MetricCard({
  title,
  value,
  detail,
  icon,
  color,
  tone,
}: {
  title: string;
  value: string | number;
  detail: string;
  icon: ReactNode;
  color?: string;
  tone?: RateTone;
}) {
  const textColor = tone ? toneTextClass[tone] : color;
  const cardClass = tone ? toneCardClass[tone] : "border-slate-200 bg-white";
  const iconWrapClass = tone ? toneIconWrapClass[tone] : "bg-slate-50";

  return (
    <div className={`rounded-[26px] border p-5 shadow-sm ${cardClass}`}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-slate-500">{title}</p>
        <div className={`grid h-11 w-11 place-items-center rounded-2xl ${iconWrapClass} ${textColor}`}>
          {icon}
        </div>
      </div>
      <p className={`mt-5 text-2xl font-semibold ${textColor}`}>{value}</p>
      <p className="mt-2 text-sm font-bold text-slate-500">{detail}</p>
    </div>
  );
}

function Panel({
  title,
  subtitle,
  icon,
  children,
}: {
  title: string;
  subtitle?: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-[30px] border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-5 flex items-start gap-3">
        <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-slate-50">
          {icon}
        </div>
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          {subtitle ? (
            <p className="mt-1 font-semibold text-slate-500">{subtitle}</p>
          ) : null}
        </div>
      </div>
      {children}
    </section>
  );
}

function InsightCard({
  title,
  value,
  detail,
  tone,
}: {
  title: string;
  value: string;
  detail: string;
  tone: "blue" | "red" | "violet" | "orange";
}) {
  const tones = {
    blue: "border-blue-100 bg-blue-50 text-blue-700",
    red: "border-red-100 bg-red-50 text-red-700",
    violet: "border-violet-100 bg-violet-50 text-violet-700",
    orange: "border-orange-100 bg-orange-50 text-orange-700",
  };

  return (
    <div className={`rounded-3xl border p-4 ${tones[tone]}`}>
      <p className="text-xs font-medium opacity-80">{title}</p>
      <p className="mt-2 text-base font-semibold">{value}</p>
      <p className="mt-2 text-sm font-bold leading-6 opacity-80">{detail}</p>
    </div>
  );
}

function RankList({
  rows,
}: {
  rows: {
    label: string;
    value: string;
    sub: string;
    percent: number;
    progressLabel?: string;
    tone?: RateTone;
  }[];
}) {
  return (
    <div className="grid gap-4">
      {rows.length === 0 ? (
        <p className="text-sm font-semibold text-slate-500">
          Aucune donnée pour ce centre.
        </p>
      ) : null}
      {rows.map((row) => (
        <div key={row.label}>
          <div className="mb-2 flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-slate-950">{row.label}</p>
              <p className={`text-sm font-semibold ${row.tone ? toneTextClass[row.tone] : "text-slate-500"}`}>
                {row.sub}
              </p>
            </div>
            <p className="font-semibold text-slate-700">{row.value}</p>
          </div>
          <Progress
            value={row.percent}
            color="bg-gradient-to-r from-violet-500 to-cyan-400"
          />
          {row.progressLabel ? (
            <p className="mt-1 text-xs font-medium tracking-wide text-slate-400">
              {row.progressLabel}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function Badge({
  children,
  tone,
}: {
  children: ReactNode;
  tone: "green" | "red" | "orange" | "blue";
}) {
  const tones = {
    green: "bg-emerald-100 text-emerald-700",
    red: "bg-red-100 text-red-700",
    orange: "bg-orange-100 text-orange-700",
    blue: "bg-blue-100 text-blue-700",
  };

  return (
    <span className={`rounded-full px-3 py-1 text-xs font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

function Progress({ value, color }: { value: number; color: string }) {
  return (
    <div className="h-3 overflow-hidden rounded-full bg-slate-200">
      <div
        className={`h-full rounded-full ${color}`}
        style={{ width: `${Math.max(0, Math.min(value, 100))}%` }}
      />
    </div>
  );
}

function buildServicePerformance(appointments: Appointment[], leads: Lead[]) {
  const bookable = appointments.filter(
    (appointment) => !appointment.kind || appointment.kind === "Rendez-vous",
  );
  const grouped = new Map<string, Appointment[]>();

  for (const appointment of bookable) {
    const name = appointment.treatment.trim() || "Soin à préciser";
    grouped.set(name, [...(grouped.get(name) ?? []), appointment]);
  }

  return [...grouped.entries()]
    .map(([name, rows]) => {
      const honored = rows.filter((appointment) =>
        ["Confirmé", "Présent", "Terminé", "Vendu"].includes(appointment.status),
      ).length;
      const missed = rows.filter((appointment) =>
        ["No show", "Annulation", "Pas venu pas prévenu"].includes(
          appointment.status,
        ),
      ).length;
      const revenue = leads
        .filter((lead) => lead.treatment === name)
        .reduce((total, lead) => total + (Number(lead.dealAmount) || 0), 0);

      return {
        name,
        reservations: rows.length,
        honored,
        missed,
        revenue,
        trend: missed > honored ? `-${missed}` : `+${honored}`,
      };
    })
    .sort((left, right) => right.reservations - left.reservations);
}

function summaryGroups(
  groups: CenterStats["sources"],
  totalLeads: number,
) {
  const total = Math.max(totalLeads, 1);
  return groups.map((group) => ({
    label: group.label,
    count: group.count,
    percent: Math.round((group.count / total) * 100),
    conversion: ratio(group.sold, group.count),
    revenue: group.revenue,
    sold: group.sold,
    devis: group.devis,
  }));
}

function groupByLeadField(leadsList: Lead[], field: "source" | "campaign") {
  const total = Math.max(leadsList.length, 1);
  const grouped = leadsList.reduce<Record<string, Lead[]>>((acc, lead) => {
    const key = String(lead[field]);
    acc[key] = [...(acc[key] ?? []), lead];
    return acc;
  }, {});

  return Object.entries(grouped)
    .map(([label, rows]) => {
      const sold = rows.filter((lead) => soldStatuses.includes(lead.status)).length;
      const devis = rows.filter((lead) => lead.status === "Devis").length;
      const revenue = rows.reduce((sum, lead) => sum + lead.dealAmount, 0);

      return {
        label,
        count: rows.length,
        percent: Math.round((rows.length / total) * 100),
        conversion: ratio(sold, rows.length),
        revenue,
        sold,
        devis,
      };
    })
    .sort((a, b) => b.count - a.count);
}

function StatsTabButton({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`border-b-2 px-4 py-3 text-sm font-bold transition-colors ${
        active
          ? "border-violet-600 text-violet-700"
          : "border-transparent text-slate-500 hover:text-slate-900"
      }`}
    >
      {children}
    </button>
  );
}

function minutesBetween(start: string, end: string) {
  const [startHour, startMinute] = String(start || "00:00").split(":").map(Number);
  const [endHour, endMinute] = String(end || "00:00").split(":").map(Number);
  return Math.max(0, endHour * 60 + endMinute - (startHour * 60 + startMinute));
}

function ratio(value: number, total: number) {
  if (!total) return 0;
  return Math.round((value / total) * 100);
}

type RateTone = "green" | "orange" | "red";

function rateTone(percent: number, inverted = false): RateTone {
  if (inverted) {
    if (percent > 50) return "red";
    if (percent >= 35) return "orange";
    return "green";
  }

  if (percent > 50) return "green";
  if (percent >= 35) return "orange";
  return "red";
}

const toneTextClass: Record<RateTone, string> = {
  green: "text-emerald-600",
  orange: "text-orange-500",
  red: "text-red-600",
};

const toneBarClass: Record<RateTone, string> = {
  green: "bg-emerald-500",
  orange: "bg-orange-500",
  red: "bg-red-500",
};

const toneCardClass: Record<RateTone, string> = {
  green: "border-emerald-200 bg-emerald-50",
  orange: "border-orange-200 bg-orange-50",
  red: "border-red-200 bg-red-50",
};

const toneIconWrapClass: Record<RateTone, string> = {
  green: "bg-emerald-100",
  orange: "bg-orange-100",
  red: "bg-red-100",
};

function formatCurrency(value: number) {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(value);
}
