"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { ListingStatusActionState } from "./listing-status-action-state";
import type { setListingPinAction } from "./actions";
import styles from "./catalog.module.css";

const initialState: ListingStatusActionState = { result: null, message: "" };

function SubmitButton({ listingTitle, pinned }: { listingTitle: string; pinned: boolean }) {
  const { pending } = useFormStatus();
  return <button type="submit" disabled={pending} className={styles.secondaryAction} aria-label={`${pinned ? "Pin" : "Unpin"} ${listingTitle} ${pinned ? "to" : "from"} the top of the customer marketplace`}>
    {pending ? "Saving…" : pinned ? "Pin to top" : "Remove priority"}
  </button>;
}

export function ListingPinActionForm({ listingId, listingTitle, pinned, action }: {
  listingId: string; listingTitle: string; pinned: boolean; action: typeof setListingPinAction;
}) {
  const [state, formAction] = useActionState(action, initialState);
  return <div className={styles.pinAction}>
    <form action={formAction} className={styles.actionForm}>
      <input type="hidden" name="id" value={listingId} />
      <input type="hidden" name="pinned" value={pinned ? "false" : "true"} />
      <SubmitButton listingTitle={listingTitle} pinned={!pinned} />
    </form>
    {state.message && <span role={state.result === "error" ? "alert" : "status"}>{state.message}</span>}
  </div>;
}
