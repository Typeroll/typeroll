import os from 'node:os';
import path from 'node:path';

export const APP_NAME = 'Typeroll Build Agent';

/**
 * The per-user configuration directory, the same one Electron uses for this
 * app's userData, so the window and the headless CLI find the same settings.
 */
export function configDirectory({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (env.TYPEROLL_BUILD_AGENT_HOME) return path.resolve(env.TYPEROLL_BUILD_AGENT_HOME);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_NAME);
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME);
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_NAME);
}
