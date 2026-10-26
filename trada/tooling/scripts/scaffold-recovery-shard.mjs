/** Stable disjoint partitions; the ordinary full suite keeps every boundary. */
export function selectRecoveryCases(cases,partition) {
  if(partition===undefined) return cases
  if(!/^[0-9]+\/[1-9][0-9]*$/.test(partition)) throw new Error('Invalid scaffold recovery shard')
  const [index,total]=partition.split('/').map(Number)
  if(!Number.isSafeInteger(index)||!Number.isSafeInteger(total)||index>=total||total>cases.length) throw new Error('Empty or invalid scaffold recovery shard')
  return cases.filter((_,position)=>position%total===index)
}
