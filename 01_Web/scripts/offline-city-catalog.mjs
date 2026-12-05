import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'

const data = new URL('./geonames-cities.json.gz', import.meta.url)
let catalog

function normalizeName(name) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase()
}

export async function searchOfflineCityCatalog(query, country) {
  catalog ??= readFile(data).then(buffer => JSON.parse(gunzipSync(buffer).toString('utf8')))
  const entries = (await catalog)[country.countryCode] ?? []
  const term = normalizeName(query)
  if (!term) return []
  const matches = []
  for (const row of entries) {
    const [, name, ascii, , , population, , aliases] = row
    const names = [name, ascii, ...aliases].map(normalizeName)
    const rank = names.includes(term) ? 2 : names.some(alias => alias.startsWith(term)) ? 1 : 0
    if (rank) matches.push({ row, rank, population })
  }
  return matches.sort((a, b) => b.rank - a.rank || b.population - a.population).slice(0, 8).map(({ row }) => {
    const [id, name, ascii, lat, lng, , region, aliases] = row
    const localName = /\p{Script=Han}/u.test(query)
      ? aliases.find(alias => normalizeName(alias) === term)
      : aliases.find(alias => /^\p{Script=Han}{2,12}$/u.test(alias))
    return {
      id: `geonames-${id}`, nameZh: localName ?? name, nameEn: ascii || name, lat, lng,
      countryCode: country.countryCode, detail: [region, country.nameEn, 'GeoNames'].filter(Boolean).join(' · '),
      provider: 'geonames',
    }
  })
}
