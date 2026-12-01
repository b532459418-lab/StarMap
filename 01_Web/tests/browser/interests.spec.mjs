import { test, expect, openMap, openCollection } from './helpers.mjs'
import { createBrowserFixture } from '../../scripts/browser-fixture.mjs'
import { defaultLayerId } from '../../src/data/interest/templates.ts'

const claim = (value) => ({ rank: 'normal', mainsnak: { datavalue: { value } } })
const item = (id, label, claims = {}) => ({ id, labels: { en: { value: label } }, claims })
const sampleEntities = {
  Q155653: item('Q155653', 'Before Sunrise', { P57: [claim({ id: 'Q1' })], P577: [claim({ time: '+1995-01-01T00:00:00Z' })] }),
  Q2263744: item('Q2263744', 'Sobrino de Botín', {
    P31: [claim({ id: 'Q11707' })], P625: [claim({ latitude: 40.4136, longitude: -3.7082, globe: 'http://www.wikidata.org/entity/Q2' })],
  }),
  Q132858911: item('Q132858911', '2025 Tokyo Marathon', {
    P641: [claim({ id: 'Q100348482' })], P585: [claim({ time: '+2025-03-02T00:00:00Z', precision: 11 })],
  }),
  Q1: item('Q1', 'Synthetic director'),
}

test.beforeEach(async () => { await createBrowserFixture(process.env.STARMAP_BROWSER_TEST_ROOT) })

test('Wikidata reimport keeps unselected fields and the existing visit', async ({ page }) => {
  const context = page.context()
  const id = 'Q2263744'
  const restaurant = sampleEntities[id]
  let sourceAddress = 'Original address'
  let sourceDescription = 'Original description'
  await context.route('https://www.wikidata.org/w/api.php?**', (route) => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: { entities: { [id]: {
      ...restaurant, descriptions: { en: { value: sourceDescription } },
      claims: { ...restaurant.claims, P6375: [claim({ text: sourceAddress })] },
    } } },
  }))
  await openMap(page)
  await openCollection(page)
  await page.getByRole('button', { name: 'Interests', exact: true }).click()
  const preview = async () => {
    await page.getByRole('button', { name: 'Add interest', exact: true }).click()
    const editor = page.getByRole('region', { name: 'Edit interest', exact: true })
    await editor.getByRole('combobox', { name: 'Template', exact: true }).selectOption('food')
    await editor.getByRole('button', { name: 'Fill from a link', exact: true }).click()
    await editor.getByLabel('Wikidata URL').fill('https://www.wikidata.org/wiki/' + id)
    await editor.getByRole('button', { name: 'Preview import', exact: true }).click()
    return editor
  }
  const save = async (button) => {
    const pending = page.waitForResponse((response) => response.url().endsWith('/__travelatlas/editor/interests')
      && response.request().method() === 'POST')
    await button.click()
    const response = await pending
    const body = await response.json()
    expect(response.ok(), JSON.stringify(body)).toBe(true)
    return body
  }
  const editor = await preview()
  await expect(editor.getByLabel('Address', { exact: true })).toHaveValue(sourceAddress)
  await editor.getByLabel('Opening hours', { exact: true }).fill('My original hours')
  await editor.getByRole('combobox', { name: 'Status', exact: true }).selectOption('done')
  await editor.getByLabel('Visit date', { exact: true }).fill('2026-11-08')
  await editor.getByLabel('My rating (0–5)').fill('4.5')
  await editor.getByLabel('My notes').fill('My original visit notes')
  const created = await save(editor.getByRole('button', { name: 'Save', exact: true }))
  await expect(editor).toHaveCount(0)

  sourceAddress = 'Updated source address'
  sourceDescription = 'Updated source description'
  await preview()
  const review = page.getByRole('region', { name: 'Review import changes', exact: true })
  const address = review.getByRole('checkbox', { name: 'Use source value · Address', exact: true })
  const description = review.getByRole('checkbox', { name: 'Use source value · Description', exact: true })
  await expect(review.getByRole('checkbox')).toHaveCount(2)
  await expect(review.getByText('Current: Original description', { exact: true })).toBeVisible()
  await expect(review.getByText('Source: Updated source address', { exact: true })).toBeVisible()
  await expect(address).not.toBeChecked()
  await expect(description).not.toBeChecked()
  await address.check()
  const updated = await save(review.getByRole('button', { name: 'Apply changes', exact: true }))
  expect(updated.id).toBe(created.entityId)
  await expect(review).toHaveCount(0)

  await page.close()
  const reopened = await context.newPage()
  await openMap(reopened)
  await openCollection(reopened)
  await reopened.getByRole('button', { name: 'Interests', exact: true }).click()
  await expect(reopened.locator('.interest-card')).toHaveCount(1)
  const card = reopened.locator('#interest-' + created.id)
  await expect(card).toContainText('2026-11-08')
  await expect(card).toContainText('4.5 / 5')
  await expect(card).toContainText('My original visit notes')
  await card.getByText('Details and source', { exact: true }).click()
  await expect(card.getByText(sourceAddress, { exact: true })).toBeVisible()
  await expect(card.getByText('Original description', { exact: true })).toBeVisible()
  await expect(card.getByText('My original hours', { exact: true })).toBeVisible()
  await expect(card.getByText(sourceDescription, { exact: true })).toHaveCount(0)
})

