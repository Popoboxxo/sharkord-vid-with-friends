/** Shared permission layer for admin-only plugin commands. */
export const ADMIN_PERMISSION = "MANAGE_PLUGINS";
export const ADMIN_ONLY_MESSAGE = "You do not have access to this command.";

type PermissionsLike = {
  permissions?: { userCan?: (userId: number, permission: unknown) => Promise<boolean> };
};

/** Hard check next to the host `requires` gate; denies when the context cannot prove the permission. */
export async function isPluginAdmin(ctx: PermissionsLike, userId: number): Promise<boolean> {
  try {
    return (await ctx.permissions?.userCan?.(Number(userId), ADMIN_PERMISSION)) === true;
  } catch {
    return false;
  }
}
