"use client";

import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { usePart } from "./appearance";
import { useWords } from "./words";

/** Something over the page. The browser keeps focus in it and closes it on Escape. */
export function Dialog({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const part = usePart();
  const dialog = useRef<HTMLDialogElement>(null);
  const t = useWords();
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes a dialog
    <dialog
      aria-label={label}
      {...part("mv-user-dialog")}
      onClick={(event) => {
        // The dialog itself is only hit outside what's in it.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      onClose={onClose}
      ref={dialog}
    >
      <div {...part("mv-user-panel")}>
        <button
          aria-label={t("Close")}
          {...part("mv-user-close")}
          onClick={() => dialog.current?.close()}
          type="button"
        >
          <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16">
            <path
              d="m4 4 8 8m0-8-8 8"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.5"
            />
          </svg>
        </button>
        {children}
      </div>
    </dialog>
  );
}

/**
 * Opens a menu from its button. The browser's own popover opens it, closes it
 * on Escape or a click elsewhere, and keeps it above everything. It only needs
 * placing.
 */
export function useMenu(
  button: RefObject<HTMLButtonElement | null>,
  menu: RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    const trigger = button.current;
    const popover = menu.current;
    if (!trigger || !popover) return;
    // Linked by element, not id, so it can't go wrong if the server and the
    // browser number their ids differently.
    trigger.popoverTargetElement = popover;
    const place = () => {
      const at = placeMenu(
        trigger.getBoundingClientRect(),
        { width: popover.offsetWidth, height: popover.offsetHeight },
        { width: document.documentElement.clientWidth, height: window.innerHeight },
      );
      popover.style.left = `${at.left}px`;
      popover.style.top = `${at.top}px`;
    };
    const stop = () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
    const toggled = (event: Event) => {
      stop();
      if ((event as ToggleEvent).newState !== "open") return;
      place();
      window.addEventListener("scroll", place, true);
      window.addEventListener("resize", place);
    };
    popover.addEventListener("toggle", toggled);
    return () => {
      stop();
      popover.removeEventListener("toggle", toggled);
    };
  }, [button, menu]);
}

/** Under the button, lined up with its nearer edge; above when there's no room. */
export function placeMenu(
  trigger: { left: number; right: number; top: number; bottom: number },
  menu: { width: number; height: number },
  screen: { width: number; height: number },
): { left: number; top: number } {
  const gap = 8;
  const onRight = trigger.left + trigger.right > screen.width;
  const left = onRight ? trigger.right - menu.width : trigger.left;
  const below = trigger.bottom + gap;
  const above = trigger.top - gap - menu.height;
  return {
    left: Math.max(gap, Math.min(left, screen.width - menu.width - gap)),
    top: below + menu.height > screen.height && above >= gap ? above : below,
  };
}
