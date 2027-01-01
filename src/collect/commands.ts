import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Where distributions keep them; the last two are WSL's nvidia-smi and NixOS. */
const FOLDERS = ['/usr/bin', '/bin', '/usr/local/bin', '/usr/lib/wsl/lib', '/run/current-system/sw/bin'];

/** The full path of a system command. The PATH is not asked: it could lead to another program of the same name. */
export const command = (name: string): string => FOLDERS.map((folder) => join(folder, name)).find((path) => existsSync(path)) ?? join(FOLDERS[0]!, name);
