"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PlaceSuggestField } from "@/components/forms/place-suggest-field";
import { AdaptiveSelect } from "@/components/ui/adaptive-select";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  leadStatusClassName,
  leadStatusMenuClassName,
  leadStatusClasses,
  leadStatusSelectOptions,
} from "@/lib/lead-statuses";
import {
  defaultCenterDepositLinks,
  getCenterServices,
  getSourceNames,
  readCenterSettings,
  type CenterDepositLinkSetting,
} from "@/lib/center-settings";
import {
  defaultSmsSettings,
  fillSmsTemplate,
  getSmsTemplate,
  loadCenterSmsSettings,
  type CenterSmsSettings,
} from "@/lib/sms-settings";
import { sendBookeaSms } from "@/lib/send-sms";
import { sendLeadWhatsApp } from "@/lib/send-whatsapp";
import { commentsWithoutRepeatedOffer } from "@/lib/lead-offer";
import { reminderDateAfterStatusChange } from "@/lib/crm-stats";
import {
  formatWhatsAppDate,
  type LeadWhatsAppMessage,
} from "@/lib/lead-whatsapp";
import { Lead, LeadStatus } from "@/types/lead";
import {
  Calendar,
  FileText,
  Gift,
  Mail,
  MessageCircle,
  MapPin,
  MoreVertical,
  PanelRightClose,
  Pencil,
  Phone,
  Sparkles,
  Trash2,
} from "lucide-react";

type LeadDetailsTab = "information" | "history" | "comments" | "devis" | "ai";

type LeadInfoForm = {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  birthDate: string;
  gender: string;
  address: string;
  postalCode: string;
  city: string;
  source: Lead["source"];
  campaign: string;
  treatment: string;
  commercial: string;
  status: LeadStatus;
  dealAmount: string;
  reminderDate: string;
  reminderTime: string;
  nextAction: string;
};

interface LeadDetailsProps {
  lead: Lead;
  onAddActivity: (leadId: string, text: string) => void | Promise<boolean | void>;
  onDeleteActivity: (leadId: string, activityId: string) => void;
  onUpdateLead: (
    leadId: string,
    patch: LeadInfoForm,
  ) => void | Promise<void>;
  onClose: () => void;
  commercialOptions?: string[];
  statusOptions?: LeadStatus[];
  whatsAppMessages?: LeadWhatsAppMessage[] | "loading" | "error";
}

const leadSources: Lead["source"][] = [
  "Facebook",
  "Instagram",
  "Google",
  "Site Web",
  "Organique",
];

const genderOptions = ["À compléter", "Femme", "Homme", "Non renseigné"];

function leadToInfoForm(lead: Lead): LeadInfoForm {
  return {
    firstName: lead.firstName,
    lastName: lead.lastName,
    phone: lead.phone,
    email: lead.email,
    birthDate: lead.birthDate ?? "",
    gender: lead.gender?.trim() || "À compléter",
    address: lead.address ?? "",
    postalCode: lead.postalCode ?? "",
    city: lead.city ?? "",
    source: lead.source,
    campaign: lead.campaign,
    treatment: lead.treatment,
    commercial: lead.commercial,
    status: lead.status,
    dealAmount: lead.dealAmount ? String(lead.dealAmount) : "",
    reminderDate: lead.reminderDate ?? "",
    reminderTime: lead.reminderTime ?? "",
    nextAction: lead.nextAction,
  };
}

