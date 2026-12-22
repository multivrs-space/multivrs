// Multivrs Auth hosted pages: small enhancements on top of plain HTML forms.
// Pages work without this file, except where the app asks for proof that
// someone isn't a bot, and for passkeys.
(() => {
  document.documentElement.classList.add("js");

  // The page's language, for the few things said from here.
  const words = JSON.parse(document.getElementById("words")?.textContent || "{}");
  const say = (english) => words[english] || english;

  const ready = (fn) =>
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn();

  // Passkeys. The server deals in base64url, browsers in bytes.
  const toBytes = (text) =>
    Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const toText = (buffer) =>
    btoa(String.fromCharCode(...new Uint8Array(buffer)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

  const post = async (path, body) => {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || say("Something went wrong. Try again."));
    return answer;
  };

  // People close the browser's own prompt all the time; that isn't an error.
  const dismissed = (error) => error.name === "NotAllowedError" || error.name === "AbortError";

  const showError = (root, message) => {
    const banner = root.querySelector(".banner.error");
    banner.querySelector("span").textContent = message || "";
    banner.hidden = !message;
  };

  const busy = (button, on) => {
    button.classList.toggle("is-loading", on);
    button.disabled = on;
  };

  const signInWithPasskey = async (root, how) => {
    const { csrf, returnTo } = root.dataset;
    const { token, options } = await post("/passkeys/sign-in/start", { csrf });
    const publicKey = { ...options.publicKey, challenge: toBytes(options.publicKey.challenge) };
    publicKey.allowCredentials = (publicKey.allowCredentials || []).map((c) => ({ ...c, id: toBytes(c.id) }));
    const found = await navigator.credentials.get({ publicKey, ...how });
    const { response } = found;
    const { redirect } = await post("/passkeys/sign-in/finish", {
      csrf,
      token,
      return_to: returnTo,
      credential: {
        id: found.id,
        rawId: toText(found.rawId),
        type: found.type,
        response: {
          authenticatorData: toText(response.authenticatorData),
          clientDataJSON: toText(response.clientDataJSON),
          signature: toText(response.signature),
          userHandle: response.userHandle ? toText(response.userHandle) : null,
        },
      },
    });
    location.assign(redirect);
  };

  const addPasskey = async (form) => {
    const csrf = form.elements.csrf.value;
    const answer = await post("/account/passkeys/start", {
      csrf,
      current_password: form.elements.current_password?.value,
    });
    // Sent back to sign in, or told the password was wrong.
    if (answer.redirect) return location.assign(answer.redirect);
    const options = answer.options.publicKey;
    const made = await navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: toBytes(options.challenge),
        user: { ...options.user, id: toBytes(options.user.id) },
        excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: toBytes(c.id) })),
      },
    });
    const { redirect } = await post("/account/passkeys/finish", {
      csrf,
      token: answer.token,
      credential: {
        id: made.id,
        rawId: toText(made.rawId),
        type: made.type,
        response: {
          attestationObject: toText(made.response.attestationObject),
          clientDataJSON: toText(made.response.clientDataJSON),
        },
      },
    });
    location.assign(redirect);
  };

  const passkeys = () => {
    const supported = Boolean(window.PublicKeyCredential && navigator.credentials);
    for (const form of document.querySelectorAll("form[data-passkey-add]")) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const button = form.querySelector("[type=submit]");
        showError(form);
        busy(button, true);
        try {
          if (!supported) throw new Error(say("This browser doesn't support passkeys."));
          await addPasskey(form);
        } catch (error) {
          busy(button, false);
          delete form.dataset.busy;
          if (error.name === "InvalidStateError") {
            showError(form, say("This device already has a passkey for your account."));
          } else if (!dismissed(error)) {
            showError(form, error.message);
          }
        }
      });
    }

    const root = document.querySelector("[data-passkey-sign-in]");
    if (!root || !supported) return;
    root.hidden = false;
    const button = root.querySelector("button");
    let waiting = new AbortController();
    button.addEventListener("click", async () => {
      // Only one request may be open: the prompt replaces the suggestion.
      waiting.abort();
      waiting = new AbortController();
      showError(root);
      busy(button, true);
      try {
        await signInWithPasskey(root, { signal: waiting.signal });
      } catch (error) {
        busy(button, false);
        if (!dismissed(error)) showError(root, error.message);
      }
    });
    // Where the browser can, suggest passkeys among the email suggestions.
    if (document.querySelector("input[autocomplete~=webauthn]")) {
      PublicKeyCredential.isConditionalMediationAvailable?.().then(async (available) => {
        if (!available) return;
        try {
          await signInWithPasskey(root, { mediation: "conditional", signal: waiting.signal });
        } catch (error) {
          if (!dismissed(error)) showError(root, error.message);
        }
      });
    }
  };

  // Proof of work: find the number whose hash the server named. Nobody has to
  // click anything; it takes a moment while the button shows its spinner.
  const solve = async () => {
    const response = await fetch("/challenge");
    const { salt, target, numbers, signature } = await response.json();
    const encoder = new TextEncoder();
    const hex = (buffer) =>
      Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const together = 1000;
    for (let from = 0; from < numbers; from += together) {
      const hashes = await Promise.all(
        Array.from({ length: Math.min(together, numbers - from) }, (_, at) =>
          crypto.subtle.digest("SHA-256", encoder.encode(salt + (from + at))),
        ),
      );
      const at = hashes.findIndex((hash) => hex(hash) === target);
      if (at >= 0) return JSON.stringify({ salt, number: from + at, signature });
    }
    return "";
  };

  const proofs = () => {
    for (const input of document.querySelectorAll("[data-proof]")) {
      const form = input.form;
      let solving;
      form.addEventListener("submit", (event) => {
        if (input.value) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (solving) return;
        const button = event.submitter || form.querySelector("[type=submit]");
        button?.classList.add("is-loading");
        solving = solve()
          .catch(() => "")
          .then((proof) => {
            solving = undefined;
            // Without one the server says what to do.
            input.value = proof || "none";
            form.requestSubmit(button);
          });
      });
      // Each works once, so a page that comes back needs another.
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) input.value = "";
      });
    }
  };

  ready(() => {
    proofs();

    // Show or hide a password.
    for (const button of document.querySelectorAll("[data-reveal]")) {
      const input = document.getElementById(button.dataset.reveal);
      if (!input) continue;
      button.addEventListener("click", () => {
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        button.setAttribute("aria-pressed", String(!showing));
        button.setAttribute("aria-label", showing ? say("Show password") : say("Hide password"));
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

    // Copy a key or a set of codes.
    for (const button of document.querySelectorAll("[data-copy]")) {
      const label = button.querySelector("span");
      const original = label.textContent;
      button.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(button.dataset.copy);
          label.textContent = say("Copied");
        } catch {
          label.textContent = say("Couldn't copy");
        }
        setTimeout(() => {
          label.textContent = original;
        }, 1600);
      });
    }

    // A link opened in the browser that asked for it goes straight through.
    document.querySelector("form[data-at-once]")?.requestSubmit();

    passkeys();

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
