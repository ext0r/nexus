import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import type { MailRepository } from "../mail/mail.repository.js";
import type { Assistant } from "./assistant.js";

const BRIEFING_PROMPT =
  "Write my morning briefing. Check the overview, then cover: important unread email (who and what, skip newsletters), " +
  "packages arriving soon or with problems, and anything wrong with my PC or servers. " +
  "At most 6 short lines, most important first. If nothing needs me, say so in one line.";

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
    const out = await deps.assistant.run(userId, [{ role: "user", content: BRIEFING_PROMPT }], { readOnly: true });
    await deps.dispatcher.emit({
      userId,
      category: "ai_summary",
      priority: "normal",
      title: "Your morning briefing",
      body: out.reply.slice(0, 1500),
      deepLink: `${deps.consoleUrl.replace(/\/+$/, "")}/dashboard?view=assistant`
    });
    sent++;
  }
  return sent;
}
