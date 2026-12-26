import { createRouter, createWebHistory } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import StudioShell from "@/components/StudioShell.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/login",
      name: "login",
      component: () => import("@/views/LoginView.vue"),
      meta: { public: true },
    },
    {
      path: "/invite",
      name: "invite",
      component: () => import("@/views/InviteAcceptView.vue"),
      meta: { public: true },
    },
    {
      path: "/edit/:siteId?",
      name: "client-visual-editor",
      component: () => import("@/modules/visual-editing/VisualEditorView.vue"),
    },
    {
      path: "/visual-editor/:siteId?",
      name: "visual-editor",
      component: () => import("@/modules/visual-editing/VisualEditorView.vue"),
    },
    {
      path: "/",
      component: StudioShell,
      children: [
        {
          path: "",
          name: "dashboard",
          component: () => import("@/views/DashboardView.vue"),
        },
        {
          path: "content/:collection",
          name: "collection",
          component: () => import("@/views/CollectionView.vue"),
          props: true,
        },
        {
          path: "schema",
          name: "schema",
          component: () => import("@/views/SchemaView.vue"),
        },
        {
          path: "access",
          name: "access",
          component: () => import("@/views/AccessView.vue"),
        },
        {
          path: "sql",
          name: "sql",
          component: () => import("@/views/SqlConsoleView.vue"),
        },
        {
          path: "sandbox",
          name: "sandbox",
          component: () => import("@/views/ApiSandboxView.vue"),
        },
        {
          path: "files",
          name: "files",
          component: () => import("@/views/FilesView.vue"),
        },
        {
          path: "activity",
          name: "activity",
          component: () => import("@/views/ActivityView.vue"),
        },
        {
          path: "webhooks",
          name: "webhooks",
          component: () => import("@/views/WebhooksView.vue"),
        },
        {
          path: "flows",
          name: "flows",
          component: () => import("@/views/FlowsView.vue"),
        },
        {
          path: "settings",
          name: "settings",
          component: () => import("@/views/SettingsView.vue"),
        },
        {
          path: "settings/tokens",
          name: "settings-tokens",
          component: () => import("@/views/SettingsView.vue"),
        },
        {
          path: "settings/migrate",
          name: "settings-migrate",
          component: () => import("@/views/MigrateView.vue"),
        },
      ],
    },
    {
      path: "/:pathMatch(.*)*",
      redirect: "/",
    },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.state.checkedSession) {
    await auth.tryRestoreSession();
  }

  if (!to.meta.public && !auth.isAuthenticated.value) {
    return { name: "login", query: { redirect: to.fullPath } };
  }

  if (to.name === "login" && auth.isAuthenticated.value) {
    return { name: "dashboard" };
  }

  return true;
});