async function addFilmWithFilmingLocation(page, filmName, placeName) {
  await page.getByRole('button', { name: 'Add interest', exact: true }).click()
  const editor = page.getByRole('region', { name: 'Edit interest', exact: true })
  await editor.getByRole('combobox', { name: 'Template', exact: true }).selectOption('movie')
  await editor.getByLabel('Name', { exact: true }).fill(filmName)
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  const film = page.locator('.interest-card').filter({ has: page.getByRole('heading', { name: filmName }) })
  await film.getByText('Details and source', { exact: true }).click()
  await film.getByRole('button', { name: 'Add filming location', exact: true }).click()
  const relationEditor = page.getByRole('region', { name: 'Add filming location', exact: true })
  await relationEditor.getByRole('combobox', { name: 'Filming location', exact: true }).selectOption({ label: placeName })
  const saved = page.waitForResponse((response) => response.url().endsWith('/__travelatlas/editor/interests')
    && response.request().method() === 'POST')
  await relationEditor.getByRole('button', { name: 'Save', exact: true }).click()
  const response = await saved
  expect(response.ok(), await response.text()).toBe(true)
  await expect(relationEditor).toHaveCount(0)
  await expect(film.getByRole('button', { name: 'Edit filming location · ' + placeName })).toBeVisible()
  return film
}

test('a film relationship graph opens from and returns to film details', async ({ page }) => {
  const filmName = 'A sample film'
  const placeName = 'Reykjavik'
  await openMap(page)
  await openCollection(page)
  await page.getByRole('button', { name: 'Interests', exact: true }).click()
  const film = await addFilmWithFilmingLocation(page, filmName, placeName)
  const entry = film.getByRole('button', { name: 'Relationship graph', exact: true })
  await entry.click()

  const graph = page.getByRole('dialog', { name: 'Relationship graph', exact: true })
  const filmNode = graph.getByRole('button', { name: 'Return to film details · ' + filmName, exact: true })
  const placeNode = graph.locator('.interest-graph-node').filter({ hasText: placeName })
  await expect(graph.locator('.interest-graph-node')).toHaveCount(2)
  await expect(graph.locator('.interest-graph-edge')).toHaveCount(1)
  await expect(filmNode.getByText(filmName, { exact: true })).toBeVisible()
  await expect(placeNode.getByText(placeName, { exact: true })).toBeVisible()
  await expect(graph.locator('.interest-graph-edge')).toContainText('Filming location')
  await expect(graph.locator('.interest-graph-arrow')).toHaveText('→')
  const from = await filmNode.boundingBox()
  const to = await placeNode.boundingBox()
  expect(from.x + from.width).toBeLessThan(to.x)
  await filmNode.click()
  await expect(graph).toHaveCount(0)
  await expect(film.getByRole('button', { name: 'Edit filming location · ' + placeName })).toBeVisible()
  await expect(entry).toBeFocused()
})

