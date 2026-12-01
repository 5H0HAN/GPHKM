import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseAccessPolicyUpdate } from "../src/modules/wallet/access-policy.ts";

test("access policy updates accept exact USD and only documented durations", () => {
  assert.deepEqual(parseAccessPolicyUpdate({ enabled: true, minimumUsd: "50.00", duration: "SIX_MONTHS", reason: "Set the launch default" }), {
    enabled: true, minimumMinor: "5000", duration: "SIX_MONTHS", reason: "Set the launch default",
  });
  assert.equal(parseAccessPolicyUpdate({ enabled: true, minimumUsd: "125.25", duration: "ONE_YEAR", reason: "Annual plan approved" }).minimumMinor, "12525");
  assert.equal(parseAccessPolicyUpdate({ enabled: true, minimumUsd: "75", duration: "UNRESTRICTED", reason: "Approved as a trial" }).duration, "UNRESTRICTED");
});

test("disabling access policy preserves saved grant settings without requiring disabled fields", () => {
  assert.deepEqual(parseAccessPolicyUpdate({ enabled: false, reason: "Temporarily open marketplace access" }), {
    enabled: false, minimumMinor: null, duration: null, reason: "Temporarily open marketplace access",
  });
});

test("access policy update rejects invalid money, duration, and audit reason", () => {
  for (const input of [
    { enabled: true, minimumUsd: "0", duration: "SIX_MONTHS", reason: "Valid reason here" },
    { enabled: true, minimumUsd: "12.345", duration: "SIX_MONTHS", reason: "Valid reason here" },
    { enabled: true, minimumUsd: "25", duration: "ONE_MONTH", reason: "Valid reason here" },
    { enabled: true, minimumUsd: "25", duration: "ONE_YEAR", reason: "short" },
    { enabled: true, minimumUsd: "25", duration: "ONE_YEAR", reason: "bad\nreason with control" },
    { enabled: false, reason: "short" },
    { enabled: undefined, minimumUsd: "25", duration: "ONE_YEAR", reason: "Valid reason here" },
  ]) assert.throws(() => parseAccessPolicyUpdate(input));
});

test("database update path is Super Admin only, version checked, and audited", async () => {
  const original = await readFile(new URL("../src/db/migrations/0105_audited_access_policy_command.sql", import.meta.url), "utf8");
  const migration = await readFile(new URL("../src/db/migrations/0218_superadmin_customer_browsing_policy_toggle.sql", import.meta.url), "utf8");
  assert.match(original, /REVOKE UPDATE ON public\.access_policy FROM gphkm_runtime/);
  assert.match(migration, /staff\.active AND staff\.role = 'SUPER_ADMIN'/);
  assert.match(migration, /prior\.version <> expected_version/);
  assert.match(migration, /INSERT INTO public\.audit_event/);
  assert.match(migration, /'ACCESS_POLICY_UPDATED'/);
  assert.match(migration, /enabledFrom'[\s\S]*enabledTo'/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.gphkm_update_access_policy\(numeric, text, boolean, integer, text\) TO gphkm_runtime/);
  assert.match(migration, /disabled access policy retains its saved grant settings/);
  assert.match(migration, /target_minimum_minor IS NOT NULL OR target_duration IS NOT NULL/);
});

test("disabled access policy remains tenant and member scoped and does not create latent grants", async () => {
  const migration = await readFile(new URL("../src/db/migrations/0218_superadmin_customer_browsing_policy_toggle.sql", import.meta.url), "utf8");
  assert.match(migration, /ALTER TABLE public\.access_policy[\s\S]*ADD COLUMN enabled boolean NOT NULL DEFAULT true/);
  assert.match(migration, /target_org <> nullif\(current_setting\('app\.organization_id', true\), ''\)/);
  assert.match(migration, /gphkm_is_active_org_member\(target_org, actor_id\)/);
  assert.match(migration, /IF NOT access_policy_enabled THEN RETURN true/);
  assert.match(migration, /target_user = nullif\(current_setting\('app\.user_id', true\), ''\)/);
  assert.match(migration, /target_org = nullif\(current_setting\('app\.organization_id', true\), ''\)/);
  assert.match(migration, /NOT p\.enabled OR s\.url_visible_without_recharge/);
  assert.match(migration, /gphkm_finalize_order_checkout_unserialized[\s\S]*EXISTS \(SELECT 1 FROM public\.access_policy p WHERE p\.id = 1 AND NOT p\.enabled\)/);
  assert.match(migration, /gphkm_latest_customer_listing_metrics[\s\S]*EXISTS \(SELECT 1 FROM public\.access_policy p WHERE p\.id = 1 AND NOT p\.enabled\)/);
  assert.match(migration, /DROP POLICY marketplace_listing_read[\s\S]*CREATE POLICY marketplace_listing_read[\s\S]*status = 'LIVE'[\s\S]*NOT p\.enabled/);
  assert.match(migration, /DROP POLICY listing_metric_customer_read[\s\S]*CREATE POLICY listing_metric_customer_read[\s\S]*NOT p\.enabled/);
  assert.match(migration, /SELECT enabled INTO policy_enabled FROM public\.access_policy WHERE id = 1 FOR SHARE/);
  assert.match(migration, /IF NOT policy_enabled THEN RETURN NULL/);
  assert.match(migration, /CREATE TRIGGER access_grant_require_enabled_policy[\s\S]*BEFORE INSERT ON public\.access_grant/);
});

test("policy help and recharge disclosure match bypass settlement behavior", async () => {
  const form = await readFile(new URL("../src/app/staff/(console)/access-policy/access-policy-form.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/staff/(console)/access-policy/page.tsx", import.meta.url), "utf8");
  const checkout = await readFile(new URL("../src/app/customer/wallet/recharge/topup-checkout.tsx", import.meta.url), "utf8");
  assert.match(form, /disabled when a recharge settles, it credits the wallet without creating a grant/);
  assert.match(form, /A trial alone does not reveal a concealed URL/);
  assert.match(page, /AccessPolicyForm key=\{policy\.version\}/);
  assert.match(checkout, /If enforcement is disabled when your top-up settles, it credits your wallet but does not create a grant/);
});
