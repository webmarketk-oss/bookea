import type { Metadata } from "next";
import { PublicBookingPage } from "@/components/public/public-booking-page";

export const metadata: Metadata = {
  title: "Fiche centre | Bookea",
  description: "Découvrez le centre et réservez un rendez-vous avec Bookea.",
};

export default function CentresIndexPage() {
  return <PublicBookingPage />;
}
