"use client";

import { useEffect, useState } from "react";

import {
  DEFAULT_CENTER_ACTIVITY,
  type CenterActivity,
} from "@/lib/activity-profile";
import { loadCenterActivity } from "@/lib/activity-profile-store";
import { readActiveCenterId } from "@/lib/center-access";

export function useCenterActivity() {
  const [activity, setActivity] = useState<CenterActivity>({
    centerId: "",
    ...DEFAULT_CENTER_ACTIVITY,
  });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;

    async function refresh() {
      const centerId = readActiveCenterId() ?? "";
      try {
        const next = await loadCenterActivity(centerId || undefined);
        if (alive) {
          setActivity(next);
        }
      } catch {
        if (alive) {
          setActivity({
            centerId,
            ...DEFAULT_CENTER_ACTIVITY,
          });
        }
      } finally {
        if (alive) {
          setReady(true);
        }
      }
    }

    void refresh();
    window.addEventListener("bookea-active-center-changed", refresh);
    return () => {
      alive = false;
      window.removeEventListener("bookea-active-center-changed", refresh);
    };
  }, []);

  return { activity, ready };
}
