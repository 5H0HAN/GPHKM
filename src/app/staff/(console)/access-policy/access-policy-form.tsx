"use client";

import { useState } from "react";
import { formatUsdMinorUnits } from "@/modules/wallet/usd-amount";
import { updateAccessPolicyAction } from "./actions";
import styles from "./access-policy.module.css";

const durationLabels = {
  SIX_MONTHS: "Six calendar months",
  ONE_YEAR: "One calendar year",
  UNRESTRICTED: "Unrestricted",
} as const;

export function AccessPolicyForm({ policy }: { policy: { enabled: boolean; minimumMinor: string; duration: string; version: number } }) {
  const [disabled, setDisabled] = useState(!policy.enabled);
  const duration = durationLabels[policy.duration as keyof typeof durationLabels];
  if (!duration) throw new Error("Access policy duration is unavailable");

  return (
    <section className={styles.panel} aria-labelledby="change-policy">
      <h2 id="change-policy">Set future grant policy</h2>
      <p>One settled wallet recharge at or above the minimum creates a separate grant. Wallet spending does not shorten access.</p>
      <form action={updateAccessPolicyAction} className={styles.form}>
        <input type="hidden" name="version" value={policy.version} />
        <label className={styles.toggle}>
          <input
            type="checkbox"
            name="disablePolicy"
            value="on"
            role="switch"
            aria-checked={disabled}
            checked={disabled}
            onChange={(event) => setDisabled(event.currentTarget.checked)}
          />
          <span>Disable customer browsing access policy</span>
        </label>
        <p className={styles.modeHelp}>
          {disabled
            ? "When disabled, verified customer members can browse live listing links without a trial or qualifying top-up. Wallet top-ups still credit the wallet, but do not create access grants. Saved grant settings are retained."
            : "When enabled, customers need an active trial or access grant to browse live listings and see their links."}
        </p>
        <label>Minimum recharge (USD)<input name="minimumUsd" type="number" min="0.01" step="0.01" defaultValue={formatUsdMinorUnits(BigInt(policy.minimumMinor))} required={!disabled} disabled={disabled} /></label>
        <label>Access duration<select name="duration" defaultValue={policy.duration} required={!disabled} disabled={disabled}>
          <option value="SIX_MONTHS">Six calendar months</option><option value="ONE_YEAR">One calendar year</option><option value="UNRESTRICTED">Unrestricted</option>
        </select></label>
        <label>Reason for change<textarea name="reason" minLength={10} maxLength={500} required /></label>
        <label className={styles.confirm}><input type="checkbox" name="confirmed" required /> I confirm this platform-wide change. Existing wallet balances and access grants will not be modified.</label>
        <button type="submit">Save policy</button>
      </form>
    </section>
  );
}
