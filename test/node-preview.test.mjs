import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The module's templates, as Nuxt writes them out with this site's options.
const template = (name) =>
  readFileSync(
    new URL(`../nuxt/vendor/druxt-node-preview/templates/${name}`, import.meta.url),
    'utf8'
  )
const load = (code) => import(`data:text/javascript,${encodeURIComponent(code)}`)
const { default: plugin } = await load(template('plugin.js').replace(/<%= .*? %>/g, '[]'))
const { default: page } = await load(
  template('DruxtNodePreviewPage.vue')
    .match(/<script>([\s\S]*)<\/script>/)[1]
    .replace(/import DruxtNodePreview from .*/, 'const DruxtNodePreview = {}')
)

const DOC = {
  data: { type: 'node--article', id: 'n1' },
  included: [{ type: 'file--file', id: 'f1' }],
}

const start = ({ baseUrl = 'https://drupal.example', hash = '' } = {}) => {
  const asked = []
  const commits = []
  let answer
  let guard
  globalThis.window = { location: { origin: 'https://shop.example', hash } }
  const app = {
    router: { beforeEach: (fn) => (guard = fn) },
    $druxt: {
      options: { baseUrl },
      axios: {
        get: (url) => {
          asked.push(url)
          return new Promise((resolve) => (answer = () => resolve({ data: DOC })))
        },
      },
    },
  }
  const store = {
    state: {},
    hasModule: () => false,
    registerModule() {},
    commit: (type, value) => commits.push([type, value]),
  }
  let preview
  plugin({ app, store }, (name, value) => (preview = value))
  const go = (from, to) => guard({ name: to }, { name: from }, () => {})
  return { preview, asked, commits, go, answer: () => answer() }
}

test('a preview is read from this site and from its Drupal', () => {
  for (const endpoint of [
    '/jsonapi/node/article/n1/preview',
    'https://shop.example/jsonapi/node/article/n1/preview',
    'https://drupal.example/jsonapi/node/article/n1/preview',
  ]) {
    const { preview, asked } = start()
    preview.fetch(endpoint)
    assert.deepEqual(asked, [endpoint])
  }
})

test('a preview address on any other host is never requested', async () => {
  for (const endpoint of [
    'https://evil.example/jsonapi/node/article/n1/preview',
    '//evil.example/preview',
    '/\\evil.example/preview',
    '\t//evil.example/preview',
    'https://drupal.example.evil.example/preview',
    'https://drupal.example@evil.example/preview',
    'http://drupal.example/preview',
    'data:application/json,{}',
    'https://',
  ]) {
    const { preview, asked } = start()
    await assert.rejects(preview.fetch(endpoint), /not on this site or its Drupal/, endpoint)
    assert.deepEqual(asked, [], endpoint)
  }
  const { preview } = start({ baseUrl: '' })
  await assert.rejects(preview.fetch('https://drupal.example/preview'), /not on this site/)
})

const open = async (tab) => {
  const vm = { $druxtNodePreview: tab.preview, document: null, entity: null, error: null }
  const mounted = page.mounted.call(vm)
  return { vm, mounted }
}

test('a preview that is answered is shown, and flushed on the way out', async () => {
  const tab = start({ hash: '#/jsonapi/node/article/n1/preview' })
  const { vm, mounted } = await open(tab)
  tab.answer()
  await mounted
  assert.equal(vm.document, DOC)
  assert.ok(tab.commits.some(([type]) => type === 'druxtNodePreview/start'))
  tab.commits.length = 0
  tab.go('druxt-node-preview', 'index')
  assert.deepEqual(
    tab.commits.map(([type]) => type),
    ['druxt/flushResource', 'druxt/flushResource', 'druxtNodePreview/stop']
  )
})

test('a preview answered after the editor has left is dropped', async () => {
  const tab = start({ hash: '#/jsonapi/node/article/n1/preview' })
  const { vm, mounted } = await open(tab)
  tab.go('druxt-node-preview', 'index')
  tab.answer()
  await mounted
  assert.equal(vm.document, null)
  assert.deepEqual(tab.commits, [])
})
