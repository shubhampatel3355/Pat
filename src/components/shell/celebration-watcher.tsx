"use client";

import { useState } from "react";
import { clearAchievementsAction, markAchievementsSeenAction } from "@/server/actions/todo";
import { AchievementsModal } from "../dashboard/achievements";
import { useAction } from "../ui/toast";
import { useLive } from "./live";

/**
 * Pops the celebration modal when the live feed reports achievements the user hasn't seen
 * (e.g. a deal moved to "Payment Collected"). Closing it marks them seen; "Clear all" also takes them off the
 * dashboard's Achievements list, for this user, until new ones are recorded.
 */
export function CelebrationWatcher() {
  const live = useLive();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const clear = useAction(clearAchievementsAction);
  const fresh = live.newAchievements.filter((a) => !dismissed.includes(a.id));
  if (!fresh.length) return null;
  const close = () => {
    setDismissed((d) => [...d, ...fresh.map((a) => a.id)]);
    void markAchievementsSeenAction({}).then(() => live.refresh());
  };
  const clearAll = () => {
    const until = fresh.reduce((a, f) => (f.at > a ? f.at : a), fresh[0]!.at);
    setDismissed((d) => [...d, ...fresh.map((a) => a.id)]);
    void clear.run({ until }).then(() => live.refresh());
  };
  return (
    <AchievementsModal
      headline={fresh.length === 1 ? fresh[0]!.title : `${fresh.length} new achievements`}
      sub={fresh.length === 1 ? (fresh[0]!.meta ?? "Well done!") : "The team is on a roll"}
      rows={fresh.map((a) => ({ id: a.id, icon: "trophy", title: a.title, meta: a.meta ?? "", value: a.value ?? "" }))}
      onClose={close}
      onClearAll={clearAll}
      clearing={clear.pending}
    />
  );
}
