import { describe, expect, it } from "vitest";
import {
  createTimerReminderSchedule,
  evaluateTimerReminder,
  TIMER_REMINDER_INITIAL_DELAY_MS,
  TIMER_REMINDER_REPEAT_INTERVAL_MS,
} from "../shared/timerReminder";

describe("project timer reminder schedule", () => {
  it("waits 15 minutes after the app loads before the first reminder", () => {
    const schedule = createTimerReminderSchedule(1_000);
    expect(schedule.nextReminderAt).toBe(1_000 + 15 * 60 * 1000);
    expect(schedule.timerStarted).toBe(false);

    const beforeDue = evaluateTimerReminder(schedule, schedule.nextReminderAt - 1, false);
    expect(beforeDue.shouldNotify).toBe(false);
    expect(beforeDue.schedule).toBe(schedule);
  });

  it("repeats every 15 minutes while no timer has started", () => {
    const loadedAt = 10_000;
    const first = createTimerReminderSchedule(loadedAt);
    const firstReminder = evaluateTimerReminder(first, loadedAt + TIMER_REMINDER_INITIAL_DELAY_MS, false);
    expect(firstReminder.shouldNotify).toBe(true);
    expect(firstReminder.schedule.nextReminderAt).toBe(loadedAt + 30 * 60 * 1000);

    const secondReminder = evaluateTimerReminder(
      firstReminder.schedule,
      loadedAt + TIMER_REMINDER_INITIAL_DELAY_MS + TIMER_REMINDER_REPEAT_INTERVAL_MS,
      false,
    );
    expect(secondReminder.shouldNotify).toBe(true);
    expect(secondReminder.schedule.nextReminderAt).toBe(loadedAt + 45 * 60 * 1000);
  });

  it("waits another 15 minutes after a delayed or backgrounded reminder", () => {
    const loadedAt = 0;
    const first = createTimerReminderSchedule(loadedAt);
    const delayed = evaluateTimerReminder(first, 52 * 60 * 1000, false);
    expect(delayed.shouldNotify).toBe(true);
    expect(delayed.schedule.nextReminderAt).toBe(67 * 60 * 1000);
    expect(evaluateTimerReminder(delayed.schedule, 60 * 60 * 1000, false).shouldNotify).toBe(false);
  });

  it("suppresses reminders if a timer is running at the due time", () => {
    const schedule = createTimerReminderSchedule(0);
    const withTimer = evaluateTimerReminder(schedule, TIMER_REMINDER_INITIAL_DELAY_MS, true);
    expect(withTimer.shouldNotify).toBe(false);
    expect(withTimer.schedule.timerStarted).toBe(true);
  });

  it("keeps reminders stopped after a timer has started and is later stopped", () => {
    const started = evaluateTimerReminder(createTimerReminderSchedule(0), 60_000, true).schedule;
    const stoppedLater = evaluateTimerReminder(started, 3 * 60 * 60 * 1000, false);
    expect(stoppedLater.shouldNotify).toBe(false);
    expect(stoppedLater.schedule.timerStarted).toBe(true);
  });
});
