"use client";

import { FormEvent, useEffect, useState } from "react";

import { ModuleGate } from "@/components/dashboard/module-gate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useCenterActivity } from "@/hooks/use-center-activity";
import {
  ACTIVITY_PROFILES,
  type ActivityProfile,
} from "@/lib/activity-profile";
import { saveCenterActivity } from "@/lib/activity-profile-store";
import { getActiveCenterContext } from "@/lib/center-access";
import { loadHairSettings, saveHairSettings } from "@/lib/hair-settings";

const PROFILE_LABELS: Record<ActivityProfile, string> = {
  esthetique: "Esthétique",
  coiffure: "Coiffure",
  mixte: "Esthétique et coiffure",
};

function ParametresCoiffureContent() {
  const { activity } = useCenterActivity();
  const [profile, setProfile] = useState<ActivityProfile>(activity.activityProfile);
  const [aestheticEnabled, setAestheticEnabled] = useState(activity.aestheticModuleEnabled);
  const [hairEnabled, setHairEnabled] = useState(activity.hairModuleEnabled);
  const [allowPoseOverlap, setAllowPoseOverlap] = useState(false);
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setProfile(activity.activityProfile);
    setAestheticEnabled(activity.aestheticModuleEnabled);
    setHairEnabled(activity.hairModuleEnabled);
  }, [activity]);

  useEffect(() => {
    void loadHairSettings()
      .then((settings) => {
        setAllowPoseOverlap(settings.allowPoseOverlap);
        setNotes(settings.notes);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Réglages indisponibles.");
      });
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      const context = await getActiveCenterContext();
      await saveCenterActivity({
        centerId: context.centerId,
        activityProfile: profile,
        aestheticModuleEnabled: aestheticEnabled,
        hairModuleEnabled: hairEnabled,
      });
      if (hairEnabled) {
        await saveHairSettings({
          centerId: context.centerId,
          allowPoseOverlap,
          notes,
        });
      }
      window.dispatchEvent(new CustomEvent("bookea-active-center-changed"));
      setMessage("Réglages enregistrés pour cet établissement uniquement.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Enregistrement impossible.");
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 lg:p-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Réglages coiffure</h1>
        <p className="mt-1 text-sm text-slate-600">
          Type d’activité, interrupteurs de modules et réglages salon. Les fiches
          esthétiques ne sont pas modifiées.
        </p>
      </div>

      <Card>
        <CardContent className="p-4">
          <form className="grid gap-4" onSubmit={(event) => void onSubmit(event)}>
            <label className="text-sm">
              Type d’activité
              <select
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
                value={profile}
                onChange={(event) => setProfile(event.target.value as ActivityProfile)}
              >
                {ACTIVITY_PROFILES.map((value) => (
                  <option key={value} value={value}>
                    {PROFILE_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={aestheticEnabled}
                onChange={(event) => setAestheticEnabled(event.target.checked)}
              />
              Module esthétique
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={hairEnabled}
                onChange={(event) => setHairEnabled(event.target.checked)}
              />
              Module coiffure
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={allowPoseOverlap}
                onChange={(event) => setAllowPoseOverlap(event.target.checked)}
              />
              Autoriser un chevauchement pendant le temps de pose
            </label>
            <label className="text-sm">
              Notes salon
              <textarea
                className="mt-1 min-h-24 w-full rounded-lg border border-slate-200 px-3 py-2"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </label>
            <Button type="submit">Enregistrer</Button>
          </form>
          {message ? <p className="mt-3 text-sm text-emerald-700">{message}</p> : null}
          {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
        </CardContent>
      </Card>
    </div>
  );
}

export default function ParametresCoiffurePage() {
  return (
    <ModuleGate module="coiffure">
      <ParametresCoiffureContent />
    </ModuleGate>
  );
}
