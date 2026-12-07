/** 校验链接记录里的 run_dir 落在已知产品根之下，防止路径逃逸。 */
import { realpath } from 'node:fs/promises';
import { sep } from 'node:path';

export async function isRunDirAllowed(
  runDir: string,
  productRoots: string[],
): Promise<boolean> {
  let realRunDir: string;
  try {
    realRunDir = await realpath(runDir);
  } catch {
    return false;
  }
  for (const productRoot of productRoots) {
    let realRoot: string;
    try {
      realRoot = await realpath(productRoot);
    } catch {
      continue;
    }
    const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
    if (realRunDir.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}
