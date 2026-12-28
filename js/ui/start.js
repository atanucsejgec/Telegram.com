// The page before the drive is open: how far the drive is, what went wrong, and the login.
import { createClient } from "../client.js";
import { explainError } from "../retry.js";
import { PhoneLogin, parseCredentials, parsePhone, reach, readCredentials, saveCredentials, signInBot } from "../session.js";
import { $, $$, html, icon, render } from "./dom.js";
import { openGuide } from "./guide.js";
import { showFormError } from "./layers.js";
import { Mosaic } from "./mosaic.js";

const SLOW = 10_000; // ms until the page admits that this takes longer than usual
const FADE = 320;    // ms, as in start.css

export class StartScreen {
  #root = $("#start");
  #body = $("#start-body");
  #mosaic = new Mosaic($("#mosaic"));
  #timer = null;

  /**
   * Shows what is going on, and the logo as complete as the drive is ready.
   * @param {number} progress from 0 to 1
   * @param {() => { title: string, text: string, choices: { label: string, run: () => void }[] }} [whenSlow]
   */
  opening(text, progress, whenSlow) {
    this.#show("opening", html`<p class="start-status" role="status">${text}</p>`, progress);
    if (whenSlow) this.#timer = setTimeout(() => this.problem(whenSlow(), progress), SLOW);
  }

