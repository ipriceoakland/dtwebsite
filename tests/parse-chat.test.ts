import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Node ESM requires explicit .ts extensions when running with --experimental-strip-types,
// while app/parse-chat.ts uses extensionless "./parse-reminder" for Next.js/tsconfig.
const resolveTsHook = `
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (
      err &&
      err.code === "ERR_MODULE_NOT_FOUND" &&
      specifier.startsWith(".") &&
      !specifier.endsWith(".ts")
    ) {
      return nextResolve(specifier + ".ts", context);
    }
    throw err;
  }
}
`;
register(`data:text/javascript,${encodeURIComponent(resolveTsHook)}`);

const parseChatModulePath = "../app/parse-chat.ts";
const { parseChatInput, formatCreatedReply, formatDeletedReply } =
  (await import(parseChatModulePath)) as typeof import("../app/parse-chat");

import type { ChatReminder } from "../app/parse-chat";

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

const timeFmt = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

// fake reminders list for tests
function sampleReminders(): ChatReminder[] {
  return [
    {
      id: 1,
      body: "call Mom",
      remindAt: localMs(2026, 4, 5, 9, 0), // Tue May 5, 9:00 AM
      status: "pending",
    },
    {
      id: 2,
      body: "dentist appointment",
      remindAt: localMs(2026, 4, 6, 14, 0), // Wed May 6, 2:00 PM
      status: "pending",
    },
    {
      id: 3,
      body: "study",
      remindAt: localMs(2026, 4, 4, 16, 0), // Mon May 4, 4:00 PM
      status: "pending",
    },
    {
      id: 4,
      body: "send the draft",
      remindAt: localMs(2026, 4, 8, 16, 0), // Fri May 8, 4:00 PM
      status: "pending",
    },
    {
      id: 5,
      body: "morning standup",
      remindAt: localMs(2026, 4, 4, 8, 30), // Mon May 4, 8:30 AM (past)
      status: "sent",
    },
  ];
}

