// Installing the page as an app. The browser announces early that this is possible, often before the drive is open.

let prompt = null;
let tell = () => {};

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  prompt = event;
  tell();
});
window.addEventListener("appinstalled", () => { prompt = null; tell(); });

/** Shows the button whenever the app can be installed. */
export function offerInstalling(button) {
  tell = () => { button.hidden = !prompt; };
  tell();
  button.addEventListener("click", async () => {
    await prompt.prompt();
    prompt = null; // it can be used only once
    tell();
  });
}
