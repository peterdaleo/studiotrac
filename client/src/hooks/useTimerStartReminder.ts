import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import {
  createTimerReminderSchedule,
  evaluateTimerReminder,
  TIMER_REMINDER_ACTIVE_TIMER_POLL_MS,
  TIMER_REMINDER_ERROR_RETRY_MS,
  type TimerReminderSchedule,
} from "@shared/timerReminder";

type Principal = { id: number } | null | undefined;

type SessionSchedule = {
  userId: number | null;
  schedule: TimerReminderSchedule;
};

/**
 * Remind the signed-in user to start a project timer after 15 minutes in the
 * app, then every 15 minutes until any timer starts. Reminders are in-app only.
 */
export function useTimerStartReminder(user: Principal, navigate: (path: string) => void) {
  const userId = user?.id ?? null;
  const [scheduleRevision, setScheduleRevision] = useState(0);
  const sessionRef = useRef<SessionSchedule>({
    userId,
    schedule: createTimerReminderSchedule(Date.now()),
  });

  if (sessionRef.current.userId !== userId) {
    sessionRef.current = {
      userId,
      schedule: createTimerReminderSchedule(Date.now()),
    };
  }

  const activeTimer = trpc.timeEntries.activeTimer.useQuery(undefined, {
    enabled: userId !== null,
    refetchInterval: TIMER_REMINDER_ACTIVE_TIMER_POLL_MS,
    refetchOnWindowFocus: true,
  });
  const activeTimerRef = useRef(activeTimer);
  activeTimerRef.current = activeTimer;

  // If a timer is already running on initial load or starts during this app
  // session, remember that fact so stopping it later does not restart reminders.
  useEffect(() => {
    // An idle query must not advance the schedule: it could be the first
    // successful response after a deadline, when a reminder is still due.
    // Ignore cached timer data belonging to a previous signed-in user.
    if (userId === null || !activeTimer.isSuccess || activeTimer.data?.userId !== userId) return;
    const session = sessionRef.current;
    const result = evaluateTimerReminder(session.schedule, Date.now(), true);
    if (result.schedule !== session.schedule) {
      session.schedule = result.schedule;
      setScheduleRevision((revision) => revision + 1);
    }
  }, [activeTimer.data, activeTimer.isSuccess, userId]);

  useEffect(() => {
    if (userId === null || !activeTimer.isSuccess) return;

    const session = sessionRef.current;
    if (session.schedule.timerStarted) return;

    let dueTimeout: ReturnType<typeof setTimeout> | undefined;
    let retryTimeout: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    let disposed = false;
    const isHidden = () => document.visibilityState === "hidden";

    const clearScheduledChecks = () => {
      if (dueTimeout) clearTimeout(dueTimeout);
      if (retryTimeout) clearTimeout(retryTimeout);
      dueTimeout = undefined;
      retryTimeout = undefined;
    };

    const armNextReminder = () => {
      if (dueTimeout) clearTimeout(dueTimeout);
      if (disposed || session.schedule.timerStarted) return;
      dueTimeout = setTimeout(() => void checkForReminder(), Math.max(0, session.schedule.nextReminderAt - Date.now()));
    };

    const retryAfterQueryError = () => {
      if (disposed) return;
      if (retryTimeout) clearTimeout(retryTimeout);
      retryTimeout = setTimeout(() => void checkForReminder(), TIMER_REMINDER_ERROR_RETRY_MS);
    };

    const checkForReminder = async () => {
      // A toast shown in a background tab can disappear before anyone sees it.
      // Catch up when the tab becomes visible instead.
      if (disposed || checking || session.schedule.timerStarted || isHidden()) return;
      if (Date.now() < session.schedule.nextReminderAt) {
        armNextReminder();
        return;
      }

      checking = true;
      try {
        // Confirm against the server at the due time so a newly-started timer
        // cannot trigger a stale reminder.
        const result = await activeTimerRef.current.refetch();
        if (disposed || sessionRef.current !== session || isHidden()) return;
        if (!result.isSuccess) {
          retryAfterQueryError();
          return;
        }
        if (result.data != null && result.data.userId !== userId) {
          retryAfterQueryError();
          return;
        }

        const evaluated = evaluateTimerReminder(session.schedule, Date.now(), result.data?.userId === userId);
        session.schedule = evaluated.schedule;
        if (session.schedule.timerStarted) {
          clearScheduledChecks();
          setScheduleRevision((revision) => revision + 1);
          return;
        }

        if (evaluated.shouldNotify) {
          toast.warning("Start a project timer", {
            id: `timer-start-reminder:${userId}:${session.schedule.nextReminderAt}`,
            description: "No project timer is running. Choose a project in Time Tracking to start one.",
            duration: 10000,
            action: {
              label: "Open Time Tracking",
              onClick: () => navigate("/time"),
            },
          });
          setScheduleRevision((revision) => revision + 1);
        }
        armNextReminder();
      } catch {
        if (!disposed && sessionRef.current === session) retryAfterQueryError();
      } finally {
        checking = false;
      }
    };

    armNextReminder();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && Date.now() >= session.schedule.nextReminderAt) {
        void checkForReminder();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      clearScheduledChecks();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeTimer.isSuccess, navigate, scheduleRevision, userId]);
}
