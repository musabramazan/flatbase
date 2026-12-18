/// <reference types="vite/client" />
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router";
import { useThemeStore } from "./stores/theme";
import { useErrorStore } from "./stores/errors";
import "./style.css";

useThemeStore().initTheme();

const errorStore = useErrorStore();
const app = createApp(App);

app.config.errorHandler = (err, _instance, info) => {
  errorStore.pushError(err, {
    title: "Application error",
    detail: [info ? `Source: ${info}` : null, err instanceof Error ? err.stack : String(err)]
      .filter(Boolean)
      .join("\n\n"),
  });
};

router.onError((err) => {
  const message = err instanceof Error ? err.message : String(err);
  const isChunkError =
    /dynamically imported module|Loading chunk|Failed to fetch/i.test(message);

  errorStore.setFatalError(
    isChunkError
      ? new Error("A Studio module failed to load. This usually happens after a deploy or server restart.")
      : err,
    {
      title: isChunkError ? "Studio bundle out of date" : "Navigation failed",
      detail: err instanceof Error ? err.stack ?? err.message : message,
    }
  );
});

window.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  errorStore.pushError(event.reason, {
    title: "Unhandled request error",
  });
});

window.addEventListener("error", (event) => {
  // Ignore benign ResizeObserver loop notifications from layout libraries
  if (typeof event.message === "string" && event.message.includes("ResizeObserver loop")) {
    return;
  }
  errorStore.pushError(event.error ?? event.message, {
    title: "Runtime error",
  });
});

if (import.meta.hot) {
  import.meta.hot.on("vite:error", (payload) => {
    const err = payload?.err;
    errorStore.pushError(err?.message || "Development build error", {
      title: "Dev server error",
      code: "VITE_ERROR",
      detail: [err?.loc?.file ? `File: ${err.loc.file}:${err.loc.line ?? ""}` : null, err?.frame, err?.stack]
        .filter(Boolean)
        .join("\n\n"),
      sticky: true,
    });
  });
}

app.use(router).mount("#app");