export default function LeadDetails({
  lead,
  onAddActivity,
  onDeleteActivity,
  onUpdateLead,
  onClose,
  commercialOptions = [],
  statusOptions,
  whatsAppMessages,
}: LeadDetailsProps) {
  const fullName = `${lead.firstName} ${lead.lastName}`;
  const commentDisplay = useMemo(() => {
    const comments = lead.activityLog.filter((item) => item.type === "comment");
    const shown = commentsWithoutRepeatedOffer(comments.map((item) => ({ text: item.text })));
    return new Map(comments.map((item, index) => [item.id, shown[index]]));
  }, [lead.activityLog]);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentSaving, setCommentSaving] = useState(false);
  const [infoForm, setInfoForm] = useState<LeadInfoForm>(() => leadToInfoForm(lead));
  const infoFormRef = useRef(infoForm);
  const [infoSaving, setInfoSaving] = useState(false);
  const [infoError, setInfoError] = useState("");
  const infoSavingRef = useRef(false);
  const infoResaveRef = useRef(false);
  const saveLeadInfoRef = useRef<() => Promise<void>>(async () => {});
  const [activeTab, setActiveTab] = useState<LeadDetailsTab>("information");
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [depositLinks, setDepositLinks] =
    useState<CenterDepositLinkSetting[]>(defaultCenterDepositLinks);
  const [selectedDepositLinkId, setSelectedDepositLinkId] = useState(
    String(defaultCenterDepositLinks[0]?.id ?? ""),
  );
  const [smsSettings, setSmsSettings] = useState<CenterSmsSettings>(defaultSmsSettings);
  const [smsCenterName, setSmsCenterName] = useState("");
  const [smsMode, setSmsMode] = useState("template");
  const [smsTemplateId, setSmsTemplateId] = useState(defaultSmsSettings.leadWelcomeTemplateId);
  const [smsDraft, setSmsDraft] = useState("");
  const [smsSending, setSmsSending] = useState(false);
  const [smsNotice, setSmsNotice] = useState("");
  const [isWhatsAppOpen, setIsWhatsAppOpen] = useState(false);
  const [whatsAppDraft, setWhatsAppDraft] = useState("");
  const [whatsAppSending, setWhatsAppSending] = useState(false);
  const [whatsAppNotice, setWhatsAppNotice] = useState("");
  const whatsAppTextareaRef = useRef<HTMLTextAreaElement>(null);
  const commentTextareaRef = useRef<HTMLTextAreaElement>(null);

  infoFormRef.current = infoForm;

  useEffect(() => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active.closest("[data-lead-info-form='true']")
    ) {
      return;
    }

    setInfoForm(leadToInfoForm(lead));
  }, [
    lead.id,
    lead.firstName,
    lead.lastName,
    lead.phone,
    lead.email,
    lead.birthDate,
    lead.gender,
    lead.address,
    lead.postalCode,
    lead.city,
    lead.source,
    lead.campaign,
    lead.treatment,
    lead.commercial,
    lead.status,
    lead.dealAmount,
    lead.reminderDate,
    lead.reminderTime,
    lead.nextAction,
  ]);

  useEffect(() => {
    const refreshDepositLinks = () => {
      const settings = readCenterSettings();
      const nextLinks =
        settings?.depositLinks?.filter((link) => link.active) ??
        defaultCenterDepositLinks;

      setDepositLinks(nextLinks.length > 0 ? nextLinks : defaultCenterDepositLinks);
      setSelectedDepositLinkId((current) => {
        const hasCurrent = nextLinks.some((link) => String(link.id) === current);
        return hasCurrent ? current : String(nextLinks[0]?.id ?? "");
      });
    };

    refreshDepositLinks();
    window.addEventListener("bookea-center-settings-updated", refreshDepositLinks);
    void loadCenterSmsSettings()
      .then((result) => {
        setSmsSettings(result.settings);
        setSmsCenterName(result.centerName);
        setSmsTemplateId(result.settings.leadWelcomeTemplateId);
      })
      .catch(() => null);
    return () =>
      window.removeEventListener(
        "bookea-center-settings-updated",
        refreshDepositLinks,
      );
  }, []);

  useEffect(() => {
    function flushLeadBeforeCenterSwitch() {
      saveLeadInfo();
    }

    window.addEventListener(
      "bookea-center-will-switch",
      flushLeadBeforeCenterSwitch,
    );
    return () =>
      window.removeEventListener(
        "bookea-center-will-switch",
        flushLeadBeforeCenterSwitch,
      );
  }, []);

  const selectedDepositLink =
    depositLinks.find((link) => String(link.id) === selectedDepositLinkId) ??
    depositLinks[0] ??
    defaultCenterDepositLinks[0];

  const smsPreview = useMemo(() => {
    if (smsMode === "free") {
      return smsDraft;
    }

    if (smsMode === "deposit" && selectedDepositLink) {
      return `${selectedDepositLink.message} ${selectedDepositLink.url}`.trim();
    }

    return fillSmsTemplate(getSmsTemplate(smsSettings, smsTemplateId).body, {
      firstName: lead.firstName,
      lastName: lead.lastName,
      treatment: lead.treatment,
      centerName: smsCenterName,
    });
  }, [
    lead.firstName,
    lead.lastName,
    lead.treatment,
    selectedDepositLink,
    smsCenterName,
    smsDraft,
    smsMode,
    smsSettings,
    smsTemplateId,
  ]);

  async function addComment() {
    const text = commentDraft.trim();

    if (!text || commentSaving) {
      return;
    }

    setCommentSaving(true);
    const saved = await Promise.resolve(onAddActivity(lead.id, text));
    setCommentSaving(false);
    if (saved !== false) {
      setCommentDraft((current) => (current.trim() === text ? "" : current));
    }
  }

  async function saveLeadInfo() {
    const form = infoFormRef.current;
    const firstName = form.firstName.trim();
    const lastName = form.lastName.trim();

    if (!firstName) {
      setInfoError("Indique au moins un prénom pour enregistrer.");
      return;
    }

    const nextTreatment = form.treatment.trim() || lead.treatment;
    const campaignEdited =
      form.campaign.trim() !== (lead.campaign || "").trim();
    const treatmentEdited =
      nextTreatment !== (lead.treatment || "").trim();
    const nextCampaign = campaignEdited
      ? form.campaign.trim() || lead.campaign
      : treatmentEdited
        ? nextTreatment
        : form.campaign.trim() || lead.campaign;

    const nextReminderDate =
      form.status !== lead.status
        ? reminderDateAfterStatusChange(lead.reminderDate, form.reminderDate) ?? ""
        : form.reminderDate;
    const nextForm: LeadInfoForm = {
      ...form,
      firstName,
      lastName,
      phone: form.phone.trim(),
      email: form.email.trim(),
      campaign: nextCampaign,
      treatment: nextTreatment,
      nextAction: form.nextAction.trim() || "À contacter",
      reminderDate: nextReminderDate,
      reminderTime: nextReminderDate ? form.reminderTime : "",
    };

    if (JSON.stringify(nextForm) === JSON.stringify(leadToInfoForm(lead))) {
      return;
    }

    if (infoSavingRef.current) {
      infoResaveRef.current = true;
      return;
    }

    setInfoError("");
    setInfoForm(nextForm);
    infoSavingRef.current = true;
    setInfoSaving(true);
    try {
      await Promise.resolve(onUpdateLead(lead.id, nextForm));
    } catch (error) {
      infoResaveRef.current = false;
      setInfoError(
        error instanceof Error
          ? error.message
          : "L'offre n'a pas pu être enregistrée.",
      );
    } finally {
      infoSavingRef.current = false;
      setInfoSaving(false);
    }
    if (infoResaveRef.current) {
      infoResaveRef.current = false;
      void saveLeadInfoRef.current();
    }
  }
  saveLeadInfoRef.current = saveLeadInfo;

  function openRdvInAgenda() {
    const params = new URLSearchParams({
      newRdv: "1",
      name: fullName,
      phone: lead.phone,
      treatment: lead.treatment,
      source: "Prospect",
    });

    window.open(`/dashboard/agenda?${params.toString()}`, "_blank", "noopener,noreferrer");
  }

  function openNote() {
    setActiveTab("comments");
    setIsMoreOpen(false);
    window.setTimeout(() => commentTextareaRef.current?.focus(), 0);
  }

  function toggleWhatsApp() {
    setIsWhatsAppOpen((open) => !open);
    setWhatsAppNotice("");
    window.setTimeout(() => whatsAppTextareaRef.current?.focus(), 0);
  }

  async function sendWhatsApp() {
    const text = whatsAppDraft.trim();
    if (!lead.phone.trim()) {
      setWhatsAppNotice("Ce prospect n'a pas de téléphone.");
      return;
    }
    if (!text) {
      setWhatsAppNotice("Écris le message WhatsApp.");
      return;
    }
    setWhatsAppSending(true);
    setWhatsAppNotice("");
    const result = await sendLeadWhatsApp(lead.id, text);
    setWhatsAppSending(false);
    if (!result.ok) {
      setWhatsAppNotice(result.error);
      return;
    }
    setWhatsAppDraft("");
    setWhatsAppNotice(
      result.via === "template"
        ? "Le prospect ne vous a pas écrit depuis plus de 24 h : WhatsApp impose le modèle approuvé, c'est lui qui est parti. Votre texte pourra partir dès qu'il répond."
        : "WhatsApp envoyé. La conversation est dans Seya CRM.",
    );
  }

  async function sendLeadSms(messageOverride?: string) {
    const message = (messageOverride ?? (smsMode === "free" ? smsDraft : smsPreview)).trim();

    if (!lead.phone.trim()) {
      setSmsNotice("Ce prospect n'a pas de téléphone.");
      return;
    }

    if (!message) {
      setSmsNotice("Écris un SMS ou choisis un modèle.");
      return;
    }

    setSmsSending(true);
    setSmsNotice("Envoi SMS en cours...");

    try {
      const result = await sendBookeaSms({
        phone: lead.phone,
        firstName: lead.firstName,
        lastName: lead.lastName,
        treatment: lead.treatment,
        centerName: smsCenterName,
        message,
      });

      if (!result.ok) {
        throw new Error(result.error || "Envoi SMS refusé");
      }

      setSmsNotice("SMS envoyé.");
      onAddActivity(lead.id, `SMS envoyé : ${message}`);
    } catch (error) {
      setSmsNotice(
        error instanceof Error ? error.message : "Impossible d'envoyer le SMS.",
      );
    } finally {
      setSmsSending(false);
    }
  }

  return (
    <Card
      data-lead-fiche="true"
      className="min-h-full overflow-visible rounded-2xl border-slate-200 py-0 shadow-sm"
    >
      <CardContent className="space-y-5 p-5">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0" data-fiche-keep-open="true">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 text-xl font-bold leading-tight text-slate-950">
                {fullName}
              </h2>
              <Badge className={leadStatusClasses[lead.status]}>
                {lead.status}
              </Badge>
            </div>
            <p className="mt-1 text-xs font-medium text-slate-400">
              Prospect depuis {lead.createdAt}
            </p>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
            aria-label="Rabattre la fiche"
            title="Rabattre la fiche"
          >
            <PanelRightClose className="h-4 w-4" />
          </Button>
        </header>

        <div data-fiche-keep-open="true" className="space-y-5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
          <ActionButton
            label="Appeler"
            icon={<Phone className="h-4 w-4" />}
            className="border-blue-100 bg-blue-50 text-blue-700 hover:bg-blue-100"
          />
          <ActionButton
            label="WhatsApp"
            icon={<MessageCircle className="h-4 w-4" />}
            className="border-emerald-100 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
            onClick={toggleWhatsApp}
          />
          <ActionButton
            label="RDV"
            icon={<Calendar className="h-4 w-4" />}
            className="border-violet-100 bg-violet-50 text-violet-700 hover:bg-violet-100"
            onClick={openRdvInAgenda}
          />
          <ActionButton
            label="Note"
            icon={<Pencil className="h-4 w-4" />}
            className="border-amber-100 bg-amber-50 text-amber-700 hover:bg-amber-100"
            onClick={openNote}
          />
          <div className="relative">
            <ActionButton
              label="Plus"
              icon={<MoreVertical className="h-4 w-4" />}
              className="w-full border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              onClick={() => setIsMoreOpen((value) => !value)}
            />
            {isMoreOpen && (
              <div className="absolute right-0 top-14 z-30 w-44 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                <MoreAction label="Informations" onClick={() => {
                  setActiveTab("information");
                  setIsMoreOpen(false);
                }} />
                <MoreAction label="Historique" onClick={() => {
                  setActiveTab("history");
                  setIsMoreOpen(false);
                }} />
                <MoreAction label="Commentaire" onClick={openNote} />
                <MoreAction label="IA Seya" onClick={() => {
                  setActiveTab("ai");
                  setIsMoreOpen(false);
                }} />
              </div>
            )}
          </div>
        </div>

        {isWhatsAppOpen && (
          <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-3">
            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-black uppercase text-emerald-700">
                  Envoyer un WhatsApp
                </span>
                <a
                  href={`/dashboard/seya-crm?lead=${encodeURIComponent(lead.id)}`}
                  className="text-[11px] font-black text-emerald-700 underline"
                >
                  Voir dans Seya CRM
                </a>
              </div>
              <textarea
                ref={whatsAppTextareaRef}
                value={whatsAppDraft}
                onChange={(event) => setWhatsAppDraft(event.target.value)}
                rows={4}
                className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold leading-5 text-slate-800 outline-none"
                placeholder="Écris le message WhatsApp (envoyé depuis le numéro Bookea, même si Seya est désactivée)."
              />
              <Button
                type="button"
                disabled={whatsAppSending}
                onClick={() => void sendWhatsApp()}
                className="rounded-xl bg-emerald-600 px-4 text-xs font-black text-white hover:bg-emerald-700"
              >
                {whatsAppSending ? "Envoi..." : "Envoyer WhatsApp"}
              </Button>
              {whatsAppNotice ? (
                <p className="text-xs font-semibold text-emerald-800">{whatsAppNotice}</p>
              ) : null}
            </div>
          </div>
        )}

        <div className="rounded-2xl border border-blue-100 bg-blue-50 p-3">
          <div className="grid gap-2">
            <label className="block">
              <span className="mb-1 block text-[11px] font-black uppercase text-blue-700">
                Envoyer un SMS
              </span>
              <select
                value={
                  smsMode === "template"
                    ? `template:${smsTemplateId}`
                    : smsMode === "deposit"
                      ? `deposit:${selectedDepositLinkId}`
                      : smsMode
                }
                onChange={(event) => {
                  const value = event.target.value;
                  if (value.startsWith("template:")) {
                    setSmsMode("template");
                    setSmsTemplateId(value.replace("template:", ""));
                    return;
                  }

                  if (value.startsWith("deposit:")) {
                    setSmsMode("deposit");
                    setSelectedDepositLinkId(value.replace("deposit:", ""));
                    return;
                  }

                  setSmsMode(value);
                }}
                className="h-10 w-full rounded-xl border border-blue-200 bg-white px-3 text-xs font-black text-slate-800 outline-none"
              >
                {smsSettings.templates.map((template) => (
                  <option key={template.id} value={`template:${template.id}`}>
                    Modèle : {template.name}
                  </option>
                ))}
                {depositLinks.map((link) => (
                  <option key={link.id} value={`deposit:${link.id}`}>
                    Acompte : {link.name}
                  </option>
                ))}
                <option value="free">Texte libre</option>
              </select>
            </label>
            {smsMode === "deposit" && (
              <select
                value={selectedDepositLinkId}
                onChange={(event) => setSelectedDepositLinkId(event.target.value)}
                className="h-10 w-full rounded-xl border border-blue-200 bg-white px-3 text-xs font-black text-slate-800 outline-none"
              >
                {depositLinks.map((link) => (
                  <option key={link.id} value={link.id}>
                    {link.name}
                  </option>
                ))}
              </select>
            )}
            <textarea
              value={smsMode === "free" ? smsDraft : smsPreview}
              onChange={(event) => {
                setSmsMode("free");
                setSmsDraft(event.target.value);
              }}
              rows={4}
              className="w-full rounded-xl border border-blue-200 bg-white px-3 py-2 text-xs font-semibold leading-5 text-slate-800 outline-none"
              placeholder="Écris le SMS ou choisis un modèle."
            />
            <Button
              type="button"
              disabled={smsSending}
              onClick={() => void sendLeadSms()}
              className="rounded-xl bg-blue-600 px-4 text-xs font-black text-white hover:bg-blue-700"
            >
              {smsSending ? "Envoi..." : "Envoyer SMS"}
            </Button>
            {smsNotice ? (
              <p className="text-xs font-black text-blue-800">{smsNotice}</p>
            ) : null}
          </div>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 min-[1700px]:grid-cols-5">
            <LeadTabButton
              active={activeTab === "information"}
              onClick={() => setActiveTab("information")}
            >
              Informations
            </LeadTabButton>
            <LeadTabButton
              active={activeTab === "history"}
              onClick={() => setActiveTab("history")}
            >
              Historique
            </LeadTabButton>
            <LeadTabButton
              active={activeTab === "comments"}
              onClick={() => setActiveTab("comments")}
            >
              Commentaires
            </LeadTabButton>
            <LeadTabButton
              active={activeTab === "devis"}
              onClick={() => setActiveTab("devis")}
            >
              Devis
            </LeadTabButton>
            <LeadTabButton
              active={activeTab === "ai"}
              onClick={() => setActiveTab("ai")}
            >
              IA
            </LeadTabButton>
          </div>

          {activeTab === "comments" && (
            <div className="space-y-4 pr-1">
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <textarea
                ref={commentTextareaRef}
                placeholder="Ajouter un commentaire..."
                value={commentDraft}
                onChange={(event) => setCommentDraft(event.target.value)}
                onWheel={(event) => {
                  const field = event.currentTarget;
                  if (field.scrollHeight > field.clientHeight + 1) {
                    return;
                  }

                  field
                    .closest("[class*='overflow-y-auto']")
                    ?.scrollBy({ top: event.deltaY });
                }}
                className="min-h-24 w-full resize-none overflow-y-auto bg-transparent text-sm outline-none placeholder:text-slate-400"
              />

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-2 text-slate-400">
                  <FileText className="h-4 w-4" />
                  <Pencil className="h-4 w-4" />
                </div>

                <Button
                  size="sm"
                  onClick={() => void addComment()}
                  disabled={commentDraft.trim().length === 0 || commentSaving}
                  className="shrink-0"
                >
                  {commentSaving ? "Enregistrement..." : "Ajouter"}
                </Button>
              </div>
            </div>

            {lead.activityLog.map((comment) => {
              const text =
                comment.type === "comment"
                  ? commentDisplay.get(comment.id) || ""
                  : comment.text;
              if (!text.trim()) {
                return null;
              }
              return (
              <CommentCard
                key={comment.id}
                author={comment.author}
                date={comment.date}
                text={text}
                highlight={comment.type === "system" || comment.type === "status"}
                onDelete={
                  comment.type === "comment"
                    ? () => onDeleteActivity(lead.id, comment.id)
                    : undefined
                }
              />
              );
            })}

            <CommentCard
              author="Seya"
              date="Suggestion"
              text="Relancer avec un message court, proposer un créneau cette semaine et rappeler l'acompte si le prospect confirme."
              highlight
            />
            </div>
          )}

          {activeTab === "devis" ? <ProspectQuote leadId={lead.id} treatment={lead.treatment} amount={lead.dealAmount} /> : null}

          {activeTab === "information" && (
            <form
              data-lead-info-form="true"
              className="space-y-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                saveLeadInfo();
              }}
              onBlur={(event) => {
                const next = event.relatedTarget;
                if (next instanceof Node && event.currentTarget.contains(next)) {
                  return;
                }
                saveLeadInfo();
              }}
            >
              <div className="grid grid-cols-2 gap-2">
                <InfoField
                  label="Prénom"
                  value={infoForm.firstName}
                  onChange={(value) =>
                    setInfoForm((form) => ({ ...form, firstName: value }))
                  }
                />
                <InfoField
                  label="Nom"
                  value={infoForm.lastName}
                  onChange={(value) =>
                    setInfoForm((form) => ({ ...form, lastName: value }))
                  }
                />
              </div>
              <InfoField
                icon={<Phone />}
                label="Téléphone"
                value={infoForm.phone}
                onChange={(value) =>
                  setInfoForm((form) => ({ ...form, phone: value }))
                }
              />
              <InfoField
                icon={<Mail />}
                label="Email"
                value={infoForm.email}
                onChange={(value) =>
                  setInfoForm((form) => ({ ...form, email: value }))
                }
              />
              <div>
                <InfoField
                  icon={<Gift />}
                  label="Date d'anniversaire"
                  type="date"
                  value={infoForm.birthDate}
                  onChange={(value) =>
                    setInfoForm((form) => ({ ...form, birthDate: value }))
                  }
                />
                {infoForm.birthDate ? (
                  <p className="mt-1 px-1 text-xs font-semibold text-rose-600">
                    {birthdayGiftHint(infoForm.birthDate)}
                  </p>
                ) : (
                  <p className="mt-1 px-1 text-xs font-medium text-slate-500">
                    Pour le cadeau d&apos;anniversaire et le SMS du jour J
                  </p>
                )}
              </div>
              <InfoSelect
                label="Genre"
                value={infoForm.gender}
                options={genderOptions}
                onChange={(value) =>
                  setInfoForm((form) => ({ ...form, gender: value }))
                }
              />
              <PlaceSuggestField
                label="Adresse"
                kind="address"
                value={infoForm.address}
                placeholder="12 rue de France"
                labelClassName="text-xs font-medium text-slate-500"
                inputClassName="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-500"
                onChange={(value) =>
                  setInfoForm((form) => ({ ...form, address: value }))
                }
                onSelect={(place) =>
                  setInfoForm((form) => ({
                    ...form,
                    address: place.street,
                    postalCode: place.postcode || form.postalCode,
                    city: place.city || form.city,
                  }))
                }
              />
              <div className="grid grid-cols-[7.5rem_1fr] gap-2">
                <InfoField
                  label="Code postal"
                  value={infoForm.postalCode}
                  onChange={(value) =>
                    setInfoForm((form) => ({ ...form, postalCode: value }))
                  }
                />
                <PlaceSuggestField
                  label="Ville"
                  kind="city"
                  value={infoForm.city}
                  placeholder="Gap"
                  labelClassName="text-xs font-medium text-slate-500"
                  inputClassName="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-500"
                  onChange={(value) =>
                    setInfoForm((form) => ({ ...form, city: value }))
                  }
                  onSelect={(place) =>
                    setInfoForm((form) => ({
                      ...form,
                      city: place.city,
                      postalCode: place.postcode || form.postalCode,
                    }))
                  }
                />
              </div>
              <InfoSelect
                icon={<MapPin />}
                label="Source"
                value={infoForm.source}
                options={Array.from(
                  new Set([
                    ...leadSources,
                    ...getSourceNames(readCenterSettings()),
                    infoForm.source,
                  ]),
                )}
                onChange={(value) =>
                  setInfoForm((form) => ({
                    ...form,
                    source: value as Lead["source"],
                  }))
                }
              />
              {lead.importTool ? (
                <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-500">
                  Import technique :{" "}
                  <span className="font-semibold text-slate-700">{lead.importTool}</span>
                </p>
              ) : null}
              <InfoField
                label="Axe / soin"
                value={infoForm.treatment}
                list="lead-treatment-options"
                onChange={(value) =>
                  setInfoForm((form) => ({ ...form, treatment: value }))
                }
              />
              <InfoField
                label="Offre / campagne"
                value={infoForm.campaign}
                onChange={(value) =>
                  setInfoForm((form) => ({ ...form, campaign: value }))
                }
              />
              <datalist id="lead-treatment-options">
                {getCenterServices(readCenterSettings()).map((service) => (
                  <option key={service.id} value={service.name} />
                ))}
              </datalist>
              <InfoSelect
                label="Commercial"
                value={infoForm.commercial}
                options={
                  commercialOptions.includes(infoForm.commercial)
                    ? commercialOptions
                    : [infoForm.commercial, ...commercialOptions].filter(Boolean)
                }
                onChange={(value) => {
                  const nextForm = {
                    ...infoFormRef.current,
                    commercial: value,
                  };
                  infoFormRef.current = nextForm;
                  setInfoForm(nextForm);
                  void saveLeadInfo();
                }}
              />
              <label className="block rounded-xl bg-slate-50 px-3 py-2.5">
                <span className="mb-1.5 block text-xs font-medium text-slate-500">
                  Statut
                </span>
                <AdaptiveSelect
                  ariaLabel="Statut"
                  value={infoForm.status}
                  options={
                    statusOptions
                      ? statusOptions.includes(infoForm.status)
                        ? statusOptions
                        : [infoForm.status, ...statusOptions]
                      : leadStatusSelectOptions(infoForm.status)
                  }
                  onChange={(status) => {
                    const nextForm = {
                      ...infoFormRef.current,
                      status: status as LeadStatus,
                    };
                    infoFormRef.current = nextForm;
                    setInfoForm(nextForm);
                    void saveLeadInfo();
                  }}
                  optionClassName={leadStatusMenuClassName}
                  className={`h-8 w-full rounded-full border-0 px-3 text-xs font-semibold outline-none ring-1 ${leadStatusClassName(infoForm.status)}`}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <InfoField
                  label="Montant (€)"
                  value={infoForm.dealAmount}
                  type="number"
                  onChange={(value) =>
                    setInfoForm((form) => ({ ...form, dealAmount: value }))
                  }
                />
                <label className="block rounded-xl bg-slate-50 px-3 py-2.5">
                  <span className="mb-1.5 flex items-center gap-2 text-xs font-medium text-slate-500">
                    <span className="[&_svg]:h-4 [&_svg]:w-4">
                      <Calendar />
                    </span>
                    Rappel
                  </span>
                  <span className="flex gap-1">
                    <input
                      type="date"
                      aria-label="Date de relance"
                      value={infoForm.reminderDate}
                      onChange={(event) =>
                        setInfoForm((form) => ({
                          ...form,
                          reminderDate: event.target.value,
                          reminderTime: event.target.value ? form.reminderTime : "",
                        }))
                      }
                      className="h-8 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-sm font-semibold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    />
                    <input
                      type="time"
                      aria-label="Heure de relance"
                      value={infoForm.reminderTime}
                      onChange={(event) =>
                        setInfoForm((form) => ({
                          ...form,
                          reminderTime: event.target.value,
                        }))
                      }
                      className="h-8 w-[6.25rem] shrink-0 rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    />
                  </span>
                </label>
              </div>
              <InfoField
                label="Prochaine action"
                value={infoForm.nextAction}
                onChange={(value) =>
                  setInfoForm((form) => ({ ...form, nextAction: value }))
                }
              />
              <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2.5">
                <span className="flex items-center gap-2 text-xs font-medium text-slate-500">
                  <span className="[&_svg]:h-4 [&_svg]:w-4">
                    <Calendar />
                  </span>
                  Créé
                </span>
                <span className="text-right text-sm font-semibold text-slate-800">
                  {lead.createdAt}
                </span>
              </div>
              {infoError ? (
                <p className="rounded-xl border border-rose-100 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">
                  {infoError}
                </p>
              ) : null}
              <Button
                type="button"
                className="w-full"
                disabled={infoSaving}
                onClick={() => {
                  void saveLeadInfo();
                }}
              >
                {infoSaving ? "Enregistrement..." : "Enregistrer les infos"}
              </Button>
            </form>
          )}

          {activeTab === "history" && (
            <div className="space-y-3">
            {whatsAppMessages !== undefined ? (
              <WhatsAppHistory messages={whatsAppMessages} />
            ) : null}
            {lead.activityLog.map((activity) => (
              <TimelineItem
                key={activity.id}
                date={activity.date}
                author={activity.author}
                title={activity.text}
              />
            ))}
            </div>
          )}

          {activeTab === "ai" && (
            <div className="space-y-3">
            <div className="rounded-xl border border-blue-100 bg-blue-50 p-4">
              <div className="mb-2 flex items-center gap-2 font-semibold text-blue-900">
                <Sparkles className="h-4 w-4" />
                Seya recommande
              </div>
              <p className="text-sm leading-6 text-blue-800">
                Priorité moyenne. Envoyer un message WhatsApp personnalisé avec
                les disponibilités et proposer un acompte pour bloquer le
                rendez-vous.
              </p>
            </div>
            </div>
          )}
        </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ActionButton({
  label,
  icon,
  className,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  className: string;
  onClick?: () => void;
}) {
  return (
    <Button
      variant="outline"
      onClick={onClick}
      className={`h-12 min-w-0 flex-col gap-1 px-1.5 text-[11px] font-semibold ${className}`}
    >
      {icon}
      {label}
    </Button>
  );
}

