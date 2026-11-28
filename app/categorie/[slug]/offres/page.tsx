import type { Metadata } from "next";
import { PublicBooking } from "@/components/public/public-booking";
import { marketplaceCategories } from "@/lib/marketplace-catalog";

export function generateStaticParams() {
  return marketplaceCategories().map((category) => ({ slug: category.slug }));
}

export const dynamicParams = false;

export function generateMetadata(): Metadata {
  return {
    title: "Toutes les offres | Bookea",
    description: "Toutes les promotions actives de la catégorie.",
  };
}

export default function CategoryOffersPage() {
  return <PublicBooking />;
}