test('place search combines a film and a visit across layers', async ({ page, context }) => {
  const filmName = 'A sample film'
  const foodName = 'A sample cafe'
  const specialty = 'Sample cinnamon bun'
  const placeName = 'Reykjavik'
  await openMap(page)
  await openCollection(page)
  await page.getByRole('button', { name: 'Interests', exact: true }).click()
  await addFilmWithFilmingLocation(page, filmName, placeName)

  const editor = page.getByRole('region', { name: 'Edit interest', exact: true })
  await page.getByRole('button', { name: 'Add interest', exact: true }).click()
  await editor.getByRole('combobox', { name: 'Template', exact: true }).selectOption('food')
  await editor.getByLabel('Name', { exact: true }).fill(foodName)
  await editor.getByLabel('Specialties', { exact: true }).fill(specialty)
  await editor.getByRole('combobox', { name: 'Status', exact: true }).selectOption('done')
  await editor.getByRole('combobox', { name: 'Place for this activity', exact: true }).selectOption({ label: placeName })
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.interest-card')).toHaveCount(2)

  await page.close()
  const reopened = await context.newPage()
  await openMap(reopened)
  await openCollection(reopened)
  await reopened.getByRole('button', { name: 'Interests', exact: true }).click()
  const place = reopened.getByRole('combobox', { name: 'Place', exact: true })
  const [placeId] = await place.selectOption({ label: placeName })
  const layers = reopened.getByRole('combobox', { name: 'Layer', exact: true })
  const results = reopened.getByRole('region', { name: 'Place results', exact: true })
  const cards = results.getByRole('article')
  const filmHit = cards.filter({ has: reopened.getByRole('heading', { name: filmName, exact: true }) })
  const visitHit = cards.filter({ has: reopened.getByRole('heading', { name: foodName, exact: true }) })
  await expect(cards).toHaveCount(2)
  await expect(filmHit.locator('.interest-card-layer')).toContainText('Film & TV')
  await expect(filmHit.getByText('Matched by · Filming location', { exact: true })).toBeVisible()
  await expect(visitHit.locator('.interest-card-layer')).toContainText('Food & places')
  await expect(visitHit.getByText('Matched by · Visit place', { exact: true })).toBeVisible()

  await layers.selectOption(defaultLayerId('movie'))
  await expect(cards).toHaveCount(1)
  await expect(visitHit).toHaveCount(0)
  await filmHit.getByText('View details', { exact: true }).click()
  await expect(filmHit.getByRole('button', { name: 'Edit filming location · ' + placeName })).toBeVisible()
  await expect(filmHit.getByText('No place', { exact: true })).toBeVisible()

  await layers.selectOption(defaultLayerId('food'))
  await expect(cards).toHaveCount(1)
  await expect(filmHit).toHaveCount(0)
  await visitHit.getByText('View details', { exact: true }).click()
  await expect(visitHit.getByText(specialty, { exact: true })).toBeVisible()
  await expect(place).toHaveValue(placeId)
})

test('three interests share preview, save, filtering and the map in the personal app', async ({ page }) => {
  await page.route('https://www.wikidata.org/w/api.php?**', (route) => {
    if (process.env.STARMAP_INTEREST_LIVE === '1') return route.continue()
    const ids = new URL(route.request().url()).searchParams.get('ids').split('|')
    const entities = Object.fromEntries(ids.flatMap((id) => {
      const row = sampleEntities[id === 'Q20464692' ? 'Q155653' : id]
      return row ? [[row.id, row]] : []
    }))
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { entities } })
  })
  await openMap(page)
  await openCollection(page)
  const openInterests = () => page.getByRole('button', { name: 'Interests', exact: true }).click()
  await openInterests()
  const cards = page.locator('.interest-card')
  const save = async () => {
    const answer = page.waitForResponse((response) => response.url().endsWith('/__travelatlas/editor/interests') && response.request().method() === 'POST')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const response = await answer
    const body = await response.json()
    expect(response.ok(), JSON.stringify(body)).toBe(true)
    await expect(page.getByRole('region', { name: 'Edit interest' })).toHaveCount(0)
    return body
  }
  const importItem = async (kind, id, configure) => {
    await page.getByRole('button', { name: 'Add interest', exact: true }).click()
    await page.getByRole('combobox', { name: 'Template', exact: true }).selectOption(kind)
    await page.getByRole('button', { name: 'Fill from a link' }).click()
    await page.getByLabel('Wikidata URL').fill('https://www.wikidata.org/wiki/' + id)
    await page.getByRole('button', { name: 'Preview import' }).click()
    await expect(page.getByText('Wikidata fields are ready to review before saving.')).toBeVisible()
    const name = await page.getByLabel('Name', { exact: true }).inputValue()
    expect(name).not.toBe('')
    if (configure) await configure()
    return { name, ...await save() }
  }
  const food = await importItem('food', 'Q2263744', async () => {
    await page.getByRole('region', { name: 'Edit interest' }).getByRole('combobox', { name: 'Status' }).selectOption('done')
    await page.getByLabel('My notes').fill('Test first visit')
  })
  const movie = await importItem('movie', 'Q155653', async () => {
    await page.getByRole('combobox', { name: 'Viewing place' }).selectOption({ label: 'Reykjavik' })
    await page.getByLabel('Viewing date').fill('2026-11-08')
    await page.getByLabel('My rating (0–5)').fill('4')
  })
  const race = await importItem('race', 'Q132858911', async () => {
    await page.getByRole('combobox', { name: 'Place for this activity' }).selectOption({ label: 'Nuuk' })
    await page.getByLabel('Finish time').fill('03:58:12')
  })
  expect(new Set([food.entityId, movie.entityId, race.entityId]).size).toBe(3)
  await expect(cards).toHaveCount(3)

  const duplicate = await importItem('movie', 'Q20464692')
  expect(duplicate).toMatchObject({ entityId: movie.entityId, existingMatch: true, unchanged: true })
  await expect(cards).toHaveCount(3)
  const film = page.locator('#interest-' + movie.id)
  await film.getByRole('button', { name: 'Add viewing' }).click()
  await page.getByLabel('Viewing date').fill('2026-11-09')
  const second = await save()
  await expect(page.locator('#interest-' + second.id).getByRole('button', { name: 'View on map' })).toHaveCount(0)
  await page.locator('#interest-' + food.id).getByRole('button', { name: 'Add visit' }).click()
  await page.getByLabel('Visit date').fill('2026-11-10')
  await page.getByLabel('My notes').fill('Test second visit')
  const repeat = await save()
  expect(repeat.entityId).toBe(food.entityId)

  await film.getByRole('button', { name: 'View on map' }).click()
  await expect(page.locator('.atlas-experience')).toHaveAttribute('data-page', 'map')
  await expect.poll(() => page.evaluate(() => window.__travelAtlasDebugCamera?.getCameraCommandState()))
    .toMatchObject({ source: 'place', status: 'completed' })
  await openCollectionFromMap(page)

  await page.getByRole('combobox', { name: 'Layer', exact: true }).selectOption({ label: 'Marathons' })
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('03:58:12')
  await page.getByRole('button', { name: 'Show list' }).click()
  await expect(page.locator('.interest-list .interest-card')).toHaveCount(1)
  await page.reload()
  await openInterests()
  await expect(cards).toHaveCount(5)
  await expect(page.locator('#interest-' + food.id)).toContainText('Test first visit')
  await expect(page.locator('#interest-' + repeat.id)).toContainText('Test second visit')
  await expect(film).toContainText('4 / 5')
  await expect(page.locator('#interest-' + race.id)).toContainText('03:58:12')
  await page.getByRole('button', { name: 'Want to Go', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Places you want to go', exact: true })).toBeVisible()
})