function MoreAction({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-lg px-3 py-2 text-left text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950"
    >
      {label}
    </button>
  );
}

function LeadTabButton({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`h-10 min-w-0 rounded-xl border px-2 text-sm font-semibold transition-colors ${
        active
          ? "border-blue-100 bg-blue-50 text-blue-700 shadow-sm"
          : "border-transparent text-slate-500 hover:bg-slate-50 hover:text-slate-900"
      }`}
    >
      <span className="block truncate">{children}</span>
    </button>
  );
}

function birthdayGiftHint(isoDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return "Pour le cadeau d'anniversaire";
  }

  const [, monthText, dayText] = isoDate.split("-");
  const month = Number(monthText);
  const day = Number(dayText);
  const now = new Date();
  const todayMonth = now.getMonth() + 1;
  const todayDay = now.getDate();
  const label = `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}`;

  if (month === todayMonth && day === todayDay) {
    return `Cadeau d'anniversaire aujourd'hui — ${label}`;
  }

  const startToday = new Date(now.getFullYear(), todayMonth - 1, todayDay);
  let nextBirthday = new Date(now.getFullYear(), month - 1, day);

  if (nextBirthday < startToday) {
    nextBirthday = new Date(now.getFullYear() + 1, month - 1, day);
  }

  const daysUntil = Math.round(
    (nextBirthday.getTime() - startToday.getTime()) / 86_400_000,
  );

  if (daysUntil > 0 && daysUntil <= 7) {
    return `Préparer le cadeau — dans ${daysUntil} jour${daysUntil > 1 ? "s" : ""}`;
  }

  if (month === todayMonth) {
    return `Anniversaire ce mois-ci, le ${label}`;
  }

  return `Anniversaire le ${label} — pour le cadeau`;
}

