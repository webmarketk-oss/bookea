"use client";

import { useEffect, useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { loadBillingInvoices, type BillingInvoice } from "@/lib/billing-supabase";
import { buildCampaignKpiRows, invoicesOfArrivedLeads } from "@/lib/campaign-kpi";
import { loadCrmKpi } from "@/lib/center-egress";
import { isEverBookedLead } from "@/lib/crm-rdv";
import {
  getLeadOutcomes,
  getLeadRdvTakenDates,
  isRdvBookedStatus,
} from "@/lib/crm-stats";
import { validatedDepositRate } from "@/lib/kpi-deposit-rate";
import {
  countByInscriptionOutcome,
  inscriptionVisitRates,
} from "@/lib/kpi-inscription-rates";
import {
  kpiSqlPeriodBounds,
  kpiViewFromCrmKpi,
  type KpiSqlScope,
  type KpiSqlView,
  type KpiSqlYearSeries,
} from "@/lib/kpi-sql-stats";
import { leadAxis, leadAxisLabels, leadAxisOrder } from "@/lib/lead-axis";
import { followUpLeadStatuses, inactiveLeadStatuses } from "@/lib/lead-statuses";
import { Lead } from "@/types/lead";
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Euro,
  FileText,
  Receipt,
  ShoppingBag,
  TrendingUp,
  Users,
  XCircle,
} from "lucide-react";

type KPIDashboardProps = {
  leads: Lead[];
  sqlStats?: {
    centerId: string;
    timeZone: string;
    scope: KpiSqlScope;
    reloadKey: number;
  } | null;
};

type KPIPeriod =
  | "all"
  | "month"
  | "last15"
  | "last30"
  | "previousMonth"
  | "custom";

const periodLabels: Record<KPIPeriod, string> = {
  all: "Tout",
  month: "Ce mois",
  last15: "15 derniers jours",
  last30: "30 derniers jours",
  previousMonth: "Mois dernier",
  custom: "Personnalisé",
};

const soldStatuses = ["Vendu", "Client converti", "Client"];
const rdvStatuses = [
  "RDV pris",
  "RDV confirmé",
  "RDV programmé",
  "RDV fixé",
  "Acompte envoyé",
  "Acompte reçu",
  "Acompte validé",
  "Acompte en attente",
];
const lostStatuses = [...inactiveLeadStatuses, "Annulation", "Perdu"];
// Encore dans le suivi : pas un RDV, pas une vente, pas une clôture.
const openToTreatStatuses = [
  ...followUpLeadStatuses,
  "Message WhatsApp envoyé",
  "Mail/SMS Injoignable",
];

