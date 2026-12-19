import type { Env } from '../env';
import { newId, now } from '../ids';

export function audit(env: Env, workspaceId: string, userId: string | null, action: string, target?: string) {
  return env.DB.prepare('INSERT INTO audit_log (id, workspace_id, user_id, action, target, at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(newId('au'), workspaceId, userId, action, target ?? null, now());
}
