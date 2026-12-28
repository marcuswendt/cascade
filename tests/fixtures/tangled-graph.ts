/** A deterministic mess: `count` nodes strewn over one level, every fourth wired to the next three. `up` is the share of wires that run up the canvas. */
export function tangledGraph(count: number, up = 0.5) {
  let seed = 7;
  const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  const side = Math.sqrt(count) * 40;
  const nodes: { id: string; module: string; source: string; position: [number, number] }[] = [];
  const connections: [string, number, string][][] = [];
  for (let index = 0; index < count; index += 1) {
    const source = index % 4 ? nodes[index - (index % 4)]! : null;
    const y = !source ? random() * side : random() < up ? random() * source.position[1] : source.position[1] + random() * (side - source.position[1]);
    nodes.push({ id: `n${index}`, module: source ? 'cascade.geo.Transform' : 'cascade.geo.Circle', source: 'stdlib', position: [Math.round(random() * side), Math.round(y)] });
    if (source) connections.push([[source.id, 0, 'geometry'], [`n${index}`, 0, 'geometry']]);
  }
  return { version: '0.2', metadata: { name: 'Tangle' }, nodes, connections };
}
