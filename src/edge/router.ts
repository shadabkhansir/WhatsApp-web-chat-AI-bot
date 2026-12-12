// The Worker's request router. No framework: path checks over the Fetch API. All collaborators are injected.
import { handleAccount, type AccountDeps } from "./account";
import { handleApi, type ApiDeps } from "./api";
import { handleAuth, type AuthDeps } from "./auth";
import { error } from "./http";
import { handleOperator, type OperatorDeps } from "./operator";
import { handleMetaWebhook, type WebhookDeps } from "./webhook";
import { handleWidget, type WidgetDeps } from "./widget";

export interface AppDeps {
  webhook: WebhookDeps;
  auth: AuthDeps;
  api: ApiDeps;
  widget: WidgetDeps;
  account: AccountDeps;
  operator: OperatorDeps;
  /** Static assets (owner app). Optional in tests. */
  assets?(req: Request): Promise<Response>;
  /** Content-free error hook: route label and error name only. */
  onError?(route: string, errorName: string): void;
}

export function createApp(deps: AppDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path === "/webhook/meta") return await handleMetaWebhook(req, deps.webhook);
      if (path.startsWith("/widget/")) return (await handleWidget(req, url, deps.widget)) ?? error(404, "not_found");
      if (path.startsWith("/api/auth/")) return (await handleAuth(req, path, deps.auth)) ?? error(404, "not_found");
      if (path.startsWith("/op/")) return (await handleOperator(req, url, deps.operator)) ?? error(404, "not_found");
      if (path.startsWith("/api/") || path === "/billing/webhook") {
        return (await handleAccount(req, url, deps.account)) ?? (await handleApi(req, url, deps.api)) ?? error(404, "not_found");
      }
      if (deps.assets) return await deps.assets(req);
      return error(404, "not_found");
    } catch (e) {
      // Never echo the error: it may contain message text or tokens.
      deps.onError?.(path.split("/").slice(0, 3).join("/"), e instanceof Error ? e.name : "unknown");
      return error(500, "internal_error");
    }
  };
}
