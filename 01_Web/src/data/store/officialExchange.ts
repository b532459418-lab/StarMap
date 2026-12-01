import { planExchange, type ExchangeScope } from '../../worldgraph/store/exchange.ts'
import type { FormalState } from '../../worldgraph/store/formal.ts'
import { jsonKey } from '../../worldgraph/store/primitives.ts'
import type { SourceDefinition, StorePolicy } from '../../worldgraph/store/types.ts'
import { V2_SOURCES, v2SourceDefinition } from './officialDefinitions.ts'

const contentTables = ['evidence', 'reviews', 'entities', 'entries', 'relations', 'anchors',
  'assets', 'sequences', 'viewItems', 'viewSettings', 'tombstones'] as const

function bootstrapV2Source(destination: FormalState, incoming: FormalState, scope?: ExchangeScope): SourceDefinition | undefined {
  if (scope?.kind !== 'library' || contentTables.some((table) => destination[table].length > 0)) return
  const id = V2_SOURCES.import
  const placeholder = destination.sources.find((source) => source.id === id)
  if (!placeholder || jsonKey({ ...placeholder, revision: 0 }) !== jsonKey(v2SourceDefinition(id))) return
  const migrated = incoming.sources.find((source) => source.id === id)
  const headers = migrated?.extensions?.v2
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return
  if (jsonKey({ ...migrated, revision: 0 }) === jsonKey(v2SourceDefinition(id, { v2: headers }))) return placeholder
}

/** An initialized, empty library can fill the official V2 metadata placeholder from a whole-library package. */
export function planOfficialExchange(destination: FormalState, incoming: FormalState, policy: StorePolicy, scope?: ExchangeScope) {
  const placeholder = bootstrapV2Source(destination, incoming, scope)
  if (!placeholder) {
    const plan = planExchange(destination, incoming, policy)
    return { ...plan, added: plan.upserts.length }
  }
  const target = { ...destination, sources: destination.sources.filter((source) => source.id !== placeholder.id) }
  const plan = planExchange(target, incoming, policy)
  const upserts = plan.upserts.map(({ table, row }) => table === 'sources' && row.id === placeholder.id
    ? { table, row: { ...row, revision: placeholder.revision + 1 } }
    : { table, row })
  return { ...plan, upserts, added: upserts.length - 1 }
}
