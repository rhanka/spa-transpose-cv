import { rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * When the conductor relaunches the agent on a CV, the retry writes its own
 * output. If the retry derived a different output name (for instance the
 * candidate name was extracted differently), the first output would stay in
 * the session `outputs/` folder and the results listing would show two files
 * for one input. This removes that superseded file.
 *
 * The file is kept when the name did not change (the retry overwrote it) or
 * when another file of the same batch currently claims that name.
 *
 * Returns true when a file was removed.
 */
export async function removeSupersededOutput(params: {
  sessionDir: string;
  previousName: string;
  currentName: string;
  claimedByOtherFiles: ReadonlyArray<string | undefined>;
}): Promise<boolean> {
  const { sessionDir, previousName, currentName, claimedByOtherFiles } = params;
  if (!previousName || previousName === currentName) return false;
  if (claimedByOtherFiles.includes(previousName)) return false;
  await rm(join(sessionDir, 'outputs', `${previousName}.enc`), { force: true });
  return true;
}