export default function KPIDashboard({ leads, sqlStats = null }: KPIDashboardProps) {
  const [period, setPeriod] = useState<KPIPeriod>("month");
  const [customStartDate, setCustomStartDate] = useState(getMonthStartIso());
  const [customEndDate, setCustomEndDate] = useState(todayIso());
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [sqlSummary, setSqlSummary] = useState<KpiSqlView | null>(null);
  const [sqlLoading, setSqlLoading] = useState(Boolean(sqlStats?.centerId));
  const [sqlFailed, setSqlFailed] = useState(false);

  useEffect(() => {
    if (sqlStats?.centerId) {
      setInvoices([]);
      return;
    }
    void loadBillingInvoices()
      .then(setInvoices)
      .catch(() => setInvoices([]));
  }, [sqlStats?.centerId]);

  useEffect(() => {
    if (!sqlStats?.centerId) {
      setSqlSummary(null);
      setSqlLoading(false);
      setSqlFailed(false);
      return;
    }
    let cancelled = false;
    setSqlLoading(true);
    setSqlFailed(false);
    const bounds = kpiSqlPeriodBounds(
      period,
      customStartDate,
      customEndDate,
      todayIso(),
    );
    void loadCrmKpi(
      sqlStats.centerId,
      todayIso(),
      sqlStats.timeZone,
      bounds.from || bounds.to ? bounds : undefined,
      sqlStats.scope === "imports",
    )
      .then((payload) => {
        if (!cancelled) {
          setSqlSummary(kpiViewFromCrmKpi(payload));
          setSqlLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSqlSummary(null);
          setSqlFailed(true);
          setSqlLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    customEndDate,
    customStartDate,
    period,
    sqlStats?.centerId,
    sqlStats?.reloadKey,
    sqlStats?.scope,
    sqlStats?.timeZone,
  ]);
  const periodLeads = useMemo(
    () =>
      leads.filter((lead) =>
        isLeadInPeriod(lead, period, customStartDate, customEndDate)
      ),
    [leads, period, customStartDate, customEndDate]
  );

  const isInPeriod = (date: string) =>
    isDateInKpiPeriod(parseDate(date), period, customStartDate, customEndDate);
  const totalProspects = periodLeads.length;
  const rdvLeads = leadsWithRdvInPeriod(leads, periodLeads, isInPeriod);
  const rdvCount = rdvLeads.length;
  const arrivedOutcomes = periodLeads.map((lead) => ({
    outcomes: getLeadOutcomes(lead).map((item) => item.outcome),
  }));
  const soldCount = countByInscriptionOutcome(arrivedOutcomes, "Vendu");
  const cancelledCount = countByInscriptionOutcome(arrivedOutcomes, "Annulation");
  const pvppCount = countByInscriptionOutcome(arrivedOutcomes, "PVPP");
  const depositCount = countByStatus(periodLeads, [
    "Acompte reçu",
    "Acompte validé",
  ]);
  const waitingDepositCount = countByStatus(periodLeads, ["Acompte en attente"]);
  const lostCount = countByStatus(periodLeads, lostStatuses);
  const remainingCount = countByStatus(periodLeads, openToTreatStatuses);
  const revenue = periodLeads
    .filter((lead) => soldStatuses.includes(lead.status))
    .reduce((total, lead) => total + (Number(lead.dealAmount) || 0), 0);

  const globalRates = performanceRates(periodLeads, leads, isInPeriod);
  const conversionRate = globalRates.conversion;
  const rdvRate = globalRates.rdv;
  const attendanceRate = globalRates.attendance;
  const depositRate = globalRates.deposit;
  const redRate = globalRates.red;
  const remainingRate = globalRates.remaining;
  const outOfZoneRate = globalRates.outOfZone;

  const campaignRows = getCampaignRows(periodLeads);
  const campaignStats = buildCampaignKpiRows(
    periodLeads,
    invoicesOfArrivedLeads(invoices, periodLeads, leads),
    leads,
    leadHasTakenRdv,
    (lead) => getLeadOutcomes(lead).some((item) => item.outcome === "Devis"),
  );
  const sourceRows = getSourceRows(periodLeads);
  const campaignDevisTotal = campaignStats.reduce(
    (total, row) => total + row.devis,
    0,
  );
  const campaignInvoiceTotal = campaignStats.reduce(
    (total, row) => total + row.invoices,
    0,
  );
  const axisRows = leadAxisOrder
    .map((axis) => {
      const rows = periodLeads.filter((lead) => leadAxis(lead) === axis);
      const soldAmount = rows.filter((lead) => soldStatuses.includes(lead.status));
      const arrived = rows.map((lead) => ({
        outcomes: getLeadOutcomes(lead).map((item) => item.outcome),
      }));
      return {
        axis,
        label: leadAxisLabels[axis],
        prospects: rows.length,
        rdv: rows.filter((lead) => leadHasTakenRdv(lead)).length,
        sold: countByInscriptionOutcome(arrived, "Vendu"),
        cancelled: countByInscriptionOutcome(arrived, "Annulation"),
        noShow: countByInscriptionOutcome(arrived, "PVPP"),
        revenue: soldAmount.reduce(
          (total, lead) => total + (Number(lead.dealAmount) || 0),
          0,
        ),
        remaining: countByStatus(rows, openToTreatStatuses),
      };
    })
    .filter(
      (row) => row.prospects > 0 || row.sold > 0 || row.cancelled > 0 || row.noShow > 0,
    );
  const axisRateRows = leadAxisOrder
    .map((axis) => {
      const rows = periodLeads.filter((lead) => leadAxis(lead) === axis);
      const axisLeads = leads.filter((lead) => leadAxis(lead) === axis);
      return {
        axis,
        label: leadAxisLabels[axis],
        ...performanceRates(rows, axisLeads, isInPeriod),
      };
    })
    .filter((row) => row.prospects > 0 || hasVisibleRate(row));
  const sqlView = sqlStats?.centerId ? sqlSummary : null;
  const displayProspects = sqlView ? sqlView.prospects : totalProspects;
  const displayRdv = sqlView ? sqlView.rdv : rdvCount;
  const displayDevis = sqlView ? sqlView.devis : campaignDevisTotal;
  const displayInvoices = sqlView ? sqlView.invoices : campaignInvoiceTotal;
  const displaySold = sqlView ? sqlView.sold : soldCount;
  const displayCancelled = sqlView ? sqlView.cancelled : cancelledCount;
  const displayPvpp = sqlView ? sqlView.pvpp : pvppCount;
  const displayDeposit = sqlView ? sqlView.depositsValidated : depositCount;
  const displayWaitingDeposit = sqlView
    ? sqlView.depositsWaiting
    : waitingDepositCount;
  const displayLost = sqlView ? sqlView.lost : lostCount;
  const displayRemaining = sqlView ? sqlView.remaining : remainingCount;
  const displayRevenue = sqlView ? sqlView.revenue : revenue;
  const displayConversion = sqlView ? sqlView.rates.conversion : conversionRate;
  const displayAttendance = sqlView ? sqlView.rates.attendance : attendanceRate;
  const displayRdvRate = sqlView ? sqlView.rates.rdv : rdvRate;
  const displayDepositRate = sqlView ? sqlView.rates.deposit : depositRate;
  const displayRedRate = sqlView ? sqlView.rates.red : redRate;
  const displayOutOfZone = sqlView ? sqlView.rates.outOfZone : outOfZoneRate;
  const displayRemainingRate = sqlView ? sqlView.rates.remaining : remainingRate;
  const displayCampaignRows = sqlView ? sqlView.campaignRows : campaignRows;
  const displaySourceRows = sqlView ? sqlView.sourceRows : sourceRows;
  const displayCampaignStats = sqlView ? sqlView.campaignStats : campaignStats;
  const displayAxisRows = sqlView
    ? [...sqlView.axes].sort(
        (left, right) =>
          leadAxisOrder.indexOf(left.axis as (typeof leadAxisOrder)[number]) -
          leadAxisOrder.indexOf(right.axis as (typeof leadAxisOrder)[number]),
      )
    : axisRows;
  const displayAxisRateRows = sqlView
    ? [...sqlView.axisRates]
        .filter((row) => row.prospects > 0 || hasVisibleRate(row))
        .sort(
          (left, right) =>
            leadAxisOrder.indexOf(left.axis as (typeof leadAxisOrder)[number]) -
            leadAxisOrder.indexOf(right.axis as (typeof leadAxisOrder)[number]),
        )
    : axisRateRows;
  const displayGlobalRates = sqlView ? sqlView.rates : globalRates;
  const displayYearly = sqlView ? sqlView.yearly : undefined;
  const displayCampaignChartMax = Math.max(
    1,
    ...displayCampaignStats.map((row) =>
      Math.max(row.leads, row.rdv, row.devis, row.invoices),
    ),
  );
  const displayCampaignLeadTotal = displayCampaignStats.reduce(
    (total, row) => total + row.leads,
    0,
  );
  const displayCampaignRdvTotal = displayCampaignStats.reduce(
    (total, row) => total + row.rdv,
    0,
  );
  const displayCampaignDevisTotal = displayCampaignStats.reduce(
    (total, row) => total + row.devis,
    0,
  );
  const displayCampaignInvoiceTotal = displayCampaignStats.reduce(
    (total, row) => total + row.invoices,
    0,
  );

  const cards = [
    {
      title: "NB prospects",
      value: displayProspects,
      subtitle: "Total CRM leads",
      icon: Users,
      color: "text-violet-600",
    },
    {
      title: "NB RDV pris",
      value: displayRdv,
      subtitle: "Mois en cours, selon le filtre de date",
      icon: CalendarDays,
      color: "text-blue-600",
    },
    {
      title: "NB devis",
      value: displayDevis,
      subtitle: "À la date d’inscription",
      icon: FileText,
      color: "text-amber-600",
    },
    {
      title: "NB factures",
      value: displayInvoices,
      subtitle: "À la date d’inscription",
      icon: Receipt,
      color: "text-cyan-600",
    },
    {
      title: "NB ventes",
      value: displaySold,
      subtitle: "À la date d’inscription",
      icon: ShoppingBag,
      color: "text-emerald-600",
    },
    {
      title: "Annulations",
      value: displayCancelled,
      subtitle: "À la date d’inscription",
      icon: XCircle,
      color: "text-orange-600",
    },
    {
      title: "PVPP",
      value: displayPvpp,
      subtitle: "Pas venu pas prévenu, à la date d’inscription",
      icon: XCircle,
      color: "text-zinc-700",
    },
    {
      title: "Acomptes validés",
      value: displayDeposit,
      subtitle: "Reçu ou validé",
      icon: CheckCircle2,
      color: "text-green-600",
    },
    {
      title: "Acomptes attente",
      value: displayWaitingDeposit,
      subtitle: "À confirmer",
      icon: Clock3,
      color: "text-yellow-600",
    },
    {
      title: "Perdus",
      value: displayLost,
      subtitle: "Leads rouge",
      icon: XCircle,
      color: "text-red-600",
    },
    {
      title: "Reste à traiter",
      value: displayRemaining,
      subtitle: "Nouveau, appels, SMS, mails, relances",
      icon: AlertCircle,
      color: "text-cyan-600",
    },
  ];

  if (sqlStats?.centerId && (sqlLoading || !sqlView)) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <p className="text-lg font-black text-slate-950">
          {sqlFailed
            ? "Impossible de charger les statistiques"
            : "Chargement des statistiques..."}
        </p>
        <p className="mt-2 text-sm font-semibold text-slate-500">
          {sqlFailed
            ? "Les agrégations du centre n'ont pas répondu."
            : "Bookea lit les totaux du centre."}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h2 className="text-xl font-black text-slate-950">CRM - KPI</h2>
          <p className="mt-1 text-sm font-medium text-slate-500">
            Période sélectionnée :{" "}
            {period === "custom"
              ? `${formatShortDate(customStartDate)} - ${formatShortDate(
                  customEndDate
                )}`
              : periodLabels[period]}
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
          <select
            value={period}
            onChange={(event) => setPeriod(event.target.value as KPIPeriod)}
            className="h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-800 outline-none transition-colors hover:bg-slate-50 focus:border-violet-500 focus:ring-2 focus:ring-violet-100"
          >
            {(Object.keys(periodLabels) as KPIPeriod[]).map((key) => (
              <option key={key} value={key}>
                {periodLabels[key]}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-1.5">
            <label className="flex items-center gap-2 text-xs font-black uppercase text-slate-500">
              Du
              <input
                type="date"
                value={customStartDate}
                onChange={(event) => {
                  setCustomStartDate(event.target.value);
                  setPeriod("custom");
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold text-slate-800 outline-none focus:border-violet-500"
              />
            </label>
            <label className="flex items-center gap-2 text-xs font-black uppercase text-slate-500">
              Au
              <input
                type="date"
                value={customEndDate}
                onChange={(event) => {
                  setCustomEndDate(event.target.value);
                  setPeriod("custom");
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold text-slate-800 outline-none focus:border-violet-500"
              />
            </label>
          </div>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-4 2xl:grid-cols-8">
        {cards.map((card) => {
          const Icon = card.icon;

          return (
            <Card key={card.title} className="border-slate-200 py-0 shadow-sm">
              <CardContent className="p-5">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <p className="text-xs font-bold uppercase text-slate-500">
                    {card.title}
                  </p>
                  <div className="rounded-xl bg-slate-50 p-2">
                    <Icon className={`h-5 w-5 ${card.color}`} />
                  </div>
                </div>
                <p className={`text-3xl font-black ${card.color}`}>
                  {card.value}
                </p>
                <p className="mt-2 text-xs font-medium text-slate-400">
                  {card.subtitle}
                </p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid gap-6 xl:grid-cols-12">
        <Card className="border-slate-200 py-0 shadow-sm xl:col-span-6">
          <CardContent className="p-5">
            <h3 className="text-sm font-black uppercase text-slate-700">
              Taux & performances
            </h3>
            <p className="mb-5 mt-1 text-sm font-medium text-slate-500">
              Transformation et présentiel suivent la date d’inscription. L’acompte
              validé = reçus / (reçus + en attente + envoyés). Un RDV sans acompte
              ne compte pas.
            </p>
            <div className="grid divide-y divide-slate-100 sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-3">
              <Rate label="Taux de transformation" value={displayConversion} color="text-emerald-600" />
              <Rate label="Taux de présentiel" value={displayAttendance} color="text-cyan-600" />
              <Rate label="Taux de prise RDV" value={displayRdvRate} color="text-blue-600" />
              <Rate label="% acompte validé" value={displayDepositRate} color="text-green-600" />
              <Rate label="% leads rouge" value={displayRedRate} color="text-red-600" />
              <Rate label="Taux hors zone" value={displayOutOfZone} color="text-rose-600" />
              <Rate label="% reste à traiter" value={displayRemainingRate} color="text-violet-600" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-slate-200 py-0 shadow-sm xl:col-span-3">
          <CardContent className="p-5">
            <div className="mb-5 flex items-center justify-between gap-3">
              <h3 className="text-sm font-black uppercase text-slate-700">
                Chiffre d&apos;affaires
              </h3>
              <Euro className="h-5 w-5 text-emerald-600" />
            </div>
            <p className="text-4xl font-black text-slate-950">
              {formatCurrency(displayRevenue)}
            </p>
            <p className="mt-3 text-sm font-semibold text-emerald-600">
              Montant des ventes, à la date d’arrivée du lead
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200 py-0 shadow-sm xl:col-span-3">
          <CardContent className="p-5">
            <h3 className="mb-5 text-sm font-black uppercase text-slate-700">
              Répartition par campagne
            </h3>
            <div className="space-y-3">
              {displayCampaignRows.map((row) => (
                <div key={row.name}>
                  <div className="mb-1 flex items-start justify-between gap-3 text-sm">
                    <span className="font-semibold text-slate-700">
                      {row.name}
                    </span>
                    <span className="text-right text-slate-500">
                      <span className="block font-bold text-slate-700">
                        {row.count} leads
                      </span>
                      <span>
                        {row.percent}% · {formatCurrency(row.revenue)}
                      </span>
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100">
                    <div
                      className="h-2 rounded-full bg-gradient-to-r from-violet-500 to-cyan-400"
                      style={{ width: `${row.percent}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-12">
        <Card className="border-slate-200 py-0 shadow-sm xl:col-span-5">
          <CardContent className="p-5">
            <h3 className="mb-4 text-sm font-black uppercase text-slate-700">
              Performances par source de lead
            </h3>
            <div className="overflow-hidden rounded-xl border border-slate-100">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Source</th>
                    <th className="px-4 py-3">Prospects</th>
                    <th className="px-4 py-3">Ventes</th>
                    <th className="px-4 py-3">Taux</th>
                    <th className="px-4 py-3">CA généré</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displaySourceRows.map((row) => (
                    <tr key={row.source}>
                      <td className="px-4 py-3 font-semibold text-slate-800">
                        {row.source}
                      </td>
                      <td className="px-4 py-3">{row.total}</td>
                      <td className="px-4 py-3">{row.sold}</td>
                      <td className="px-4 py-3">{row.rate}%</td>
                      <td className="px-4 py-3 font-semibold">
                        {formatCurrency(row.revenue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card className="border-slate-200 py-0 shadow-sm xl:col-span-12">
          <CardContent className="p-5">
            <YearlyKpiCurves leads={leads} series={displayYearly} />
          </CardContent>
        </Card>
      </div>

      <Card className="border-slate-200 py-0 shadow-sm">
        <CardContent className="p-5">
          <div>
            <h3 className="text-sm font-black uppercase text-slate-700">
              KPI par axe
            </h3>
            <p className="mt-1 text-sm font-medium text-slate-500">
              Le soin décide de l’axe. Ventes, annulations et no-show suivent la date d’inscription, comme les cartes du haut.
            </p>
          </div>
          {displayAxisRows.length === 0 ? (
            <p className="mt-6 text-sm font-medium text-slate-500">
              Aucun lead sur cette période.
            </p>
          ) : (
            <div className="mt-5 overflow-x-auto rounded-xl border border-slate-100">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Axe</th>
                    <th className="px-4 py-3">Prospects</th>
                    <th className="px-4 py-3">RDV</th>
                    <th className="px-4 py-3">Ventes</th>
                    <th className="px-4 py-3">Annulations</th>
                    <th className="px-4 py-3">No show</th>
                    <th className="px-4 py-3">CA</th>
                    <th className="px-4 py-3">Reste à traiter</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayAxisRows.map((row) => (
                    <tr key={row.axis}>
                      <td className="px-4 py-3 font-semibold text-slate-800">{row.label}</td>
                      <td className="px-4 py-3">{row.prospects}</td>
                      <td className="px-4 py-3">{row.rdv}</td>
                      <td className="px-4 py-3">{row.sold}</td>
                      <td className="px-4 py-3">{row.cancelled}</td>
                      <td className="px-4 py-3">{row.noShow}</td>
                      <td className="px-4 py-3 font-semibold">{formatCurrency(row.revenue)}</td>
                      <td className="px-4 py-3">{row.remaining}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-slate-200 py-0 shadow-sm">
        <CardContent className="p-5">
          <div>
            <h3 className="text-sm font-black uppercase text-slate-700">
              Taux par axe
            </h3>
            <p className="mt-1 text-sm font-medium text-slate-500">
              Les mêmes taux que le bloc du haut, calculés sur les prospects de
              chaque axe. L’acompte = reçus / (reçus + en attente + envoyés) de
              cet axe. La ligne Global est le centre entier.
            </p>
          </div>
          <div className="mt-5 overflow-x-auto rounded-xl border border-slate-100">
            <table className="w-full min-w-[920px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Axe</th>
                  <th className="px-4 py-3">Transformation</th>
                  <th className="px-4 py-3">Présentiel</th>
                  <th className="px-4 py-3">Prise RDV</th>
                  <th className="px-4 py-3">Acompte</th>
                  <th className="px-4 py-3">Leads rouge</th>
                  <th className="px-4 py-3">Hors zone</th>
                  <th className="px-4 py-3">Reste à traiter</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <RateAxisRow label="Global" rates={displayGlobalRates} emphasis />
                {displayAxisRateRows.map((row) => (
                  <RateAxisRow key={row.axis} label={row.label} rates={row} />
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
      <Card className="border-slate-200 py-0 shadow-sm">
        <CardContent className="p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h3 className="text-sm font-black uppercase text-slate-700">
                Stats par campagne
              </h3>
              <p className="mt-1 text-sm font-medium text-slate-500">
                Devis et factures des prospects arrivés sur la période, à leur date d’inscription
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-[11px] font-black uppercase text-slate-500">
                  NB total leads
                </p>
                <p className="mt-1 text-2xl font-black text-violet-600">
                  {displayCampaignLeadTotal}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-[11px] font-black uppercase text-slate-500">
                  NB total RDV pris
                </p>
                <p className="mt-1 text-2xl font-black text-blue-600">
                  {displayCampaignRdvTotal}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-[11px] font-black uppercase text-slate-500">
                  NB devis
                </p>
                <p className="mt-1 text-2xl font-black text-amber-600">
                  {displayCampaignDevisTotal}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-[11px] font-black uppercase text-slate-500">
                  NB factures
                </p>
                <p className="mt-1 text-2xl font-black text-cyan-600">
                  {displayCampaignInvoiceTotal}
                </p>
              </div>
            </div>
          </div>

          {displayCampaignStats.length === 0 ? (
            <p className="mt-6 text-sm font-medium text-slate-500">
              Aucune campagne sur cette période.
            </p>
          ) : (
            <CampaignBarChart
              rows={displayCampaignStats}
              maxValue={displayCampaignChartMax}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function YearlyKpiCurves({
  leads,
  series: givenSeries,
}: {
  leads: Lead[];
  series?: KpiSqlYearSeries[];
}) {
  const computed = useMemo(() => getYearlyMonthlySeries(leads), [leads]);
  const series = givenSeries ?? computed;
  const [hiddenYears, setHiddenYears] = useState<number[]>([]);
  const visibleSeries = series.filter((row) => !hiddenYears.includes(row.year));
  const chartMax = niceChartMax(
    Math.max(1, ...visibleSeries.flatMap((row) => [...row.leads, ...row.rdv])),
  );
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((step) =>
    Math.round(chartMax * step),
  );

  function toggleYear(year: number) {
    setHiddenYears((current) =>
      current.includes(year)
        ? current.filter((item) => item !== year)
        : [...current, year],
    );
  }

  return (
    <div>
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-black uppercase text-slate-700">
              Évolution annuelle
            </h3>
            <TrendingUp className="h-5 w-5 text-violet-600" />
          </div>
          <p className="mt-1 text-sm font-medium text-slate-500">
            Leads et RDV pris par mois, une courbe par année
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {series.map((row, index) => {
            const hidden = hiddenYears.includes(row.year);
            const colors = yearCurveColors(index);
            return (
              <button
                key={row.year}
                type="button"
                onClick={() => toggleYear(row.year)}
                className={`rounded-full border px-3 py-1.5 text-xs font-black ${
                  hidden
                    ? "border-slate-200 bg-white text-slate-400"
                    : "border-slate-200 bg-slate-50 text-slate-800"
                }`}
              >
                <span className="mr-2 inline-flex items-center gap-1">
                  <i
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ background: colors.leads }}
                  />
                  <i
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ background: colors.rdv }}
                  />
                </span>
                {row.year}
              </button>
            );
          })}
        </div>
      </div>

      {visibleSeries.length === 0 ? (
        <p className="rounded-xl bg-slate-50 p-5 text-sm font-medium text-slate-500">
          Aucune année sélectionnée.
        </p>
      ) : (
        <>
          <YearlyLineChart
            series={visibleSeries}
            allYears={series.map((row) => row.year)}
            max={chartMax}
            ticks={ticks}
          />
          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs font-semibold text-slate-500">
            {visibleSeries.map((row) => {
              const colors = yearCurveColors(
                series.findIndex((item) => item.year === row.year),
              );
              return (
                <span key={row.year} className="flex items-center gap-3">
                  <span className="font-black text-slate-700">{row.year}</span>
                  <span className="inline-flex items-center gap-1.5">
                    <i
                      className="inline-block h-2 w-4 rounded-full"
                      style={{ background: colors.leads }}
                    />
                    Leads
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <i
                      className="inline-block h-1.5 w-4 rounded-full"
                      style={{ background: colors.rdv }}
                    />
                    RDV pris
                  </span>
                </span>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

const MONTH_LABELS = [
  "Jan",
  "Fév",
  "Mar",
  "Avr",
  "Mai",
  "Juin",
  "Juil",
  "Août",
  "Sep",
  "Oct",
  "Nov",
  "Déc",
];

const YEAR_CURVE_PALETTE = [
  { leads: "#7c3aed", rdv: "#2563eb" },
  { leads: "#c026d3", rdv: "#0f766e" },
  { leads: "#ea580c", rdv: "#4f46e5" },
  { leads: "#e11d48", rdv: "#0284c7" },
];

function yearCurveColors(index: number) {
  return YEAR_CURVE_PALETTE[Math.max(0, index) % YEAR_CURVE_PALETTE.length];
}

type YearlyHoverPoint = {
  x: number;
  y: number;
  year: number;
  month: string;
  value: number;
  kind: "leads" | "rdv";
  color: string;
};

function YearlyLineChart({
  series,
  allYears,
  max,
  ticks,
}: {
  series: Array<{ year: number; leads: number[]; rdv: number[] }>;
  allYears: number[];
  max: number;
  ticks: number[];
}) {
  const [hovered, setHovered] = useState<YearlyHoverPoint | null>(null);
  const width = 720;
  const height = 280;
  const pad = { left: 42, right: 12, top: 28, bottom: 34 };
  const innerWidth = width - pad.left - pad.right;
  const innerHeight = height - pad.top - pad.bottom;

  function point(index: number, value: number) {
    return {
      x: pad.left + (index * innerWidth) / 11,
      y: pad.top + innerHeight - (value / max) * innerHeight,
    };
  }

  function pathFor(values: number[]) {
    return values
      .map((value, index) => {
        const { x, y } = point(index, value);
        return `${index === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  }

  function showPoint(
    row: { year: number; leads: number[]; rdv: number[] },
    index: number,
    kind: "leads" | "rdv",
  ) {
    const values = kind === "leads" ? row.leads : row.rdv;
    const { x, y } = point(index, values[index]);
    const palette = yearCurveColors(allYears.indexOf(row.year));
    setHovered({
      x,
      y,
      year: row.year,
      month: MONTH_LABELS[index],
      value: values[index],
      kind,
      color: kind === "leads" ? palette.leads : palette.rdv,
    });
  }

  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-100 bg-slate-50/70 p-3">
      <div className="relative min-w-[640px]">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-72 w-full"
        role="img"
        aria-label="Courbes mensuelles des leads et des RDV pris par année"
        onMouseLeave={() => setHovered(null)}
      >
        {ticks.map((tick) => {
          const y = pad.top + innerHeight - (tick / max) * innerHeight;
          return (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke="#e2e8f0"
                strokeDasharray="4 4"
              />
              <text
                x={pad.left - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-400 text-[11px] font-semibold"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {MONTH_LABELS.map((label, index) => {
          const x = pad.left + (index * innerWidth) / 11;
          return (
            <text
              key={label}
              x={x}
              y={height - 10}
              textAnchor="middle"
              className="fill-slate-500 text-[11px] font-semibold"
            >
              {label}
            </text>
          );
        })}

        {series.map((row) => {
          const palette = yearCurveColors(allYears.indexOf(row.year));
          return (
            <g key={row.year}>
              <path
                d={pathFor(row.leads)}
                fill="none"
                stroke={palette.leads}
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <path
                d={pathFor(row.rdv)}
                fill="none"
                stroke={palette.rdv}
                strokeWidth="2.5"
                strokeDasharray="6 4"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {row.leads.map((value, index) => {
                const { x, y } = point(index, value);
                const active =
                  hovered?.year === row.year &&
                  hovered.month === MONTH_LABELS[index] &&
                  hovered.kind === "leads";
                return (
                  <g key={`${row.year}-leads-${index}`}>
                    <circle
                      cx={x}
                      cy={y}
                      r="14"
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => showPoint(row, index, "leads")}
                      onFocus={() => showPoint(row, index, "leads")}
                    />
                    <circle
                      cx={x}
                      cy={y}
                      r={active ? 5.5 : 3.5}
                      fill={palette.leads}
                      className="pointer-events-none"
                    />
                  </g>
                );
              })}
              {row.rdv.map((value, index) => {
                const { x, y } = point(index, value);
                const active =
                  hovered?.year === row.year &&
                  hovered.month === MONTH_LABELS[index] &&
                  hovered.kind === "rdv";
                return (
                  <g key={`${row.year}-rdv-${index}`}>
                    <circle
                      cx={x}
                      cy={y}
                      r="14"
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => showPoint(row, index, "rdv")}
                      onFocus={() => showPoint(row, index, "rdv")}
                    />
                    <circle
                      cx={x}
                      cy={y}
                      r={active ? 5.5 : 3.5}
                      fill="#fff"
                      stroke={palette.rdv}
                      strokeWidth="2"
                      className="pointer-events-none"
                    />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      {hovered ? (
        <div
          className={`pointer-events-none absolute z-10 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-lg ${
            hovered.y < 56
              ? "translate-y-3"
              : "-translate-y-[calc(100%+10px)]"
          } ${
            hovered.x < 80
              ? "translate-x-0"
              : hovered.x > width - 80
                ? "-translate-x-full"
                : "-translate-x-1/2"
          }`}
          style={{
            left: `${(hovered.x / width) * 100}%`,
            top: `${(hovered.y / height) * 100}%`,
          }}
        >
          <p className="text-[11px] font-semibold text-slate-500">
            {hovered.month} {hovered.year} ·{" "}
            {hovered.kind === "leads" ? "Leads" : "RDV pris"}
          </p>
          <p
            className="mt-0.5 text-lg font-black leading-none"
            style={{ color: hovered.color }}
          >
            {hovered.value}
          </p>
        </div>
      ) : null}
      </div>
    </div>
  );
}

function getYearlyMonthlySeries(leads: Lead[]) {
  const byYear = new Map<number, { leads: number[]; rdv: number[] }>();

  function emptyMonths() {
    return Array.from({ length: 12 }, () => 0);
  }

  function ensure(year: number) {
    const current = byYear.get(year);
    if (current) {
      return current;
    }
    const next = { leads: emptyMonths(), rdv: emptyMonths() };
    byYear.set(year, next);
    return next;
  }

  ensure(new Date().getFullYear());

  for (const lead of leads) {
    const created = parseDate(lead.createdDate);
    if (created) {
      ensure(created.getFullYear()).leads[created.getMonth()] += 1;
    }

    const rdvMonths = new Set<string>();
    const takenDates = getLeadRdvTakenDates(lead);

    if (takenDates.length > 0) {
      for (const iso of takenDates) {
        const [year, month] = iso.split("-").map(Number);
        if (year && month >= 1 && month <= 12) {
          rdvMonths.add(`${year}-${month - 1}`);
        }
      }
    } else if (leadHasTakenRdv(lead) && created) {
      rdvMonths.add(`${created.getFullYear()}-${created.getMonth()}`);
    }

    for (const key of rdvMonths) {
      const [year, month] = key.split("-").map(Number);
      ensure(year).rdv[month] += 1;
    }
  }

  return [...byYear.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([year, values]) => ({ year, ...values }));
}

function CampaignBarChart({
  rows,
  maxValue,
}: {
  rows: Array<{
    name: string;
    leads: number;
    rdv: number;
    devis: number;
    invoices: number;
  }>;
  maxValue: number;
}) {
  const chartMax = niceChartMax(maxValue);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((step) => Math.round(chartMax * step));
  const columnWidth = Math.max(128, Math.min(180, 880 / Math.max(rows.length, 1)));

  return (
    <div className="mt-6">
      <div className="mb-4 flex flex-wrap gap-5 text-xs font-semibold text-slate-500">
        <span className="flex items-center gap-2">
          <i className="h-2.5 w-2.5 rounded-sm bg-violet-500" />
          Leads
        </span>
        <span className="flex items-center gap-2">
          <i className="h-2.5 w-2.5 rounded-sm bg-blue-500" />
          RDV pris
        </span>
        <span className="flex items-center gap-2">
          <i className="h-2.5 w-2.5 rounded-sm bg-amber-500" />
          Devis
        </span>
        <span className="flex items-center gap-2">
          <i className="h-2.5 w-2.5 rounded-sm bg-cyan-500" />
          Factures
        </span>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-100 bg-slate-50/70 p-4">
        <div
          className="grid"
          style={{
            minWidth: `${Math.max(rows.length * columnWidth + 44, 360)}px`,
            gridTemplateColumns: `44px repeat(${rows.length}, minmax(${columnWidth}px, 1fr))`,
          }}
        >
          <div className="relative h-64">
            {ticks.map((tick) => (
              <div
                key={`label-${tick}`}
                className="absolute right-2 -translate-y-1/2 text-[11px] font-semibold text-slate-400"
                style={{ bottom: `${(tick / chartMax) * 100}%` }}
              >
                {tick}
              </div>
            ))}
          </div>

          {rows.map((row) => (
            <div key={row.name} className="relative h-64 px-3">
              {ticks.map((tick) => (
                <div
                  key={`${row.name}-${tick}`}
                  className="absolute inset-x-0 border-t border-dashed border-slate-200"
                  style={{ bottom: `${(tick / chartMax) * 100}%` }}
                />
              ))}
              <div className="relative z-10 flex h-full items-end justify-center gap-1.5 pb-0">
                <ChartBar
                  value={row.leads}
                  max={chartMax}
                  color="bg-violet-500"
                  label={`${row.leads} leads`}
                />
                <ChartBar
                  value={row.rdv}
                  max={chartMax}
                  color="bg-blue-500"
                  label={`${row.rdv} RDV`}
                />
                <ChartBar
                  value={row.devis}
                  max={chartMax}
                  color="bg-amber-500"
                  label={`${row.devis} devis`}
                />
                <ChartBar
                  value={row.invoices}
                  max={chartMax}
                  color="bg-cyan-500"
                  label={`${row.invoices} factures`}
                />
              </div>
            </div>
          ))}

          <div />
          {rows.map((row) => (
            <div key={`${row.name}-label`} className="px-2 pt-3 text-center">
              <p className="truncate text-xs font-bold text-slate-800" title={row.name}>
                {row.name}
              </p>
              <p className="mt-1 text-[11px] font-medium text-slate-500">
                {row.leads} leads · {row.rdv} RDV · {row.devis} devis ·{" "}
                {row.invoices} factures
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ChartBar({
  value,
  max,
  color,
  label,
}: {
  value: number;
  max: number;
  color: string;
  label: string;
}) {
  const height = value > 0 ? Math.max((value / max) * 100, 8) : 0;

  return (
    <div className="flex h-full w-6 items-end justify-center">
      <div
        className={`relative w-full rounded-t-md ${color}`}
        style={{ height: `${height}%` }}
        title={label}
      >
        {value > 0 ? (
          <span className="absolute inset-x-0 -top-5 text-center text-[11px] font-black text-slate-700">
            {value}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function niceChartMax(value: number) {
  const safe = Math.max(1, value);

  if (safe <= 4) {
    return 4;
  }

  if (safe <= 8) {
    return 8;
  }

  const magnitude = 10 ** Math.floor(Math.log10(safe));
  return Math.ceil(safe / magnitude) * magnitude;
}

type PerformanceRates = {
  prospects: number;
  conversion: number;
  attendance: number;
  rdv: number;
  deposit: number;
  red: number;
  outOfZone: number;
  remaining: number;
};

function leadsWithRdvInPeriod(
  allRows: Lead[],
  periodRows: Lead[],
  isInPeriod: (date: string) => boolean,
) {
  return allRows.filter((lead) => {
    if (getLeadRdvTakenDates(lead).some(isInPeriod)) {
      return true;
    }
    return isEverBookedLead(lead) && periodRows.includes(lead);
  });
}

function performanceRates(
  periodRows: Lead[],
  allRows: Lead[],
  isInPeriod: (date: string) => boolean,
): PerformanceRates {
  const totalProspects = periodRows.length;
  const rdvLeads = leadsWithRdvInPeriod(allRows, periodRows, isInPeriod);
  const rdvCount = rdvLeads.length;
  const visit = inscriptionVisitRates(
    periodRows.map((lead) => ({
      outcomes: getLeadOutcomes(lead).map((item) => item.outcome),
      dealAmount: Number(lead.dealAmount) || 0,
    })),
  );

  return {
    prospects: totalProspects,
    conversion: visit.conversion,
    attendance: visit.attendance,
    rdv: Math.min(100, ratio(rdvCount, totalProspects)),
    deposit: validatedDepositRate(rdvLeads),
    red: ratio(countByStatus(periodRows, lostStatuses), totalProspects),
    outOfZone: ratio(countByStatus(periodRows, ["Hors zone"]), totalProspects),
    remaining: ratio(countByStatus(periodRows, openToTreatStatuses), totalProspects),
  };
}

function hasVisibleRate(rates: PerformanceRates) {
  return (
    rates.conversion > 0 ||
    rates.attendance > 0 ||
    rates.rdv > 0 ||
    rates.deposit > 0 ||
    rates.red > 0 ||
    rates.outOfZone > 0 ||
    rates.remaining > 0
  );
}

function formatRate(value: number) {
  return `${value.toLocaleString("fr-FR", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  })}%`;
}

function RateAxisRow({
  label,
  rates,
  emphasis = false,
}: {
  label: string;
  rates: PerformanceRates;
  emphasis?: boolean;
}) {
  return (
    <tr className={emphasis ? "bg-slate-50 font-semibold" : undefined}>
      <td className="px-4 py-3 font-semibold text-slate-800">{label}</td>
      <td className="px-4 py-3 text-emerald-600">{formatRate(rates.conversion)}</td>
      <td className="px-4 py-3 text-cyan-600">{formatRate(rates.attendance)}</td>
      <td className="px-4 py-3 text-blue-600">{formatRate(rates.rdv)}</td>
      <td className="px-4 py-3 text-green-600">{formatRate(rates.deposit)}</td>
      <td className="px-4 py-3 text-red-600">{formatRate(rates.red)}</td>
      <td className="px-4 py-3 text-rose-600">{formatRate(rates.outOfZone)}</td>
      <td className="px-4 py-3 text-violet-600">{formatRate(rates.remaining)}</td>
    </tr>
  );
}

function Rate({
  label,
  value,
  color,
}: {
  label: string;
  value: number;
  color: string;
}) {
  return (
    <div className="p-4">
      <p className="text-xs font-black uppercase text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-black ${color}`}>
        {formatRate(value)}
      </p>
    </div>
  );
}

function countByStatus(leads: Lead[], statuses: string[]) {
  return leads.filter((lead) => statuses.includes(lead.status)).length;
}

function ratio(value: number, total: number) {
  if (total === 0) {
    return 0;
  }

  return (value / total) * 100;
}

function formatCurrency(value: number) {
  return value.toLocaleString("fr-FR", {
    currency: "EUR",
    style: "currency",
  });
}

function leadHasTakenRdv(lead: Lead) {
  return (
    isRdvBookedStatus(lead.status) ||
    rdvStatuses.includes(lead.status) ||
    getLeadRdvTakenDates(lead).length > 0
  );
}

function getCampaignRows(leads: Lead[]) {
  const counts = new Map<string, number>();

  leads.forEach((lead) => {
    const campaign = lead.campaign || "Sans campagne";
    counts.set(campaign, (counts.get(campaign) ?? 0) + 1);
  });

  return [...counts.entries()]
    .map(([name, count]) => ({
      name,
      count,
      percent: Math.round((count / Math.max(leads.length, 1)) * 100),
      revenue: leads
        .filter((lead) => lead.campaign === name && soldStatuses.includes(lead.status))
        .reduce((total, lead) => total + lead.dealAmount, 0),
    }))
    .sort((current, next) => next.count - current.count)
    .slice(0, 5);
}

function getSourceRows(leads: Lead[]) {
  const sources = [...new Set(leads.map((lead) => lead.source))];

  return sources.map((source) => {
    const sourceLeads = leads.filter((lead) => lead.source === source);
    const soldLeads = sourceLeads.filter((lead) =>
      soldStatuses.includes(lead.status)
    );
    const revenue = soldLeads.reduce(
      (total, lead) => total + lead.dealAmount,
      0
    );

    return {
      source,
      total: sourceLeads.length,
      sold: soldLeads.length,
      rate: Math.round(ratio(soldLeads.length, sourceLeads.length)),
      revenue,
    };
  });
}

function isLeadInPeriod(
  lead: Lead,
  period: KPIPeriod,
  customStartDate: string,
  customEndDate: string
) {
  return isDateInKpiPeriod(
    parseDate(lead.createdDate),
    period,
    customStartDate,
    customEndDate,
  );
}

function isDateInKpiPeriod(
  createdDate: Date | null,
  period: KPIPeriod,
  customStartDate: string,
  customEndDate: string,
) {
  if (period === "all") {
    return true;
  }

  if (!createdDate) {
    return false;
  }

  const now = new Date();
  const today = startOfDay(now);

  if (period === "custom") {
    const startDate = parseDate(customStartDate);
    const endDate = parseDate(customEndDate);

    if (!startDate || !endDate) {
      return false;
    }

    const start = startOfDay(startDate);
    const end = startOfDay(endDate);
    const rangeStart = start <= end ? start : end;
    const rangeEnd = start <= end ? end : start;

    return createdDate >= rangeStart && createdDate <= rangeEnd;
  }

  if (period === "last15") {
    const start = addDays(today, -14);
    return createdDate >= start && createdDate <= today;
  }

  if (period === "last30") {
    const start = addDays(today, -29);
    return createdDate >= start && createdDate <= today;
  }

  if (period === "month") {
    return (
      createdDate.getFullYear() === today.getFullYear() &&
      createdDate.getMonth() === today.getMonth()
    );
  }

  const previousMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);

  return (
    createdDate.getFullYear() === previousMonth.getFullYear() &&
    createdDate.getMonth() === previousMonth.getMonth()
  );
}

function parseDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);

  if (!year || !month || !day) {
    return null;
  }

  return new Date(year, month - 1, day);
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number) {
  const nextDate = new Date(date);
  nextDate.setDate(nextDate.getDate() + days);

  return nextDate;
}

function todayIso() {
  return toDateInputValue(new Date());
}

function getMonthStartIso() {
  const today = new Date();
  return toDateInputValue(new Date(today.getFullYear(), today.getMonth(), 1));
}

function toDateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function formatShortDate(value: string) {
  const date = parseDate(value);

  if (!date) {
    return "--/--/----";
  }

  return date.toLocaleDateString("fr-FR");
}
