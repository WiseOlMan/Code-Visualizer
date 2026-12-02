/** Shape a server graph and git overlay into `<Graph>` props.
 *  `changed` may be the git/changes payload (`files[].graphId`) or a list of
 *  `{ id, status, additions, deletions }`.
 */
export function graphDataProps({ liveGraph, gitInfo, focusSet } = {}) {
  return {
    graph: liveGraph?.graph || null,
    endpoints: liveGraph?.endpoints || null,
    soft: !!liveGraph?.soft,
    changed: normalizeChanged(gitInfo),
    focusSet: focusSet || null,
  };
}

export function normalizeChanged(gitInfo) {
  if (!gitInfo) return null;
  if (Array.isArray(gitInfo)) {
    return {
      files: gitInfo.map((f) => ({
        graphId: f.graphId || f.id,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
      })),
    };
  }
  return gitInfo;
}
