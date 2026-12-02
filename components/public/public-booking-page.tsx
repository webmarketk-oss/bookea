import { Suspense } from "react";

import { PublicBooking } from "@/components/public/public-booking";

export function PublicBookingPage() {
  return (
    <Suspense fallback={null}>
      <PublicBooking />
    </Suspense>
  );
}