test('interest layer drag order survives reopening with the same memberships', async ({ page }) => {
  const samples = [
    { kind: 'food', layer: 'Food & places', title: sampleEntities.Q2263744.labels.en.value },
    { kind: 'movie', layer: 'Film & TV', title: sampleEntities.Q155653.labels.en.value },
    { kind: 'race', layer: 'Marathons', title: sampleEntities.Q132858911.labels.en.value },
  ].map((sample) => ({ ...sample, layerId: defaultLayerId(sample.kind) }))
  const openInterests = async (tab) => {
    await openMap(tab)
    await openCollection(tab)
    await tab.getByRole('button', { name: 'Interests', exact: true }).click()
    await expect(tab.getByRole('heading', { name: 'Interest collection', exact: true })).toBeVisible()
  }
  await openInterests(page)
  await page.evaluate(async (rows) => {
    const { writeLocalInterest } = await import('/src/data/localEditorClient.ts')
    for (const { kind, layerId, title } of rows) {
      await writeLocalInterest({ op: 'add', kind, layerId, object: { title, details: {} }, activity: { status: 'done' } })
    }
  }, samples)

  await page.getByRole('button', { name: 'Manage layers and places' }).click()
  const order = page.getByRole('list', { name: 'Layer order', exact: true })
  const rows = order.getByRole('listitem')
  const names = rows.locator('span')
  const before = samples.map(({ layer }) => layer)
  const after = [before[2], before[0], before[1]]
  await expect(names).toHaveText(before)
  await rows.last().dragTo(rows.first())
  await expect(names).toHaveText(after)
  await page.getByRole('button', { name: 'Save layer order', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Layer', exact: true }).locator('option:not([value=""])')).toHaveText(after)

  const reopened = await page.context().newPage()
  await page.close()
  try {
    await openInterests(reopened)
    const layers = reopened.getByRole('combobox', { name: 'Layer', exact: true })
    await expect(layers.locator('option:not([value=""])')).toHaveText(after)
    for (const { layerId, title } of samples) {
      await layers.selectOption(layerId)
      await expect(reopened.locator('.interest-card h3')).toHaveText([title])
    }
  } finally {
    await reopened.close()
  }
})

async function openCollectionFromMap(page) {
  await page.getByRole('navigation').getByRole('button', { name: 'Collection', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Interest collection', exact: true })).toBeVisible()
}
