import { useLayoutEffect, useRef } from "react";
import type { DecisionView } from "./useConversation";

const messages = {
  applied: "Plan updated.",
  declined: "Proposal declined.",
  stale: "The facts changed. Ask Coach Jack for a fresh review.",
  retired: "A newer message closed this proposal.",
  saving: "Saving proposal decision…",
  failed: null,
  uncertain: null,
};

export function ProposalDecisionStatus({
  decision,
  statusRef,
}: {
  decision?: DecisionView;
  statusRef?: React.Ref<HTMLParagraphElement>;
}) {
  const status = useRef<HTMLParagraphElement>(null);
  const focusResult = useRef(false);
  useLayoutEffect(() => {
    if (
      focusResult.current &&
      status.current &&
      !status.current.closest("[hidden]") &&
      document.activeElement === document.body
    )
      status.current.focus();
    focusResult.current = false;
  });
  const state = decision?.state;
  return (
    <>
      <p
        ref={(element) => {
          status.current = element;
          if (typeof statusRef === "function") return statusRef(element);
          if (statusRef) statusRef.current = element;
        }}
        className="action-status"
        role="status"
        tabIndex={-1}
      >
        {state && messages[state]}
      </p>
      {(state === "failed" || state === "uncertain") && (
        <p role="alert">Couldn’t confirm the decision.</p>
      )}
      {decision?.state === "uncertain" && (
        <button
          type="button"
          ref={(element) => {
            if (element)
              return () => {
                focusResult.current = document.activeElement === element;
              };
          }}
          onClick={decision.retry}
        >
          Retry decision
        </button>
      )}
    </>
  );
}
