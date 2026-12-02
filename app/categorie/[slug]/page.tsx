import type { Metadata } from "next";
import { PublicBookingPage } from "@/components/public/public-booking-page";
import { marketplaceCategories } from "@/lib/marketplace-catalog";

export function generateStaticParams() {
  return marketplaceCategories().map((category) => ({ slug: category.slug }));
}

export const dynamicParams = false;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const category = marketplaceCategories().find((item) => item.slug === slug);
  return {
    title: category ? `${category.title} | Bookea` : "Catégorie | Bookea",
    description: category
      ? `Offres, prestations et créneaux ${category.title} sur Bookea.`
      : "Catégorie Bookea",
  };
}

export default function CategoryPage() {
  return <PublicBookingPage />;
}
