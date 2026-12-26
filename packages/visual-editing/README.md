# @flatbase/visual-editing

Zero-dependency (~3 KB gzip) Shadow DOM click-to-edit overlay and host bridge for [Flatbase](https://flatbase.dev).

## Install

```bash
npm install @flatbase/visual-editing
```

## Client Usage (Nuxt, Next.js, Astro, Vite, HTML)

```ts
import { apply, setAttr } from "@flatbase/visual-editing";

apply({
  flatbaseUrl: "https://your-flatbase.workers.dev",
  onPreviewToken: (token) => {
    flatbase.setPreviewToken(token);
    refreshData();
  },
  onSaved: () => refreshData(),
});
```

Tag editable DOM elements with `data-flatbase`:

```ts
const attr = setAttr({
  collection: "pages",
  item: page.id,
  fields: ["headline", "subheadline"],
  label: "Hero Copy",
});
```

## Host Usage (Embed inside your own Admin App)

```ts
import { createVisualEditorHost } from "@flatbase/visual-editing/host";

const host = createVisualEditorHost({
  getIframe: () => iframeRef.value,
  allowedOrigins: ["https://your-site.com"],
  onEdit: (target) => openYourEditDrawer(target),
});
```

Full documentation: https://flatbase.dev/docs/data-and-studio/visual-editing
