/**
 * /vid-cookies — Status der YouTube-Cookies, und Entfernen.
 *
 * Das Setzen bleibt dateibasiert: ein Netscape-Export hat mehrere Zeilen und
 * ist als Chat-Argument unbrauchbar. Anzeigen und Entfernen sind dagegen genau
 * die Fälle, in denen man schnell im Chat nachsehen will.
 */
import type { TInvokerContext } from "@sharkord/plugin-sdk";
import { clearCookies, readCookiesStatus } from "../services/ytdlp-cookies";
import { ADMIN_ONLY_MESSAGE, ADMIN_PERMISSION, isPluginAdmin } from "../utils/permissions";

type PluginContextLike = {
  commands: {
    register: <TArgs = void>(command: {
      name: string;
      description?: string;
      requires?: string;
      args?: Array<{ name: string; description?: string; type: "string" | "number"; required?: boolean }>;
      ephemeral?: boolean;
      executes: (invoker: TInvokerContext, args: TArgs) => Promise<unknown>;
    }) => void;
  };
  permissions?: { userCan?: (userId: number, permission: unknown) => Promise<boolean> };
};

export const registerCookiesCommand = (ctx: PluginContextLike): void => {
  ctx.commands.register<{ action?: string }>({
    name: "vid-cookies",
    ephemeral: true,
    description: "Show or clear the YouTube cookies used for playback (admin).",
    requires: ADMIN_PERMISSION,
    args: [
      {
        name: "action",
        description: "'status' (default) or 'clear'",
        type: "string",
        required: false,
      },
    ],
    executes: async (invoker, args) => {
      if (!(await isPluginAdmin(ctx, invoker.userId))) return ADMIN_ONLY_MESSAGE;

      const action = String(args?.action ?? "status").toLowerCase();
      if (action === "clear") {
        const removed = clearCookies();
        return removed
          ? "YouTube-Cookies entfernt. Direkte Video-URLs funktionieren weiter."
          : "Es waren keine Cookies hinterlegt.";
      }

      const st = readCookiesStatus();
      if (!st.present) {
        return (
          "Keine YouTube-Cookies hinterlegt.\n" +
          "Am einfachsten in den Plugin-Einstellungen das Feld \"YouTube-Cookies\" ausfuellen\n" +
          "(Netscape-Export oder Cookie-Zeile aus den Browser-DevTools).\n" +
          "Alternativ weiterhin per Datei: ./set-cookies.sh cookies.txt"
        );
      }
      const when = st.updatedAt
        ? new Date(st.updatedAt).toISOString().slice(0, 16).replace("T", " ")
        : "?";
      return `YouTube-Cookies: ${st.entries} Eintrag/Einträge, gesetzt ${when}.`;
    },
  });
};
