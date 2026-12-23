import fsPromises from 'node:fs/promises';
import path from 'node:path';

/**
 * Write a file atomically: write to a temp file in the same directory, then
 * rename over the target. On failure the temp file is removed and any existing
 * target is left untouched.
 */
export async function writeFileAtomic(target, data, fs = fsPromises) {
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, target);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}
