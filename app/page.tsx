import type { Metadata } from "next";
import { PublicBookingPage } from "@/components/public/public-booking-page";

export const metadata: Metadata = {
  title: "Trouvez un soin, réservez, brillez",
  description:
    "Cherchez une prestation, comparez les prix et bloquez votre rendez-vous esthétique en quelques secondes avec Bookea.",
};

export default function Home() {
  return <PublicBookingPage />;
}
