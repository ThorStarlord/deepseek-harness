/** Pathspec construction for fixed read-only Git commands. @module */

/** Escape one repository-relative path for a Git pathspec rooted at the repository top level.
 * @param path - A repository-relative path using slash separators.
 * @returns One top-anchored pathspec that treats pathspec metacharacters in the path literally.
 */
export function readOnlyGitPathspec(path: string): string {
  const literalPath = path
    .replaceAll('\\', '\\\\')
    .replaceAll('*', '\\*')
    .replaceAll('?', '\\?')
    .replaceAll('[', '\\[')
  return `:(top)${literalPath}`
}
