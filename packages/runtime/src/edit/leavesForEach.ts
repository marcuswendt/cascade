/** Why a wire may not leave a For Each. Its own file, so Studio can say the same without loading the editor. */
export function leavesForEach(source: { node: string; port: string }, box: string, output: string | undefined): string {
  return `${source.node}.${source.port} is inside ${box}, which runs once per piece, so nothing outside can read it directly. ` +
    `Wire it to ${output ? `${output}.input` : `an Output node in ${box}`} and read ${box}.geometry`;
}
