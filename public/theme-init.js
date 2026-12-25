(function () {
  try {
    var valid = { paper: 1, obsidian: 1, midnight: 1, moss: 1, mist: 1 };
    var pref =
      localStorage.getItem("flatbase:theme") ||
      localStorage.getItem("flatbase:workspace-theme") ||
      localStorage.getItem("yunus:theme") ||
      localStorage.getItem("yunus:workspace-theme") ||
      "paper";
    var resolved =
      pref === "system"
        ? window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "obsidian"
          : "paper"
        : valid[pref]
          ? pref
          : "paper";
    document.documentElement.dataset.theme = resolved;
  } catch (e) {}
})();