function InfoField({
  icon,
  label,
  value,
  type = "text",
  list,
  onChange,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
  type?: string;
  list?: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block rounded-xl bg-slate-50 px-3 py-2.5">
      <span className="mb-1.5 flex items-center gap-2 text-xs font-medium text-slate-500">
        {icon ? <span className="[&_svg]:h-4 [&_svg]:w-4">{icon}</span> : null}
        {label}
      </span>
      <input
        type={type}
        list={list}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm font-semibold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
      />
    </label>
  );
}

function InfoSelect({
  icon,
  label,
  value,
  options,
  onChange,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="block rounded-xl bg-slate-50 px-3 py-2.5">
      <span className="mb-1.5 flex items-center gap-2 text-xs font-medium text-slate-500">
        {icon ? <span className="[&_svg]:h-4 [&_svg]:w-4">{icon}</span> : null}
        {label}
      </span>
      <AdaptiveSelect
        ariaLabel={label}
        value={value}
        options={options}
        onChange={onChange}
        className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm font-semibold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
      />
    </label>
  );
}

function CommentCard({
  author,
  date,
  text,
  highlight = false,
  onDelete,
}: {
  author: string;
  date: string;
  text: string;
  highlight?: boolean;
  onDelete?: () => void;
}) {
  return (
    <article
      className={`rounded-xl border p-4 ${
        highlight ? "border-blue-100 bg-blue-50" : "border-slate-200 bg-white"
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
            {author[0]}
          </div>
          <div>
            <p className="text-sm font-semibold text-slate-900">{author}</p>
            <p className="text-xs text-slate-400">{date}</p>
          </div>
        </div>
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="rounded-md p-1 text-slate-300 transition-colors hover:bg-red-50 hover:text-red-500"
            aria-label="Supprimer le commentaire"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
      </div>

      <p className="text-sm leading-6 text-slate-600">{text}</p>
    </article>
  );
}

const whatsAppDeliveryLabels: Record<LeadWhatsAppMessage["delivery"], string> = {
  sent: "Envoyé",
  failed: "Échec d'envoi",
  pending: "En attente d'envoi",
  received: "Reçu",
};

const whatsAppDeliveryClasses: Record<LeadWhatsAppMessage["delivery"], string> = {
  sent: "bg-emerald-100 text-emerald-700",
  failed: "bg-rose-100 text-rose-700",
  pending: "bg-amber-100 text-amber-700",
  received: "bg-slate-200 text-slate-700",
};

function WhatsAppHistory({
  messages,
}: {
  messages: LeadWhatsAppMessage[] | "loading" | "error";
}) {
  return (
    <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3">
      <p className="mb-2 flex items-center gap-2 text-xs font-black uppercase text-emerald-800">
        <MessageCircle className="h-4 w-4" />
        Messages WhatsApp
      </p>
      {messages === "loading" ? (
        <p className="text-sm font-semibold text-slate-500">Chargement…</p>
      ) : messages === "error" ? (
        <p className="text-sm font-semibold text-rose-600">
          Messages WhatsApp indisponibles pour le moment.
        </p>
      ) : messages.length === 0 ? (
        <p className="text-sm font-semibold text-slate-500">Aucun message WhatsApp.</p>
      ) : (
        <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
          {messages.map((message) => (
            <div
              key={message.id}
              className={`rounded-lg p-2.5 ${
                message.from === "prospect" ? "bg-white" : "bg-emerald-100/60"
              }`}
            >
              <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-500">
                <span>
                  {message.from === "seya"
                    ? "Seya"
                    : message.from === "equipe"
                      ? "Équipe"
                      : "Prospect"}
                </span>
                <span>{formatWhatsAppDate(message.at)}</span>
                <span
                  className={`rounded-full px-2 py-0.5 ${whatsAppDeliveryClasses[message.delivery]}`}
                >
                  {whatsAppDeliveryLabels[message.delivery]}
                </span>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm font-medium text-slate-700">
                {message.text}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ProspectQuote({
  leadId,
  treatment,
  amount,
}: {
  leadId: string;
  treatment: string;
  amount: number;
}) {
  const storageKey = `bookea-seya-v2-quote:${leadId}`;
  const [draft, setDraft] = useState({
    care: treatment || "",
    amount: amount ? String(amount) : "",
    sessions: "",
    date: "",
    payment: "",
    comment: "",
  });
  useEffect(() => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(storageKey) || "null") as typeof draft | null;
      if (stored) {
        setDraft(stored);
        return;
      }
    } catch {
      // Le formulaire repart des informations déjà visibles sur la fiche.
    }
    setDraft({
      care: treatment || "",
      amount: amount ? String(amount) : "",
      sessions: "",
      date: "",
      payment: "",
      comment: "",
    });
  }, [storageKey, treatment, amount]);

  function update(partial: Partial<typeof draft>) {
    setDraft((current) => {
      const next = { ...current, ...partial };
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // La fiche reste affichée si le navigateur bloque le stockage.
      }
      return next;
    });
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-sm font-semibold text-slate-800">Fiche devis</p>
      <p className="text-xs font-medium leading-5 text-slate-500">
        Soin, montant, séances, date, facilités de paiement et commentaire de la praticienne. Cette fiche reste associée à ce prospect dans l&apos;onglet. Seya V2 n&apos;écrit pas le devis dans la base de production.
      </p>
      <label className="grid gap-1 text-xs font-semibold text-slate-500">
        Soin proposé
        <input value={draft.care} onChange={(event) => update({ care: event.target.value })} className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800" />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-semibold text-slate-500">
          Montant
          <input value={draft.amount} onChange={(event) => update({ amount: event.target.value })} className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800" />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-slate-500">
          Nombre de séances
          <input value={draft.sessions} onChange={(event) => update({ sessions: event.target.value })} className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800" />
        </label>
      </div>
      <label className="grid gap-1 text-xs font-semibold text-slate-500">
        Date
        <input type="date" value={draft.date} onChange={(event) => update({ date: event.target.value })} className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800" />
      </label>
      <label className="grid gap-1 text-xs font-semibold text-slate-500">
        Facilités de paiement
        <textarea value={draft.payment} onChange={(event) => update({ payment: event.target.value })} rows={2} className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800" />
      </label>
      <label className="grid gap-1 text-xs font-semibold text-slate-500">
        Commentaire de la praticienne
        <textarea value={draft.comment} onChange={(event) => update({ comment: event.target.value })} rows={3} className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800" />
      </label>
    </div>
  );
}

function TimelineItem({
  date,
  author,
  title,
}: {
  date: string;
  author?: string;
  title: string;
}) {
  return (
    <div className="grid gap-1 rounded-xl bg-slate-50 p-3 min-[1500px]:grid-cols-[92px_minmax(0,1fr)] min-[1500px]:gap-3">
      <span className="text-xs font-semibold leading-5 text-slate-400">
        {date}
      </span>
      <div className="min-w-0">
        {author ? (
          <p className="text-xs font-semibold text-slate-500">{author}</p>
        ) : null}
        <p className="break-words text-sm font-medium leading-6 text-slate-700">
          {title}
        </p>
      </div>
    </div>
  );
}
