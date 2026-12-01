export type WalletCheckoutState = "RESUMABLE" | "PROCESSING" | "EXPIRED" | "REVIEW";

export type WalletCheckoutSession = {
  id?: unknown;
  mode?: unknown;
  metadata?: { paymentAttemptId?: unknown } | null;
  amount_total?: unknown;
  currency?: unknown;
  livemode?: unknown;
  status?: unknown;
  payment_status?: unknown;
  client_secret?: unknown;
};

export type ExpectedWalletCheckout = {
  attemptId: string;
  sessionId: string;
  amountMinor: string;
  mode: "test" | "live";
};

export type WalletCheckoutInspection = {
  status: WalletCheckoutState;
  clientSecret?: string;
};

export function inspectWalletCheckoutSession(
  session: WalletCheckoutSession | null | undefined,
  expected: ExpectedWalletCheckout,
): WalletCheckoutInspection {
  if (!session || session.id !== expected.sessionId || session.mode !== "payment"
      || session.metadata?.paymentAttemptId !== expected.attemptId
      || session.amount_total !== Number(expected.amountMinor)
      || session.currency?.toString().toLowerCase() !== "usd"
      || session.livemode !== (expected.mode === "live")) {
    return { status: "REVIEW" };
  }

  if (session.status === "complete" || (session.status === "expired" && session.payment_status === "paid")) return { status: "PROCESSING" };
  if (session.status === "expired" && session.payment_status === "unpaid") return { status: "EXPIRED" };
  if (session.status !== "open" || session.payment_status !== "unpaid"
      || typeof session.client_secret !== "string" || session.client_secret.length < 8) {
    return { status: "REVIEW" };
  }

  return { status: "RESUMABLE", clientSecret: session.client_secret };
}

export async function expireOpenWalletCheckoutSession<T extends WalletCheckoutSession>(
  session: T,
  expected: ExpectedWalletCheckout,
  api: {
    expire(sessionId: string): Promise<T>;
    retrieve(sessionId: string): Promise<T>;
  },
): Promise<WalletCheckoutInspection> {
  const initial = inspectWalletCheckoutSession(session, expected);
  if (initial.status !== "RESUMABLE") return initial;

  try {
    const expired = await api.expire(expected.sessionId);
    const outcome = inspectWalletCheckoutSession(expired, expected);
    if (outcome.status === "EXPIRED") return outcome;
  } catch {
    // The response may be lost after Stripe expires the Session. Retrieve it
    // below so a network error never becomes an assumed cancellation.
  }

  try {
    return inspectWalletCheckoutSession(await api.retrieve(expected.sessionId), expected);
  } catch {
    return { status: "REVIEW" };
  }
}
