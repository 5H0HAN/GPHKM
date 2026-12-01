"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { loadStripe } from "@stripe/stripe-js";
import { CheckoutElementsProvider, ContactDetailsElement, PaymentElement, useCheckoutElements } from "@stripe/react-stripe-js/checkout";
import styles from "./topup-checkout.module.css";
import customerStyles from "../../customer.module.css";

type Session = { clientSecret: string; publishableKey: string; attemptId: string; amountMinor: string };
type PendingTopUp = { attemptId: string; amountMinor: string; currency: string; state: "CREATED" | "PENDING"; createdAt: string; hasCheckoutSession: boolean; canRetrySameRequest: boolean; canRecover: boolean };
type RecoveryState = "RESUMABLE" | "PROCESSING" | "EXPIRED" | "CANCELED" | "REVIEW";
type PendingResult = { attemptId: string; status: RecoveryState };

function money(minor: string) {
  const amount = BigInt(minor);
  return `$${(amount / 100n).toLocaleString("en-US")}.${(amount % 100n).toString().padStart(2, "0")}`;
}

function PaymentForm({ onSubmitted }: { onSubmitted: () => void }) {
  const result = useCheckoutElements();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (result.type === "loading") return <p role="status" aria-live="polite" className={customerStyles.panelText}>Loading secure payment form…</p>;
  if (result.type === "error") return <p role="alert" className={styles.error}>Secure checkout could not be loaded. Please try again later.</p>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (result.type !== "success" || !result.checkout.canConfirm) return;
    setPending(true);
    setError("");
    try {
      const confirmed = await result.checkout.confirm();
      if (confirmed.type === "error") setError(confirmed.error.message);
      else onSubmitted();
    } catch {
      setError("Payment could not be confirmed. Check your wallet before trying again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className={styles.form}>
      <ContactDetailsElement />
      <PaymentElement />
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      <button className={styles.button} type="submit" disabled={!result.checkout.canConfirm || pending}>
        {pending ? "Confirming…" : "Continue securely"}
      </button>
    </form>
  );
}

export function TopUpCheckout({ organizationId, pendingTopUp, fundingRestricted, checkoutAvailable }: {
  organizationId: string;
  pendingTopUp: PendingTopUp | null;
  fundingRestricted: boolean;
  checkoutAvailable: boolean;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState("50.00");
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState<"resume" | "cancel" | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [pendingResult, setPendingResult] = useState<PendingResult | null>(null);
  const [retryPending, setRetryPending] = useState(false);
  const [error, setError] = useState("");
  const storageKey = `gphkm.wallet.topup.${organizationId}`;

  useEffect(() => {
    if (!pendingTopUp || pendingTopUp.hasCheckoutSession) {
      sessionStorage.removeItem(storageKey);
      return;
    }
  }, [pendingTopUp, storageKey]);

  async function begin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    let idempotencyKey: string;
    let submittedAmount = amount;
    try {
      const stored = sessionStorage.getItem(storageKey);
      if (stored) {
        const parsed = JSON.parse(stored) as { key?: unknown; amount?: unknown };
        if (typeof parsed.key !== "string" || typeof parsed.amount !== "string") throw new Error("Invalid saved attempt");
        idempotencyKey = parsed.key;
        submittedAmount = parsed.amount;
        setAmount(parsed.amount);
      } else {
        if (pendingTopUp?.canRetrySameRequest) {
          throw new Error("This attempt can only be retried with its original browser key. Contact Support if this browser no longer has that key.");
        }
        idempotencyKey = crypto.randomUUID();
        sessionStorage.setItem(storageKey, JSON.stringify({ key: idempotencyKey, amount: submittedAmount }));
      }
    } catch {
      setBusy(false);
      setError("Secure checkout storage is unavailable in this browser.");
      return;
    }
    setRetryPending(true);
    try {
      const response = await fetch("/api/customer/wallet/top-ups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, amount: submittedAmount, idempotencyKey }),
      });
      const body = await response.json() as Record<string, unknown>;
      if (!response.ok) {
        if (body.code === "TOPUP_ALREADY_IN_PROGRESS") {
          sessionStorage.removeItem(storageKey);
          setRetryPending(false);
          router.refresh();
        }
        if ([400, 403, 503].includes(response.status)) {
          sessionStorage.removeItem(storageKey);
          setRetryPending(false);
        }
        throw new Error(typeof body.error === "string" ? body.error : "Wallet funding is temporarily unavailable.");
      }
      if (typeof body.checkoutSessionClientSecret !== "string" || typeof body.publishableKey !== "string"
        || typeof body.paymentAttemptId !== "string" || typeof body.amountMinor !== "string") {
        throw new Error("Secure checkout is temporarily unavailable.");
      }
      setSession({ clientSecret: body.checkoutSessionClientSecret, publishableKey: body.publishableKey,
        attemptId: body.paymentAttemptId, amountMinor: body.amountMinor });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Wallet funding is temporarily unavailable.");
    } finally {
      setBusy(false);
    }
  }

  async function recover(action: "resume" | "cancel") {
    if (!pendingTopUp) return;
    setActionBusy(action);
    setError("");
    setConfirmCancel(false);
    try {
      const response = await fetch("/api/customer/wallet/top-ups/recovery", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, attemptId: pendingTopUp.attemptId, action }),
      });
      const body = await response.json() as Record<string, unknown>;
      if (!response.ok || typeof body.status !== "string") {
        throw new Error(typeof body.error === "string" ? body.error : "The checkout could not be recovered.");
      }
      const status = body.status as RecoveryState;
      setPendingResult({ attemptId: pendingTopUp.attemptId, status });
      if (status === "RESUMABLE" && action === "resume"
          && typeof body.clientSecret === "string" && typeof body.publishableKey === "string"
          && typeof body.attemptId === "string" && typeof body.amountMinor === "string") {
        setSession({ clientSecret: body.clientSecret, publishableKey: body.publishableKey,
          attemptId: body.attemptId, amountMinor: body.amountMinor });
      } else if (status === "CANCELED") {
        sessionStorage.removeItem(storageKey);
        router.refresh();
      } else if (status === "PROCESSING") {
        router.refresh();
      } else if (status === "REVIEW") {
        setError("We couldn’t confirm the Checkout Session state. The attempt remains protected from duplicate payment. Check wallet activity or contact support.");
      } else if (status === "RESUMABLE" && action === "cancel") {
        setError("Checkout is still open. Resume it or try canceling again.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The checkout could not be recovered.");
    } finally {
      setActionBusy(null);
    }
  }

  const pendingStatus = pendingResult !== null && pendingResult.attemptId === pendingTopUp?.attemptId ? pendingResult.status : null;

  if (submitted) return <p role="status" aria-live="polite" aria-atomic="true" className={customerStyles.panelText}>Payment was submitted. Stripe is verifying it; your wallet changes only after a verified confirmation. Check wallet activity for the current status.</p>;

  if (session) return (
    <div className={styles.form}>
      <p className={customerStyles.panelText}>Secure payment for {money(session.amountMinor)} USD</p>
      <CheckoutElementsProvider stripe={loadStripe(session.publishableKey)} options={{ clientSecret: session.clientSecret }}>
        <PaymentForm onSubmitted={() => { sessionStorage.removeItem(storageKey); setSubmitted(true); }} />
      </CheckoutElementsProvider>
    </div>
  );

  if (pendingTopUp && pendingStatus !== "CANCELED") return (
    <div className={styles.form}>
      <section className={customerStyles.panel} aria-labelledby="pending-topup-title">
        <h3 className={customerStyles.panelTitle} id="pending-topup-title">Top-up already in progress</h3>
        <p className={customerStyles.panelText}>{money(pendingTopUp.amountMinor)} USD · {pendingTopUp.state.toLowerCase()}</p>
        <p className={customerStyles.panelText}>Continue the same secure checkout or cancel it. A new payment attempt stays blocked until Stripe confirms this session is closed. The wallet is credited only after verified payment confirmation.</p>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {!pendingTopUp.hasCheckoutSession ? pendingTopUp.canRetrySameRequest ? (
          <form onSubmit={begin} className={styles.form}>
            {error ? <p className={styles.error} role="alert">{error}</p> : null}
            <p className={customerStyles.panelText}>Stripe has not returned a Checkout Session yet. Retry this request from the same browser session so its original idempotency key can be reused.</p>
            <button className={styles.button} type="submit" disabled={busy || !checkoutAvailable}>
              {busy ? "Retrying secure checkout…" : "Retry secure checkout"}
            </button>
          </form>
        ) : (
          <p className={customerStyles.panelText} role="status">This request has no recorded Checkout Session and cannot safely be retried from this browser. The existing attempt remains protected from duplicate payment. Contact Support for reconciliation.</p>
        ) : !pendingTopUp.canRecover ? (
          <p className={customerStyles.panelText} role="status">The payment session is still being reconciled. Check wallet activity or contact support before trying another top-up.</p>
        ) : pendingStatus === "PROCESSING" ? (
          <p className={customerStyles.panelText} role="status">Stripe is processing this payment. Do not start another top-up. Refresh wallet activity in a moment.</p>
        ) : pendingStatus === "EXPIRED" ? (
          <p className={customerStyles.panelText} role="status">Checkout expired. Refresh this page to review the latest attempt state.</p>
        ) : (
          <div className={styles.form}>
            <button className={styles.button} type="button" onClick={() => recover("resume")} disabled={actionBusy !== null || !checkoutAvailable}>
              {actionBusy === "resume" ? "Checking secure checkout…" : "Resume secure payment"}
            </button>
            {confirmCancel ? (
              <div>
                <p className={customerStyles.panelText}>Stripe must confirm this checkout is expired before the pending attempt can be released.</p>
                <button className={styles.button} type="button" onClick={() => recover("cancel")} disabled={actionBusy !== null}>
                  {actionBusy === "cancel" ? "Confirming cancellation…" : "Confirm cancellation"}
                </button>
                <button className={styles.button} type="button" onClick={() => setConfirmCancel(false)} disabled={actionBusy !== null}>Keep checkout</button>
              </div>
            ) : (
              <button className={styles.button} type="button" onClick={() => setConfirmCancel(true)} disabled={actionBusy !== null || !checkoutAvailable}>Cancel checkout</button>
            )}
          </div>
        )}
      </section>
    </div>
  );

  if (fundingRestricted) return <p role="status" className={customerStyles.panelText}>
    Wallet funding is under payment review. No new top-up can start until Stripe evidence is reconciled. Your recorded balance remains available in wallet history; contact Support if you need help.
  </p>;

  return (
    <div className={styles.form}>
      {!checkoutAvailable ? <p className={customerStyles.panelText}>Wallet funding is temporarily unavailable while payment configuration and launch checks are completed. Your existing wallet and orders remain available.</p> : null}
      {checkoutAvailable ? <form onSubmit={begin} className={styles.form}>
        <label className={styles.fieldLabel} htmlFor="topup-amount">Amount (USD)</label>
        <input id="topup-amount" className={styles.amountInput} type="number" inputMode="decimal" autoComplete="off" min="0.01" step="0.01"
          value={amount} onChange={(event) => setAmount(event.target.value)} disabled={retryPending} required />
        <p className={customerStyles.panelText}>When browsing access enforcement is enabled, a settled top-up at or above the minimum creates an access grant for the saved policy term. If enforcement is disabled when your top-up settles, it credits your wallet but does not create a grant, including if enforcement is enabled again later.</p>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <button className={styles.button} type="submit" disabled={busy}>{busy ? "Preparing secure checkout…" : retryPending ? "Retry secure checkout" : "Continue to payment"}</button>
      </form> : null}
    </div>
  );
}
