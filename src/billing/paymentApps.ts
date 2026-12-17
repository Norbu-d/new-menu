/**
 * How a bill was paid. "online" covers every Bhutanese bank app; which one is kept in
 * table_sessions.payment_app so the owner can check each bank statement separately.
 * The staff tablet (public/staff/app.js) shows the same list, in the same order.
 */
export const PAYMENT_APPS = {
  mbob: "mBoB",
  mpay: "BNB mPay",
  tbank: "T Bank",
  dk: "DK Bank",
  bdbl: "BDBL",
  dpnb: "Druk PNB",
  other_app: "Another app",
} as const;

export type PaymentApp = keyof typeof PAYMENT_APPS;
export const PAYMENT_APP_KEYS = Object.keys(PAYMENT_APPS) as [PaymentApp, ...PaymentApp[]];

/** "mbob" is a legacy method: bills closed before online payments became one method. */
const METHOD_LABEL: Record<string, string> = { cash: "Cash", online: "Online", mbob: "Online (mBoB)", other: "Other" };

export function appLabel(app: string | null | undefined): string | null {
  return app && app in PAYMENT_APPS ? PAYMENT_APPS[app as PaymentApp] : null;
}

/** "Cash", "Online (DK Bank)", "Online", "Other". */
export function paidByLabel(method: string, app?: string | null): string {
  const a = method === "online" ? appLabel(app) : null;
  return a ? `Online (${a})` : (METHOD_LABEL[method] ?? method);
}
