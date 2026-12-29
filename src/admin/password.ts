/** The operator may choose their own password (D-36). It opens every restaurant, so the easy guesses are refused. */
export const MIN_ADMIN_PASSWORD = 12;
const COMMON = /password|passwort|qwerty|asdfgh|letmein|welcome|iloveyou|admin|123456|654321|abcdef|menuqr/;

/** Why this password is refused, or null when it is fine. */
export function adminPasswordProblem(pw: string, email: string): string | null {
  if (pw.length < MIN_ADMIN_PASSWORD) return `Use at least ${MIN_ADMIN_PASSWORD} characters. Four unrelated words are easy to remember.`;
  if (pw.length > 256) return "That password is too long.";
  const low = pw.toLowerCase();
  if (new Set(low).size < 6) return "That repeats the same few characters. Use four unrelated words instead.";
  if (/^[\d\s.+-]+$/.test(pw)) return "Use words or letters too, not only numbers.";
  const name = email.toLowerCase().split("@")[0]!;
  if (name.length >= 4 && low.includes(name)) return "Do not use your email in the password.";
  const common = COMMON.exec(low);
  if (common) return `"${common[0]}" is one of the first things people guess. Choose other words.`;
  return null;
}
