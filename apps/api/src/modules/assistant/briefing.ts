import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import type { MailRepository } from "../mail/mail.repository.js";
import type { Assistant } from "./assistant.js";

export const BRIEFING_PROMPT =
  "Write my briefing. Check the overview first. Mention only what needs me: important unread email (who and what, " +
  "never newsletters or promotions), packages arriving today or with a problem, and a PC or server that is down or struggling. " +
  "Keep it short: at most 3 sentences and under 45 words in total, most important first. Plain text, no headings, " +
  "no bullet points, no bold, no greeting, no sign-off. If nothing needs me, reply with one short sentence.";

/** Models still slip into markdown now and then; the briefing is shown as plain text everywhere. */
export function tidyBriefing(text: string): string {
  return text
    .replace(/^#+\s*/gm, "")
    .replace(/\*\*|__/g, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** The same read-only briefing the 8:00 push sends, written on demand ("Summarize now"). */
export async function writeBriefing(assistant: Assistant, userId: string): Promise<string> {
  const out = await assistant.run(userId, [{ role: "user", content: BRIEFING_PROMPT }], { readOnly: true });
  return tidyBriefing(out.reply).slice(0, 600);
}

/**
 * Daily summary for every owner with a connected mailbox, sent through the normal notification
 * pipeline (stored in-app, pushed to ntfy). Read-only: the briefing can never change anything.
 */
export async function sendMorningBriefings(deps: {
  assistant: Assistant;
  mailRepo: MailRepository;
  dispatcher: Pick<NotificationDispatcher, "emit">;
  consoleUrl: string;
}): Promise<number> {
  if (!deps.assistant.configured) return 0;
  const userIds = [...new Set((await deps.mailRepo.listActiveAccounts()).map((a) => a.userId))];
  let sent = 0;
  for (const userId of userIds) {
    const body = await writeBriefing(deps.assistant, userId);
    await deps.dispatcher.emit({
      userId,
      category: "ai_summary",
      priority: "normal",
      title: "Your morning briefing",
      body,
      deepLink: `${deps.consoleUrl.replace(/\/+$/, "")}/dashboard?view=assistant`
    });
    sent++;
  }
  return sent;
}
