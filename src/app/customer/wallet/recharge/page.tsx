import Link from "next/link";
import styles from "../../customer.module.css";
import { loadCustomerWorkspace, selectedOrganizationId } from "../../workspace";
import { TopUpCheckout } from "./topup-checkout";
import { isStripeWalletCheckoutAvailable } from "@/server/payments/stripe";
import { getOpenCustomerStripeTopUp } from "@/server/wallet/topups";
import { headers } from "next/headers";
import { getWalletSummary } from "@/server/wallet/read";

export const dynamic = "force-dynamic";

export default async function RechargePage({ searchParams }: { searchParams: Promise<{ organizationId?: string | string[]; session_id?: string | string[] }> }) {
  const workspace = await loadCustomerWorkspace();
  if (!workspace.authenticated) return null;
  const params = await searchParams;
  const requestedOrganizationId = Array.isArray(params.organizationId) ? params.organizationId[0] : params.organizationId;
  const organizationId = selectedOrganizationId(workspace.organizations, requestedOrganizationId);
  const organization = workspace.organizations.find((org) => org.id === organizationId);
  if (!organizationId || !organization || organization.role !== "OWNER") {
    return <div className={styles.error}>Only an organization Owner can load wallet balance. Ask an Owner to continue.</div>;
  }
  let pendingTopUp = null;
  let fundingRestricted = false;
  let recoveryStateAvailable = false;
  try {
    const requestHeaders = await headers();
    const [openTopUp, wallet] = await Promise.all([
      getOpenCustomerStripeTopUp(requestHeaders, organizationId),
      getWalletSummary(requestHeaders, organizationId),
    ]);
    pendingTopUp = openTopUp;
    fundingRestricted = wallet.spendingRestricted;
    recoveryStateAvailable = true;
  } catch { /* Fail closed if the current wallet and recovery state cannot be checked. */ }

  return (
    <>
      <div className={styles.headingRow}>
        <div>
          <h1 className={styles.title}>Load wallet balance</h1>
          <p className={styles.subtitle}>Top-ups are made to your organization wallet and orders use those funds at checkout.</p>
        </div>
      </div>
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>Add funds to your organization wallet</h2>
        <p className={styles.panelText}>Payments are charged in USD. Your organization wallet is credited only after a verified payment confirmation.</p>
        <TopUpCheckout organizationId={organizationId} pendingTopUp={pendingTopUp} fundingRestricted={fundingRestricted}
          checkoutAvailable={recoveryStateAvailable && isStripeWalletCheckoutAvailable()} />
        <Link className={styles.panelAction} href={`/customer/wallet?organizationId=${encodeURIComponent(organizationId)}`}>Return to wallet</Link>
      </section>
    </>
  );
}
