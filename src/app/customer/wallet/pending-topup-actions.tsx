"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import styles from "../customer.module.css";

export function PendingTopUpActions({ organizationId, attemptId, canRecover }: {
  organizationId: string;
  attemptId: string;
  canRecover: boolean;
}) {
  const router = useRouter();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const continueUrl = `/customer/wallet/recharge?organizationId=${encodeURIComponent(organizationId)}&attemptId=${encodeURIComponent(attemptId)}`;

  async function cancel() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/customer/wallet/top-ups/recovery", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, attemptId, action: "cancel" }),
      });
      const body = await response.json() as { status?: unknown; error?: unknown };
      if (!response.ok || typeof body.status !== "string") throw new Error("Checkout could not be canceled. Its pending status remains protected.");
      if (body.status === "CANCELED") {
        setMessage("Checkout canceled after Stripe confirmed it expired unpaid.");
        setConfirmCancel(false);
        router.refresh();
      } else if (body.status === "RESUMABLE") {
        setMessage("Checkout is still open. Continue it or try canceling again.");
        setConfirmCancel(false);
      } else if (body.status === "PROCESSING") {
        setMessage("Stripe is processing this payment. Do not start another top-up.");
        setConfirmCancel(false);
      } else {
        setMessage("Stripe could not confirm the session state. The attempt remains protected; contact support if this continues.");
        setConfirmCancel(false);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Checkout could not be canceled. Its pending status remains protected.");
    } finally {
      setBusy(false);
    }
  }

  if (!canRecover) return <span className={styles.metricLabel}>Needs review</span>;

  return <div className={styles.walletTopupActions}>
    <Link className={styles.panelAction} href={continueUrl}>Continue</Link>
    {confirmCancel ? <>
      <button className={styles.panelAction} type="button" onClick={cancel} disabled={busy}>
        {busy ? "Checking with Stripe…" : "Confirm cancel"}
      </button>
      <button className={styles.panelAction} type="button" onClick={() => setConfirmCancel(false)} disabled={busy}>Keep checkout</button>
    </> : <button className={styles.panelAction} type="button" onClick={() => setConfirmCancel(true)} disabled={busy}>Cancel</button>}
    {message ? <span role="status" aria-live="polite">{message}</span> : null}
  </div>;
}
