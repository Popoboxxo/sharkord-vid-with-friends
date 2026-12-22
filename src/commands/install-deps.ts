/**
 * /vid-install-deps — installs ffmpeg and yt-dlp into the plugin data
 * directory (bin/), but only after the admin armed the install gate in the
 * settings. Default URLs and SHA-256 values are pre-filled there.
 */
import type { TInvokerContext } from "@sharkord/plugin-sdk";
import { installAllDependencies, isInstallArmed } from "../services/dependency-install";
import { ADMIN_ONLY_MESSAGE, ADMIN_PERMISSION, isPluginAdmin } from "../utils/permissions";

type SettingsLike = { get: (key: string) => unknown; set: (key: string, value: string) => void };

type ContextLike = {
  dataPath: string;
  logger?: { log?: (message: string) => void; error?: (message: string) => void };
  commands: {
    register: <TArgs = void>(command: {
      name: string;
      description?: string;
      requires?: string;
      ephemeral?: boolean;
      args?: Array<{ name: string; description?: string; type: "string" | "number"; required?: boolean }>;
      executes: (invoker: TInvokerContext, args: TArgs) => Promise<unknown>;
    }) => void;
  };
  permissions: { userCan: (userId: number, permission: unknown) => Promise<boolean> };
  /** Test hook: replaces global fetch for the download. */
  fetchImpl?: typeof fetch;
};

export const INSTALL_GATE_HELP =
  'Nicht entsperrt: In den Plugin-Einstellungen das Feld "Dependencies installieren" (dependencyInstall) ' +
  'auf "install" setzen, dann /vid-install-deps erneut ausfuehren. Die empfohlenen Download-URLs und ' +
  "SHA-256-Werte sind dort bereits hinterlegt.";

export const registerInstallDepsCommand = (ctx: ContextLike, settings: SettingsLike): void => {
  ctx.commands.register<Record<string, never>>({
    name: "vid-install-deps",
    description: "Install ffmpeg and yt-dlp into the plugin data directory after checking URL, SHA-256 and version (admin).",
    requires: ADMIN_PERMISSION,
    ephemeral: true,
    executes: async (invoker) => {
      if (!(await isPluginAdmin(ctx, invoker.userId))) return ADMIN_ONLY_MESSAGE;
      if (!isInstallArmed(settings.get("dependencyInstall"))) return INSTALL_GATE_HELP;

      const result = await installAllDependencies({
        dataDir: ctx.dataPath,
        ffmpegUrl: String(settings.get("ffmpegDownloadUrl") ?? ""),
        ffmpegSha256: String(settings.get("ffmpegDownloadSha256") ?? ""),
        ytDlpUrl: String(settings.get("ytDlpDownloadUrl") ?? ""),
        ytDlpSha256: String(settings.get("ytDlpDownloadSha256") ?? ""),
        fetchImpl: ctx.fetchImpl,
        timeoutMs: Math.max(1, Math.min(60, Number(settings.get("ffmpegTimeoutMin") ?? 10) || 10)) * 60_000,
      });
      if (result.ok) {
        try {
          settings.set("dependencyInstall", "");
        } catch {
          // Host refused the write: the admin can clear the gate by hand.
        }
        ctx.logger?.log?.(`[sharkord-vid-with-friends] Dependencies installiert: ${result.lines.join(" | ")}`);
        return [
          "Dependencies installiert (geprueft: HTTPS, SHA-256, Testlauf -version):",
          ...result.lines.map((line) => `• ${line}`),
          "",
          'Das Freigabefeld "dependencyInstall" wurde wieder geleert.',
        ].join("\n");
      }
      ctx.logger?.error?.(`[sharkord-vid-with-friends] Dependency-Installation fehlgeschlagen: ${result.lines.join(" | ")}`);
      return [
        "Installation fehlgeschlagen:",
        ...result.lines.map((line) => `• ${line}`),
        "",
        "Das Freigabefeld bleibt gesetzt; Einstellungen pruefen und /vid-install-deps erneut ausfuehren.",
      ].join("\n");
    },
  });
};
