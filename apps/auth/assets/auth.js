// Multivrs Auth hosted pages: small enhancements on top of plain HTML forms.
// Every page works without this file.
(() => {
  document.documentElement.classList.add("js");

  const ready = (fn) =>
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn();

  ready(() => {
    // Show or hide a password.
    for (const button of document.querySelectorAll("[data-reveal]")) {
      const input = document.getElementById(button.dataset.reveal);
      if (!input) continue;
      button.addEventListener("click", () => {
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        button.setAttribute("aria-pressed", String(!showing));
        button.setAttribute("aria-label", showing ? "Show password" : "Hide password");
        input.focus({ preventScroll: true });
      });
    }

    // One submit per form, with a spinner on the button that was pressed.
    for (const form of document.querySelectorAll("form")) {
      form.addEventListener("submit", (event) => {
        if (form.dataset.busy) {
          event.preventDefault();
          return;
        }
        form.dataset.busy = "1";
        const button = event.submitter || form.querySelector("[type=submit]");
        if (button) {
          button.classList.add("is-loading");
          button.setAttribute("aria-busy", "true");
        }
        // Unstick if the page comes back from the back/forward cache.
        window.addEventListener("pageshow", () => {
          delete form.dataset.busy;
          button?.classList.remove("is-loading");
          button?.removeAttribute("aria-busy");
        }, { once: true });
      });
    }
    for (const link of document.querySelectorAll("a.provider")) {
      link.addEventListener("click", () => link.classList.add("is-loading"));
    }

    // Six boxes over one real input, so autofill, paste and screen readers
    // all see a normal one-time-code field.
    for (const box of document.querySelectorAll("[data-otp]")) {
      const input = box.querySelector("input");
      const slots = [...box.querySelectorAll(".slot")];
      if (!input || slots.length !== 6) continue;
      box.classList.add("ready");
      const render = () => {
        const digits = input.value.replace(/\D/g, "").slice(0, 6);
        if (digits !== input.value) input.value = digits;
        slots.forEach((slot, index) => {
          const had = slot.textContent;
          slot.textContent = digits[index] || "";
          slot.classList.toggle("filled", Boolean(digits[index]));
          if (!had && digits[index]) {
            slot.classList.remove("filled");
            void slot.offsetWidth;
            slot.classList.add("filled");
          }
          const active = index === Math.min(digits.length, 5);
          slot.classList.toggle("active", active);
          slot.classList.toggle("caret", active && digits.length < 6);
        });
        box.classList.remove("invalid");
        return digits;
      };
      input.addEventListener("input", () => {
        const digits = render();
        if (digits.length === 6 && box.dataset.otp === "submit") {
          const form = input.form;
          if (form && !form.dataset.busy) form.requestSubmit(form.querySelector("[type=submit]"));
        }
      });
      input.addEventListener("focus", () => box.classList.add("focused"));
      input.addEventListener("blur", () => box.classList.remove("focused"));
      // Keep the caret at the end: the boxes fill left to right.
      input.addEventListener("keyup", () => input.setSelectionRange(input.value.length, input.value.length));
      if (box.dataset.invalid) box.classList.add("invalid");
      render();
      if (document.activeElement === input) box.classList.add("focused");
    }

    // "Send a new code" waits out the cooldown the server enforces.
    for (const button of document.querySelectorAll("[data-countdown]")) {
      const label = button.querySelector("[data-label]") || button;
      const original = label.textContent;
      let left = Number(button.dataset.countdown);
      if (!left) continue;
      button.disabled = true;
      const tick = () => {
        if (left <= 0) {
          button.disabled = false;
          label.textContent = original;
          return;
        }
        label.textContent = `${original} in ${left}s`;
        left -= 1;
        setTimeout(tick, 1000);
      };
      tick();
    }

    // Live strength and length check for new passwords.
    for (const meter of document.querySelectorAll("[data-meter]")) {
      const input = document.getElementById(meter.dataset.meter);
      const rule = document.querySelector(`[data-rule-for="${meter.dataset.meter}"]`);
      const min = Number(meter.dataset.min || 8);
      if (!input) continue;
      const update = () => {
        const value = input.value;
        let score = 0;
        if (value.length >= min) score += 1;
        if (value.length >= min + 4) score += 1;
        if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 0.5;
        if (/\d/.test(value)) score += 0.5;
        if (/[^A-Za-z0-9]/.test(value)) score += 0.5;
        if (/^(.)\1+$/.test(value)) score = 1;
        meter.dataset.score = value ? String(Math.max(1, Math.min(4, Math.round(score)))) : "0";
        rule?.classList.toggle("ok", value.length >= min);
      };
      input.addEventListener("input", update);
      update();
    }

    // Opening a section puts the cursor in its first field.
    for (const fold of document.querySelectorAll("details.fold")) {
      fold.addEventListener("toggle", () => {
        if (fold.open) fold.querySelector(".fold-body input:not([type=hidden])")?.focus();
      });
    }

    // Destructive buttons wait for the typed confirmation.
    for (const button of document.querySelectorAll("[data-confirm]")) {
      const input = document.getElementById(button.dataset.confirm);
      if (!input) continue;
      const word = button.dataset.word || "delete";
      const update = () => {
        button.disabled = input.value.trim().toLowerCase() !== word;
      };
      input.addEventListener("input", update);
      update();
    }
  });
})();
