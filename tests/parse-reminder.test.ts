import { describe, it } from "node:test";
import assert from "node:assert/strict";

const parseReminderModulePath = "../app/parse-reminder.ts";
const { parseReminder } = (await import(
  parseReminderModulePath
)) as typeof import("../app/parse-reminder");

// Fixed reference time: Monday, May 4, 2026 at 10:00:00 AM local time
const NOW = new Date(2026, 4, 4, 10, 0, 0);

// helper to make local timestamps
function localMs(
  year: number,
  monthZeroBased: number,
  day: number,
  hour: number,
  minute = 0,
): number {
  return new Date(year, monthZeroBased, day, hour, minute, 0, 0).getTime();
}

// reminder parser tests
describe("parseReminder", () => {
  describe("landing examples", () => {
    it("parses 'Remind me Friday at 4 PM to send the draft'", () => {
      const res = parseReminder("Remind me Friday at 4 PM to send the draft", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "send the draft",
        remindAt: localMs(2026, 4, 8, 16, 0),
      });
    });

    it("parses 'Remind me in 20 minutes to study'", () => {
      const res = parseReminder("Remind me in 20 minutes to study", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "study",
        remindAt: localMs(2026, 4, 4, 10, 20),
      });
    });

    it("parses 'Remind me to call Mom tomorrow at 9 AM'", () => {
      const res = parseReminder("Remind me to call Mom tomorrow at 9 AM", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "call Mom",
        remindAt: localMs(2026, 4, 5, 9, 0),
      });
    });
  });

  describe("relative offsets", () => {
    it("parses space-separated compact compound duration 'in 1h 30m'", () => {
      const res = parseReminder("stretch in 1h 30m", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "stretch",
        remindAt: localMs(2026, 4, 4, 11, 30),
      });
    });

    it("parses space-separated word compound duration 'in 1 hour 30 minutes'", () => {
      const res = parseReminder("stretch in 1 hour 30 minutes", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "stretch",
        remindAt: localMs(2026, 4, 4, 11, 30),
      });
    });

    it("parses 'in half an hour'", () => {
      const res = parseReminder("take a break in half an hour", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "take a break",
        remindAt: localMs(2026, 4, 4, 10, 30),
      });
    });

    it("parses 'in a quarter hour'", () => {
      const res = parseReminder("check oven in a quarter hour", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "check oven",
        remindAt: localMs(2026, 4, 4, 10, 15),
      });
    });

    it("parses '2 hours from now'", () => {
      const res = parseReminder("join standup 2 hours from now", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "join standup",
        remindAt: localMs(2026, 4, 4, 12, 0),
      });
    });

    it("parses 'in 3 days at 6pm'", () => {
      const res = parseReminder("pay rent in 3 days at 6pm", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "pay rent",
        remindAt: localMs(2026, 4, 7, 18, 0),
      });
    });
  });

  describe("clock time edge cases", () => {
    it("parses 'quarter to 12 pm' as 11:45 AM", () => {
      const res = parseReminder("call Alex quarter to 12 pm", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "call Alex",
        remindAt: localMs(2026, 4, 4, 11, 45),
      });
    });

    it("parses 'quarter to 12 am' as 11:45 PM", () => {
      const res = parseReminder("call Alex quarter to 12 am", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "call Alex",
        remindAt: localMs(2026, 4, 4, 23, 45),
      });
    });

    it("parses 'quarter to 1 pm' as 12:45 PM", () => {
      const res = parseReminder("call Alex quarter to 1 pm", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "call Alex",
        remindAt: localMs(2026, 4, 4, 12, 45),
      });
    });

    it("parses 24-hour time '17:30'", () => {
      const res = parseReminder("wrap up at 17:30", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "wrap up",
        remindAt: localMs(2026, 4, 4, 17, 30),
      });
    });

    it("parses 'noon'", () => {
      const res = parseReminder("submit form at noon", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "submit form",
        remindAt: localMs(2026, 4, 4, 12, 0),
      });
    });

    it("parses 'midnight' as 12:00 AM next day", () => {
      const res = parseReminder("deploy patch at midnight", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "deploy patch",
        remindAt: localMs(2026, 4, 5, 0, 0),
      });
    });

    it("parses 'eod' as 5:00 PM", () => {
      const res = parseReminder("send summary eod", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "send summary",
        remindAt: localMs(2026, 4, 4, 17, 0),
      });
    });

    it("parses 'tomorrow at lunchtime' as tomorrow at 12:00 PM", () => {
      const res = parseReminder("call Alex tomorrow at lunchtime", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "call Alex",
        remindAt: localMs(2026, 4, 5, 12, 0),
      });
    });

    it("preserves 'eat lunch' in 'eat lunch at 1pm'", () => {
      const res = parseReminder("eat lunch at 1pm", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "eat lunch",
        remindAt: localMs(2026, 4, 4, 13, 0),
      });
    });
  });

  describe("dates and fractions", () => {
    it("parses 'nov 12 at 3pm'", () => {
      const res = parseReminder("renew passport nov 12 at 3pm", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "renew passport",
        remindAt: localMs(2026, 10, 12, 15, 0),
      });
    });

    it("parses ISO date '2026-05-15 at 10am'", () => {
      const res = parseReminder("dentist appointment 2026-05-15 at 10am", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "dentist appointment",
        remindAt: localMs(2026, 4, 15, 10, 0),
      });
    });

    it("parses ordinal day 'the 15th at 9am'", () => {
      const res = parseReminder("pay invoice the 15th at 9am", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "pay invoice",
        remindAt: localMs(2026, 4, 15, 9, 0),
      });
    });

    it("does not misparse measurement fraction in 'buy 1/2 gallon of milk tomorrow at 5pm'", () => {
      const res = parseReminder("buy 1/2 gallon of milk tomorrow at 5pm", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "buy 1/2 gallon of milk",
        remindAt: localMs(2026, 4, 5, 17, 0),
      });
    });
  });

  describe("cleanBody preservation", () => {
    it("preserves phrasal verb particle 'on' in 'Remind me to turn the light on at 8pm'", () => {
      const res = parseReminder("Remind me to turn the light on at 8pm", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "turn the light on",
        remindAt: localMs(2026, 4, 4, 20, 0),
      });
    });

    it("preserves phrasal verb particle 'in' in 'Remind me to check in tomorrow at 9am'", () => {
      const res = parseReminder("Remind me to check in tomorrow at 9am", NOW);
      assert.deepEqual(res, {
        ok: true,
        body: "check in",
        remindAt: localMs(2026, 4, 5, 9, 0),
      });
    });
  });

  describe("error cases", () => {
    it("rejects empty or whitespace-only input", () => {
      const empty = parseReminder("", NOW);
      assert.equal(empty.ok, false);
      const spaces = parseReminder("   ", NOW);
      assert.equal(spaces.ok, false);
    });

    it("rejects input with no time", () => {
      const res = parseReminder("buy groceries", NOW);
      assert.equal(res.ok, false);
    });

    it("rejects past time ('today at 9am' when now is 10am)", () => {
      const res = parseReminder("call mom today at 9am", NOW);
      assert.equal(res.ok, false);
    });

    it("rejects missing task ('tomorrow at 5pm')", () => {
      const res = parseReminder("tomorrow at 5pm", NOW);
      assert.equal(res.ok, false);
    });

    it("rejects invalid date ('Feb 30 at 5pm')", () => {
      const res = parseReminder("call mom Feb 30 at 5pm", NOW);
      assert.equal(res.ok, false);
    });

    it("rejects invalid time ('at 25:00')", () => {
      const res = parseReminder("call mom at 25:00", NOW);
      assert.equal(res.ok, false);
    });

    it("rejects descriptions longer than 320 characters", () => {
      const longTask = "a".repeat(321);
      const res = parseReminder(`${longTask} tomorrow at 5pm`, NOW);
      assert.equal(res.ok, false);
    });
  });
});
