// Before the first paint: the chosen appearance, so a dark page never flashes white.
try {
  const t = localStorage.getItem("awrcap.theme");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch {}
