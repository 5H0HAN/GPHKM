import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { formatUsdMinorUnits } from "@/modules/wallet/usd-amount";
import { getAccessPolicy } from "@/server/wallet/access-policy";
import { AccessPolicyForm } from "./access-policy-form";
import styles from "./access-policy.module.css";

const durationLabels = { SIX_MONTHS: "Six calendar months", ONE_YEAR: "One calendar year", UNRESTRICTED: "Unrestricted" } as const;

export const dynamic = "force-dynamic";

export default async function AccessPolicyPage({ searchParams }: { searchParams: Promise<{ updated?: string; error?: string }> }) {
  const query = await searchParams;
  let policy: Awaited<ReturnType<typeof getAccessPolicy>>;
  try { policy = await getAccessPolicy(await headers()); }
  catch { redirect("/staff"); }
  return <>
    <header className={styles.header}><p className={styles.eyebrow}>SUPER ADMIN · CUSTOMER ACCESS</p><h1>Browsing access policy</h1>
      <p>Control whether customers need a trial or settled top-up to browse marketplace listing links. Saved grant settings and existing grants remain intact.</p></header>
    {query.updated && <p className={styles.success} role="status">Access policy saved. Any policy changes are recorded in the audit trail.</p>}
    {query.error && <p className={styles.error} role="alert">The policy was not changed. Check the values, reason, and latest policy version.</p>}
    <section className={styles.panel} aria-labelledby="current-policy">
      <h2 id="current-policy">Current policy</h2>
      <dl><div><dt>Minimum settled top-up</dt><dd>{"$"}{formatUsdMinorUnits(BigInt(policy.minimumMinor))} USD</dd></div>
        <div><dt>Access duration</dt><dd>{durationLabels[policy.duration as keyof typeof durationLabels]}</dd></div>
        <div><dt>Enforcement</dt><dd>{policy.enabled ? "Enabled" : "Disabled"}</dd></div>
        <div><dt>Policy version</dt><dd>{policy.version}</dd></div>
        <div><dt>Last updated</dt><dd>{new Date(policy.updatedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC</dd></div></dl>
    </section>
    <AccessPolicyForm key={policy.version} policy={policy} />
  </>;
}
