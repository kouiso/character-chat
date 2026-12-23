import { useEffect, useSyncExternalStore } from "react";

import { currentToast, dismissToast, flushReloadToast, subscribeToast } from "../lib/toast";

import "./toast.css";

const serverToast = () => null;

// modal のシートが開いていても隠れんよう、top layer へ上げる
const raise = (element: HTMLDivElement | null) => {
  if (element && typeof element.showPopover === "function") element.showPopover();
};

export const ToastHost = () => {
  const toast = useSyncExternalStore(subscribeToast, currentToast, serverToast);
  useEffect(flushReloadToast, []);
  if (!toast) return null;
  return (
    <div key={toast.key} ref={raise} popover="manual" className="v2-toast" role="status">
      <span className="v2-toast-text">{toast.text}</span>
      {toast.action && (
        <button
          type="button"
          className="v2-toast-action"
          onClick={() => {
            const run = toast.action?.run;
            dismissToast();
            run?.();
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
};
