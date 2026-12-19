export const TIMER_REMINDER_INITIAL_DELAY_MS = 15 * 60 * 1000;
export const TIMER_REMINDER_REPEAT_INTERVAL_MS = 15 * 60 * 1000;
export const TIMER_REMINDER_ACTIVE_TIMER_POLL_MS = 15 * 1000;
export const TIMER_REMINDER_ERROR_RETRY_MS = 30 * 1000;

export interface TimerReminderSchedule {
  nextReminderAt: number;
  timerStarted: boolean;
}

export function createTimerReminderSchedule(appLoadedAt: number): TimerReminderSchedule {
  return {
    nextReminderAt: appLoadedAt + TIMER_REMINDER_INITIAL_DELAY_MS,
    timerStarted: false,
  };
}

/**
 * Evaluate the reminder schedule against the latest server timer state.
 * A running timer permanently suppresses reminders for this app session,
 * even if it is stopped later. Missed intervals produce one reminder, not a burst.
 */
export function evaluateTimerReminder(
  schedule: TimerReminderSchedule,
  now: number,
  activeTimerRunning: boolean,
): { schedule: TimerReminderSchedule; shouldNotify: boolean } {
  if (schedule.timerStarted || activeTimerRunning) {
    return {
      schedule: schedule.timerStarted ? schedule : { ...schedule, timerStarted: true },
      shouldNotify: false,
    };
  }

  if (now < schedule.nextReminderAt) {
    return { schedule, shouldNotify: false };
  }

  const elapsedIntervals = Math.floor((now - schedule.nextReminderAt) / TIMER_REMINDER_REPEAT_INTERVAL_MS) + 1;
  return {
    schedule: {
      nextReminderAt: schedule.nextReminderAt + elapsedIntervals * TIMER_REMINDER_REPEAT_INTERVAL_MS,
      timerStarted: false,
    },
    shouldNotify: true,
  };
}
