/**
 * /debug_cache — Shows downloaded video/audio cache files.
 * 
 * Lists all cached video/audio files from yt-dlp downloads in debug mode.
 * Cache files are written to ~/.config/sharkord/vid-with-friends-cache/
 *
 * Referenced by: REQ-032, REQ-033
 */
import path from "path";
import { readdirSync, statSync } from "fs";
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import { ADMIN_ONLY_MESSAGE, ADMIN_PERMISSION, isPluginAdmin } from "../utils/permissions";

type PluginContextLike = {
  commands: {
    register: <TArgs = void>(command: {
      name: string;
      description?: string;
      requires?: string;
      args?: TCommandArg[];
      ephemeral?: boolean;
      executes: (invoker: TInvokerContext, args: TArgs) => Promise<unknown>;
    }) => void;
  };
  permissions?: { userCan?: (userId: number, permission: unknown) => Promise<boolean> };
  logger: {
    log: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    debug: (...args: unknown[]) => void;
  };
};

export const registerDebugCacheCommand = (ctx: PluginContextLike): void => {
  ctx.commands.register<Record<string, never>>({
    name: "vid-debug-cache",
    ephemeral: true,
    description: "List debug cache files (video/audio) for inspection",
    requires: ADMIN_PERMISSION,
    args: [],
    executes: async (invoker, _args) => {
      if (!(await isPluginAdmin(ctx, invoker.userId))) return ADMIN_ONLY_MESSAGE;
      const homeDir = process.env.HOME || process.env.USERPROFILE || process.cwd();
      const cacheDir = path.join(homeDir, ".config", "sharkord", "vid-with-friends-cache");

      try {
        const files = readdirSync(cacheDir);
        
        if (files.length === 0) {
          throw new Error(
            `Debug cache directory is empty (checked: ${cacheDir}).\n` +
            "Run /vid-watch to download a video and create cache files."
          );
        }

        // Sort by mod time (newest first)
        const fileStats = files
          .map((f: string) => {
            const fullPath = path.join(cacheDir, f);
            const stat = statSync(fullPath);
            return { name: f, bytes: stat.size, mtime: stat.mtimeMs };
          })
          .sort((a: { mtime: number }, b: { mtime: number }) => b.mtime - a.mtime);

        // Format as readable message
        const lines: string[] = [
          "📁 **Debug Cache Files** (newest first):",
          "",
        ];

        for (const file of fileStats) {
          const sizeKb = (file.bytes / 1024).toFixed(1);
          const date = new Date(file.mtime).toISOString().slice(0, 19);
          lines.push(`✅ \`${file.name}\` — ${sizeKb} KB (${date})`);
        }

        lines.push("");
        lines.push(
          "💾 **Note:** These files are cached in `./debug-cache/` (host) " +
          "and `/root/.config/sharkord/vid-with-friends-cache/` (container)."
        );
        lines.push(
          "📥 Download them from `./debug-cache/` to inspect the raw stream data."
        );

        return { response: lines.join("\n") };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(
            `Cache directory not found: ${cacheDir}\n` +
            "Create it by running /vid-watch to download a video."
          );
        }
        throw err;
      }
    },
  });
};

