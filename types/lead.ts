export type LeadStatus =
  | "Nouveau"
  | "Apl en abs"
  | "Appel 1"
  | "Appel 2"
  | "Appel 3"
  | "Appel 4"
  | "Appel 5"
  | "Appel 6"
  | "Appel 7"
  | "Appel 8"
  | "Appel 9"
  | "Appel 10"
  | "Appel 11"
  | "Appel 12"
  | "Appel 12+"
  | "Appel fixe"
  | "Pas intéressé"
  | "Reviendra vers nous"
  | "En réflexion"
  | "Discussion avec le centre"
  | "Prospect froid"
  | "Demande de renseignement"
  | "À relancer"
  | "RDV pris"
  | "RDV confirmé"
  | "No show"
  | "Annulation"
  | "Client converti"
  | "Création de compte"
  | "Acompte envoyé"
  | "Acompte reçu"
  | "Acompte en attente"
  | "Devis"
  | "Vendu"
  | "Prospect perdu"
  | "Intraitable"
  | "Numéro invalide"
  | "Doublon"
  | "Hors zone"
  | "Contre-indications"
  | "Message WhatsApp envoyé"
  | "SMS envoyé"
  | "Message vocal envoyé"
  | "Msg vocal laissé + SMS envoyé"
  | "Mail envoyé"
  | "Mail/SMS Injoignable"
  | "Message vocal"
  | "Pour Gaillard"
  | "Pour Sallanches";

export interface Lead {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  birthDate?: string;
  gender?: string;
  address?: string;
  postalCode?: string;
  city?: string;
  treatment: string;
  source: string;
  importTool?: string;
  imported?: boolean;
  importCandidate?: string;
  campaign: string;
  status: LeadStatus;
  dealAmount: number;
  commercial: string;
  createdAt: string;
  createdAtIso?: string;
  createdDate: string;
  lastActivityAt?: string;
  updatedDate?: string;
  nextAction: string;
  reminderDate?: string;
  /** Heure de relance (HH:mm), à côté de reminderDate. */
  reminderTime?: string;
  /** Date du rendez-vous saisie dans le CRM (YYYY-MM-DD). Vide = effacée. Absent = non saisie. */
  visitDate?: string;
  /** Heure du rendez-vous saisie dans le CRM (HH:mm). */
  visitTime?: string;
  centerId?: string;
  centerName?: string;
  /** Suivi acomptes : date/heure ISO des 4 relances (même fiche CRM). */
  depositReminders?: {
    1?: string;
    2?: string;
    3?: string;
    4?: string;
  };
  /** Commentaire associé à chaque date de relance acompte. */
  depositReminderNotes?: {
    1?: string;
    2?: string;
    3?: string;
    4?: string;
  };
  /** Passé par « Acompte envoyé » : reste visible dans Gestion des acomptes. */
  depositTracked?: boolean;
  latestComment?: string;
  /** Consentement d'être appelé, remonté de SaveMyLeads ou Systeme.io. */
  callConsent?: "oui" | "non";
  activityLog: LeadActivity[];
  appointments?: LeadAppointment[];
}

export type LeadAppointmentOutcome = "Devis" | "Vendu" | "Annulation" | "PVPP";

export interface LeadAppointment {
  id: string;
  bookedOn: string;
  date: string;
  /** Heure de début agenda, HH:mm. */
  start?: string;
  duration?: number;
  outcome?: LeadAppointmentOutcome;
}

export interface LeadActivity {
  id: string;
  author: string;
  date: string;
  text: string;
  type: "comment" | "status" | "system";
  kind?: "quote";
  occurredAt?: string;
}