// chat command parser tests
describe("parseChatInput", () => {
  describe("create routing and false-delete protection", () => {
    it("routes explicit create with 'cancel' in the task body to create, not delete", () => {
      const reminders = sampleReminders();
      const action = parseChatInput(
        "Remind me to cancel my gym membership tomorrow at 5pm",
        { reminders, now: NOW },
      );
      assert.deepEqual(action, {
        kind: "create",
        body: "cancel my gym membership",
        remindAt: localMs(2026, 4, 5, 17, 0),
      });
    });

    it("falls back to parseReminder for plain natural-language create", () => {
      const action = parseChatInput("Buy milk tomorrow at 8am", {
        reminders: sampleReminders(),
        now: NOW,
      });
      assert.deepEqual(action, {
        kind: "create",
        body: "Buy milk",
        remindAt: localMs(2026, 4, 5, 8, 0),
      });
    });

    it("returns error reply when create input cannot be parsed", () => {
      const action = parseChatInput("just some random note", {
        reminders: sampleReminders(),
        now: NOW,
      });
      assert.equal(action.kind, "reply");
      assert.equal(action.tone, "error");
      assert.equal(action.clearPending, true);
    });
  });

  describe("single-match removal", () => {
    it("removes by name with 'cancel call mom'", () => {
      const reminders = sampleReminders();
      const action = parseChatInput("cancel call mom", { reminders, now: NOW });
      assert.deepEqual(action, {
        kind: "delete",
        reminder: reminders[0],
      });
    });

    it("removes by partial name with 'delete dentist'", () => {
      const reminders = sampleReminders();
      const action = parseChatInput("delete dentist", { reminders, now: NOW });
      assert.deepEqual(action, {
        kind: "delete",
        reminder: reminders[1],
      });
    });

    it("removes with 'mark study done'", () => {
      const reminders = sampleReminders();
      const action = parseChatInput("mark study done", { reminders, now: NOW });
      assert.deepEqual(action, {
        kind: "delete",
        reminder: reminders[2],
      });
    });

    it("removes by time when only one pending reminder matches 'remove my 4pm reminder'", () => {
      const reminders = sampleReminders().filter((r) => r.id !== 4); // only id:3 is at 4pm
      const action = parseChatInput("remove my 4pm reminder", { reminders, now: NOW });
      assert.deepEqual(action, {
        kind: "delete",
        reminder: reminders[2],
      });
    });

    it("removes by weekday with 'cancel Friday's reminder'", () => {
      const reminders = sampleReminders();
      const action = parseChatInput("cancel Friday's reminder", { reminders, now: NOW });
      assert.deepEqual(action, {
        kind: "delete",
        reminder: reminders[3],
      });
    });
  });

  describe("multi-match disambiguation flow", () => {
    const multiReminders: ChatReminder[] = [
      {
        id: 10,
        body: "call Mom",
        remindAt: localMs(2026, 4, 5, 9, 0),
        status: "pending",
      },
      {
        id: 11,
        body: "call Alex",
        remindAt: localMs(2026, 4, 6, 15, 0),
        status: "pending",
      },
    ];

    it("returns disambiguate action when multiple pending reminders match equally", () => {
      const action = parseChatInput("cancel call", {
        reminders: multiReminders,
        now: NOW,
      });
      assert.equal(action.kind, "disambiguate");
      assert.equal(action.pending.candidates.length, 2);
      assert.equal(action.pending.candidates[0].id, 10);
      assert.equal(action.pending.candidates[1].id, 11);
      assert.match(action.reply, /1\. call Mom/);
      assert.match(action.reply, /2\. call Alex/);
    });

    it("deletes candidate 2 when user replies '2'", () => {
      const first = parseChatInput("cancel call", {
        reminders: multiReminders,
        now: NOW,
      });
      assert.equal(first.kind, "disambiguate");

      const second = parseChatInput("2", {
        reminders: multiReminders,
        pendingChoice: first.pending,
        now: NOW,
      });
      assert.deepEqual(second, {
        kind: "delete",
        reminder: multiReminders[1],
      });
    });

    it("cancels disambiguation when user replies 'cancel'", () => {
      const first = parseChatInput("cancel call", {
        reminders: multiReminders,
        now: NOW,
      });
      assert.equal(first.kind, "disambiguate");

      const second = parseChatInput("cancel", {
        reminders: multiReminders,
        pendingChoice: first.pending,
        now: NOW,
      });
      assert.deepEqual(second, {
        kind: "reply",
        reply: "Okay, I didn’t remove anything.",
        clearPending: true,
      });
    });

    it("re-prompts with error tone and clearPending: false on out-of-range number '9'", () => {
      const first = parseChatInput("cancel call", {
        reminders: multiReminders,
        now: NOW,
      });
      assert.equal(first.kind, "disambiguate");

      const second = parseChatInput("9", {
        reminders: multiReminders,
        pendingChoice: first.pending,
        now: NOW,
      });
      assert.equal(second.kind, "reply");
      assert.equal(second.tone, "error");
      assert.equal(second.clearPending, false);
      assert.match(second.reply, /1 to 2/);
    });

    it("breaks out of disambiguation when user enters a new create command", () => {
      const first = parseChatInput("cancel call", {
        reminders: multiReminders,
        now: NOW,
      });
      assert.equal(first.kind, "disambiguate");

      const second = parseChatInput("Remind me tomorrow at 8am to stretch", {
        reminders: multiReminders,
        pendingChoice: first.pending,
        now: NOW,
      });
      assert.deepEqual(second, {
        kind: "create",
        body: "stretch",
        remindAt: localMs(2026, 4, 5, 8, 0),
      });
    });
  });

  describe("undo and lastReminderId", () => {
    it("deletes last reminder on 'undo' when lastReminderId is pending", () => {
      const reminders = sampleReminders();
      const action = parseChatInput("undo", {
        reminders,
        lastReminderId: 3,
        now: NOW,
      });
      assert.deepEqual(action, {
        kind: "delete",
        reminder: reminders[2],
      });
    });

    it("deletes last reminder on 'delete that' when lastReminderId is pending", () => {
      const reminders = sampleReminders();
      const action = parseChatInput("delete that", {
        reminders,
        lastReminderId: 1,
        now: NOW,
      });
      assert.deepEqual(action, {
        kind: "delete",
        reminder: reminders[0],
      });
    });

    it("replies cleanly when lastReminderId is missing", () => {
      const action = parseChatInput("undo", {
        reminders: sampleReminders(),
        lastReminderId: null,
        now: NOW,
      });
      assert.equal(action.kind, "reply");
      assert.equal(action.clearPending, true);
      assert.match(action.reply, /don’t have a recent reminder to undo/i);
    });

    it("explains when lastReminderId refers to an already-sent reminder", () => {
      const action = parseChatInput("delete that", {
        reminders: sampleReminders(),
        lastReminderId: 5,
        now: NOW,
      });
      assert.equal(action.kind, "reply");
      assert.equal(action.clearPending, true);
      assert.match(action.reply, /morning standup/);
      assert.match(action.reply, /already sent/i);
    });
  });

  describe("non-pending and bulk safety", () => {
    it("returns specific non-pending explanation when matching an already-sent reminder", () => {
      const action = parseChatInput("cancel morning standup", {
        reminders: sampleReminders(),
        now: NOW,
      });
      assert.equal(action.kind, "reply");
      assert.equal(action.clearPending, true);
      assert.match(action.reply, /morning standup/);
      assert.match(action.reply, /already been sent/i);
    });

    it("safely refuses bulk delete 'delete all reminders'", () => {
      const action = parseChatInput("delete all reminders", {
        reminders: sampleReminders(),
        now: NOW,
      });
      assert.equal(action.kind, "reply");
      assert.equal(action.clearPending, true);
      assert.match(action.reply, /one reminder at a time/i);
    });
  });

  describe("help and list commands", () => {
    it("returns formatted help reply for 'help'", () => {
      const action = parseChatInput("help", {
        reminders: sampleReminders(),
        now: NOW,
      });
      assert.equal(action.kind, "reply");
      assert.equal(action.clearPending, true);
      assert.match(action.reply, /Add:/);
      assert.match(action.reply, /Remove:/);
      assert.match(action.reply, /List:/);
    });

    it("lists upcoming reminders for tomorrow on 'what do I have tomorrow?'", () => {
      const action = parseChatInput("what do I have tomorrow?", {
        reminders: sampleReminders(),
        now: NOW,
      });
      assert.equal(action.kind, "reply");
      assert.equal(action.clearPending, true);
      assert.match(action.reply, /Upcoming reminders for tomorrow:/);
      assert.match(action.reply, /call Mom/);
      assert.doesNotMatch(action.reply, /dentist appointment/);
    });
  });

  describe("response formatters", () => {
    it("formats created reply for Today without redundant 'on'", () => {
      const ts = localMs(2026, 4, 4, 15, 0);
      const reply = formatCreatedReply("take meds", ts, NOW);
      assert.equal(
        reply,
        `Got it — I’ll remind you to “take meds” Today at ${timeFmt.format(new Date(ts))}.`,
      );
    });

    it("formats created reply for Tomorrow without redundant 'on'", () => {
      const ts = localMs(2026, 4, 5, 9, 0);
      const reply = formatCreatedReply("call Mom", ts, NOW);
      assert.equal(
        reply,
        `Got it — I’ll remind you to “call Mom” Tomorrow at ${timeFmt.format(new Date(ts))}.`,
      );
    });

    it("formats created reply for a future weekday with 'on'", () => {
      const ts = localMs(2026, 4, 8, 16, 0);
      const reply = formatCreatedReply("send the draft", ts, NOW);
      assert.equal(
        reply,
        `Got it — I’ll remind you to “send the draft” on Friday, May 8 at ${timeFmt.format(new Date(ts))}.`,
      );
    });

    it("formats deleted reply", () => {
      const ts = localMs(2026, 4, 5, 9, 0);
      const reply = formatDeletedReply({ body: "call Mom", remindAt: ts }, NOW);
      assert.equal(
        reply,
        `Removed “call Mom” (was set for Tomorrow at ${timeFmt.format(new Date(ts))}).`,
      );
    });
  });
});
