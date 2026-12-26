import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { htmlToMarkdown } = require('../nuxt/lib/html-to-markdown.js')

test('a numeric reference outside Unicode text is left as written', () => {
  const md = htmlToMarkdown('<p>a &#xD800; b &#0; c &#x110000; d &#x1F600;</p>')
  assert.ok(md.includes('&#xD800;'), md)
  assert.ok(md.includes('&#0;'), md)
  assert.ok(md.includes('&#x110000;'), md)
  assert.ok(md.includes('\u{1F600}'), md)
  assert.ok(md.isWellFormed(), 'no unpaired surrogate in the output')
})

test('characters Markdown would read are escaped in text, and left alone in code', () => {
  const md = (html) => htmlToMarkdown(html)
  assert.equal(md('<p>Type *name* literally.</p>'), 'Type \\*name\\* literally.')
  assert.equal(
    md('<p>[gift](https://example.test) &lt;b&gt;</p>'),
    '\\[gift\\](https://example.test) \\<b>'
  )
  assert.equal(md('<p><code>a *b* [c] \\d</code></p>'), '`a *b* [c] \\d`')
  assert.equal(
    md('<p>Plain words, 49.99 (new) and-so-on.</p>'),
    'Plain words, 49.99 (new) and-so-on.'
  )
})

test('a paragraph that begins as a list or a heading would stays a paragraph', () => {
  assert.equal(htmlToMarkdown('<p>1. First</p>'), '1\\. First')
  assert.equal(htmlToMarkdown('<p>- not a list</p>'), '\\- not a list')
  assert.equal(htmlToMarkdown('<p># not a heading</p>'), '\\# not a heading')
  assert.equal(htmlToMarkdown('<ol><li>First</li></ol>'), '1. First')
  assert.equal(htmlToMarkdown('<p><strong>Bold</strong> start</p>'), '**Bold** start')
})

test('an emphasis its neighbours would break is written as its element', () => {
  const md = (html) => htmlToMarkdown(html)
  assert.equal(md('<p><strong>Tip:</strong>Use this.</p>'), '<strong>Tip:</strong>Use this.')
  assert.equal(md('<p><strong>Tip: </strong>Use this.</p>'), '**Tip:** Use this.')
  assert.equal(md('<p><strong>Tip:</strong> Use this.</p>'), '**Tip:** Use this.')
  assert.equal(md('<p><em>50%</em>off</p>'), '<em>50%</em>off')
  assert.equal(md('<p>say<em>"hi"</em> now</p>'), 'say<em>"hi"</em> now')
  assert.equal(md('<p>any<em>bo</em>dy</p>'), 'any*bo*dy')
  assert.equal(md('<p>(<em>50%</em>)</p>'), '(*50%*)')
  assert.equal(md('<p><strong>a</strong><strong>b</strong></p>'), '<strong>a</strong>**b**')
  assert.equal(
    md('<p><span><strong>Tip:</strong></span>Use this.</p>'),
    '<strong>Tip:</strong>Use this.'
  )
})
