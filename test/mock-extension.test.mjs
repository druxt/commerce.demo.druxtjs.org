import test from 'node:test'
import assert from 'node:assert/strict'
import extension from '../nuxt/mock/extension.mjs'

const ORIGIN = 'http://mock.example'
const post = (n) => ({ type: 'node--article', id: `p${n}` })
const VIEW = '/jsonapi/views/blog/blog_page'

/** The recording: the blog's first page, and every post it has. */
const ask = (path, { total = 5, method = 'GET' } = {}) => {
  const asked = []
  const drupal = {
    handle: (verb, href) => {
      asked.push(href.replace(ORIGIN, ''))
      const posts = Array.from({ length: total }, (_, n) => post(n))
      const data = href.includes(VIEW) ? posts.slice(0, 2) : posts
      return {
        status: 200,
        headers: {},
        body: { data, meta: { count: data.length }, links: { self: { href } } },
      }
    },
  }
  const url = new URL(path, ORIGIN)
  const request = {
    method,
    url,
    route: url.pathname,
    query: Object.fromEntries(url.searchParams),
    headers: {},
    drupal,
  }
  const answer = extension.answer(request, () => 'recorded')
  return {
    asked,
    answer,
    body: answer.body && typeof answer.body === 'string' ? JSON.parse(answer.body) : answer.body,
  }
}
const ids = ({ data }) => data.map(({ id }) => id)
const pages = ({ links }) => Object.keys(links).sort()

test("the blog's later pages hold the posts its first leaves out", () => {
  assert.deepEqual(ids(ask(`${VIEW}?page=0`).body), ['p0', 'p1'])
  const second = ask(`${VIEW}?page=1`).body
  assert.deepEqual(ids(second), ['p2', 'p3'])
  assert.deepEqual(pages(second), ['next', 'prev', 'self'])
  assert.equal(second.links.next.href, `${ORIGIN}${VIEW}?page=2`)
  const last = ask(`${VIEW}?page=2`).body
  assert.deepEqual(ids(last), ['p4'])
  assert.deepEqual(pages(last), ['prev', 'self'])
})

test('a page is looked up without its query', () => {
  const { asked } = ask('/router/translate-path?path=/blog?page=1')
  assert.deepEqual(asked.map(decodeURIComponent), ['/router/translate-path?path=/blog'])
})

test('everything else is answered from the recording', () => {
  for (const [path, options] of [
    [VIEW],
    [`${VIEW}?page=x`],
    ['/router/translate-path?path=/blog'],
    ['/jsonapi/node/article'],
    [`${VIEW}?page=1`, { method: 'POST' }],
  ]) {
    assert.equal(ask(path, options).answer, 'recorded', path)
  }
})
