// What a member reads when the server refuses their suspended, banned or closed account.
// No React Native here, so `npm test` can run it.

const WHEN: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };

/** The text for a refused account, with the end date in the member's own time. null: the answer is about something else. */
export function accountNotice(answer: any): string | null {
  if (!["account_suspended", "account_banned", "account_closed"].includes(answer?.code)) return null;
  const { code, error, notice } = answer;
  if (!notice) return error;
  let text: string = error;
  if (code === "account_suspended") {
    const until = new Date(notice.until ?? NaN);
    text = isNaN(until.getTime())
      ? "This account is suspended until our team lifts the suspension."
      : `This account is suspended until ${until.toLocaleString(undefined, WHEN)}. You can sign in again after that.`;
  }
  return notice.reason ? `${text}\n\nReason: ${notice.reason}` : text;
}
