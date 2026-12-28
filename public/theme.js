// Runs before the page is painted, so that a chosen appearance doesn't flash. Without a choice the system decides.
// Written for old browsers as well: they can't run the app, but they can say so.
(function () {
  try {
    var mode = localStorage.getItem("tgDriveTheme");
    if (mode === "light" || mode === "dark") document.documentElement.dataset.mode = mode;
  } catch (error) { /* storage is blocked */ }

  var isNewEnough = typeof CSS === "object" && CSS.supports("color", "light-dark(red, red)") && "popover" in HTMLElement.prototype;
  if (!isNewEnough) document.addEventListener("DOMContentLoaded", function () { document.getElementById("too-old").hidden = false; });
})();