  /** Something needs a decision. The first choice is the main one. */
  problem({ title, text, choices }, progress = 0.3) {
    this.#show("opening", html`
      <section class="start-problem" role="alert"><h2>${title}</h2><p>${text}</p>
        <div class="start-buttons">${choices.map(({ label }, i) => html`<button class="button ${i === 0 && "main"}">${label}</button>`)}</div>
      </section>`, progress);
    $$("button", this.#body).forEach((button, i) => button.addEventListener("click", choices[i].run));
  }

  /**
   * Shows a form until `submit` succeeds, and resolves to its result. An error is shown in the form.
   * The Back button of a form resolves to null.
   */
  form(markup, submit) {
    this.#show("form", html`<form class="login" novalidate>${markup}</form>`, 1);
    const form = $("form", this.#body), button = $("[type=submit]", form);
    return new Promise((resolve) => {
      let isBusy = false;
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (isBusy) return;
        isBusy = true;
        const label = button.textContent;
        button.textContent = button.dataset.busy || "One moment…";
        button.setAttribute("aria-disabled", "true");
        $(".form-error", form)?.remove();
        try {
          resolve(await submit(new FormData(form, event.submitter)));
        } catch (error) {
          console.warn("Login:", error);
          showFormError(form, explainError(error));
        }
        isBusy = false;
        button.textContent = label;
        button.removeAttribute("aria-disabled");
      });
      $("[data-back]", form)?.addEventListener("click", () => resolve(null));
    });
  }

  /** Lets the logo finish, and gives way to the drive behind it. */
  async close() {
    clearTimeout(this.#timer);
    this.#root.classList.add("leaving");
    await new Promise((resolve) => { setTimeout(resolve, FADE); });
    this.#root.hidden = true;
    render(this.#body, "");
  }

  #show(step, markup, progress) {
    clearTimeout(this.#timer);
    this.#root.hidden = false;
    this.#root.dataset.step = step;
    render(this.#body, markup);
    this.#mosaic.progress = progress;
    $("[autofocus]", this.#body)?.focus();
    for (const eye of $$("[data-reveal]", this.#body)) {
      eye.addEventListener("click", () => {
        const input = eye.previousElementSibling, isHidden = input.type === "password";
        input.type = isHidden ? "text" : "password";
        eye.title = isHidden ? "Hide" : "Show";
        render(eye, icon(isHidden ? "eye-off" : "eye", eye.title));
      });
    }
  }
}

// ==================== FIELDS ====================

const field = (label, name, { hint, attributes = html`` } = {}) => html`
  <label class="field"><span>${label}</span><input name="${name}" autocapitalize="off" spellcheck="false" ${attributes}>${hint && html`<small>${hint}</small>`}</label>`;

const secretField = (label, name, attributes) => html`
  <label class="field"><span>${label}</span><span class="with-button"><input name="${name}" type="password" autocapitalize="off" spellcheck="false" ${attributes}>
    <button type="button" class="icon-button" data-reveal title="Show">${icon("eye", "Show")}</button></span></label>`;

const channelField = (value, hint) => field("Storage channel", "channel", {
  hint, attributes: html`value="${value}" placeholder="-1001234567890 or @name" autocomplete="off"`,
});

// ==================== LOGIN ====================

/**
 * Leads through the login.
 * @param {StartScreen} screen
 * @param {{ storage: Storage, env: object, message?: string }} options
 * @returns {Promise<{ client, isBot: boolean, channel: string }>} a client that is signed in
 */
export async function logIn(screen, { storage, env, message }) {
  const typed = { kind: "phone", phone: "", channel: "" };
  for (;;) {
    const started = await askForAccount(screen, { storage, env, message, typed });
    if (!started.login || await askForCode(screen, started)) return started;
    message = null;
    await started.client.destroy().catch(() => {});
  }
}

function askForAccount(screen, { storage, env, message, typed }) {
  const { apiId, apiHash, isBuiltIn } = readCredentials(storage, env);
  const result = screen.form(html`
    <div class="tabs" role="radiogroup" aria-label="How to log in">
      <label><input type="radio" name="kind" value="phone" ${typed.kind === "phone" && html`checked`}><span>${icon("user")}Phone number</span></label>
      <label><input type="radio" name="kind" value="bot" ${typed.kind === "bot" && html`checked`}><span>${icon("robot")}Bot token</span></label>
    </div>
    ${message && html`<p class="notice warning">${icon("warning")}<span>${message}</span></p>`}
    ${!isBuiltIn && html`<details class="fold credentials" ${!(apiId && apiHash) && html`open`}>
      <summary>API ID and hash</summary>
      <p>They tell Telegram which app is connecting. <button type="button" class="link" data-guide="1">Where to get them</button></p>
      ${field("API ID", "apiId", { attributes: html`value="${apiId}" inputmode="numeric" placeholder="1234567" autocomplete="off"` })}
      ${field("API hash", "apiHash", { attributes: html`value="${apiHash}" placeholder="32 digits and letters" autocomplete="off"` })}
    </details>`}
    <fieldset data-kind="phone">
      ${field("Phone number", "phone", { hint: "With the country code. Telegram sends a login code to your app.", attributes: html`value="${typed.phone}" type="tel" placeholder="+91 98765 43210" autocomplete="tel"` })}
      <details class="fold" ${typed.channel && html`open`}>
        <summary>Store files in a channel instead</summary>
        ${channelField(typed.channel, "Without a channel your files go to Saved Messages.")}
      </details>
    </fieldset>
    <fieldset data-kind="bot">
      ${secretField("Bot token", "token", html`placeholder="123456789:AAE…" autocomplete="off"`)}
      ${channelField(typed.channel, "The bot must be an administrator there. Bots can't delete messages older than 48 hours.")}
    </fieldset>
    <button type="submit" class="button main wide" data-busy="Connecting…">Continue</button>
    <p class="login-help"><button type="button" class="link" data-guide="0">Setup guide</button></p>`,
  async (values) => {
    const kind = values.get("kind"), isBot = kind === "bot";
    const credentials = isBuiltIn ? { apiId, apiHash } : parseCredentials(values.get("apiId"), values.get("apiHash"));
    Object.assign(typed, { kind, phone: values.get("phone") || typed.phone, channel: values.get("channel").trim() });
    if (isBot && !typed.channel) throw new Error("A bot needs a channel to store files in. Enter the channel's ID or @username.");
    const phone = isBot ? null : parsePhone(values.get("phone"));

    const client = createClient(credentials);
    try {
      await reach(client);
      if (isBot) await signInBot(client, credentials, values.get("token"));
      const login = isBot ? null : new PhoneLogin(client, credentials);
      const sent = await login?.sendCode(phone);
      if (!isBuiltIn) saveCredentials(storage, credentials);
      return { client, isBot, channel: typed.channel, login, sent, phone };
    } catch (error) {
      client.destroy().catch(() => {});
      throw error;
    }
  });

  const form = $("form.login"), kinds = $$("fieldset[data-kind]", form);
  const showKind = () => { for (const part of kinds) part.hidden = part.disabled = part.dataset.kind !== new FormData(form).get("kind"); };
  form.addEventListener("change", showKind);
  form.addEventListener("click", ({ target }) => { const button = target.closest("[data-guide]"); if (button) openGuide(Number(button.dataset.guide)); });
  showKind();
  return result;
}

/** Resolves to true when the account is signed in, or to null if the user goes back. */
async function askForCode(screen, { login, sent, phone }) {
  let notice = null;
  for (;;) {
    const { text, length, canResend, isText } = sent;
    const answer = screen.form(html`
      <h2>Enter the code</h2>
      <p>${text}</p>
      <p class="login-number">${phone} <button type="button" class="link" data-back>Change</button></p>
      ${field(isText ? "Code or word" : "Login code", "code", { attributes: html`class="code" autocomplete="one-time-code" autofocus ${!isText && html`inputmode="numeric"`}` })}
      ${notice && html`<p class="notice">${icon("info")}<span>${notice}</span></p>`}
      <button type="submit" class="button main wide" data-busy="Checking…">Log in</button>
      ${canResend && html`<p class="login-help"><button type="submit" class="link" name="resend" value="1">Send the code another way</button></p>`}`,
    async (values) => {
      if (values.get("resend")) return { resent: await login.resend() };
      if (!values.get("code").trim()) throw new Error("Enter the code Telegram sent you.");
      return login.submitCode(values.get("code"));
    });
    const input = $("input.code");
    input.addEventListener("input", () => {
      if (!isText && length && input.value.replace(/\D/g, "").length === length) input.form.requestSubmit();
    });

    const result = await answer;
    if (result?.resent) {
      sent = result.resent;
      notice = "A new code is on its way.";
      continue;
    }
    return result && (!result.needsPassword || askForPassword(screen, login, result.hint));
  }
}

const askForPassword = (screen, login, hint) => screen.form(html`
  <h2>2-step verification</h2>
  <p>Your account has an extra password. Enter it to finish logging in.</p>
  ${secretField("Password", "password", html`autocomplete="current-password" autofocus`)}
  ${hint && html`<p class="login-hint">Your hint: ${hint}</p>`}
  <button type="submit" class="button main wide" data-busy="Checking…">Log in</button>
  <p class="login-help"><button type="button" class="link" data-back>Back</button></p>`,
async (values) => {
  if (!values.get("password")) throw new Error("Enter your password.");
  await login.submitPassword(values.get("password"));
  return true;
});

/**
 * Lets the user correct the storage channel after the login.
 * @param {(channel: string) => Promise<T>} open throws if the channel can't be used
 * @returns {Promise<T | null>} null to log in with another account
 * @template T
 */
export const askForStorage = (screen, { channel, isBot, message }, open) => {
  const result = screen.form(html`
    <h2>Choose where to store files</h2>
    <p class="notice warning">${icon("warning")}<span>${message}</span></p>
    ${channelField(channel, isBot ? "The bot must be an administrator there." : "Leave this empty to store your files in Saved Messages.")}
    <button type="submit" class="button main wide" data-busy="Looking for the channel…">Open the drive</button>
    <p class="login-help"><button type="button" class="link" data-back>Log in with another account</button></p>`,
  (values) => open(values.get("channel").trim()));
  $("form.login input").focus();
  return result;
};
