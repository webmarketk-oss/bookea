import type { Metadata } from "next";
import { PublicBookingPage } from "@/components/public/public-booking-page";

export const metadata: Metadata = {
  title: "Trouvez un soin, réservez, brillez",
  description:
    "Recherchez un centre, comparez les prestations et réservez votre rendez-vous esthétique avec Bookea.",
};

export default function ClientPage() {
  return <PublicBookingPage />;
}
