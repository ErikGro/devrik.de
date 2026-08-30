import { Marked } from 'marked'
import { readdir, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { join, relative, dirname } from 'node:path'
import { parse } from 'yaml'

const VAULT = process.env.DIR_VAULT
if (!VAULT) {
  throw new Error('DIR_VAULT is not set — run with --env-file=.env')
}

const SKIP = new Set(['.obsidian', '.trash', '.git', 'node_modules'])
const OUTPUT_DIR = './output/html'

export type Note = {
  rel: string
  abs: string
  data: Record<string, any>
  content: string
}

async function* traverseDirectory(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP.has(e.name)) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* traverseDirectory(p)
    else if (e.name.endsWith('.md')) yield p
  }
}

const isPublished = (d: Record<string, any>) =>
  d.publish === true || (Array.isArray(d.tags) && d.tags.includes('publish'))

function parseFrontMatter(fileContent: string): { data: Record<string, any>; content: string } {
  const match = fileContent.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/)
  if (!match) return { data: {}, content: fileContent }
  const parsed = parse(match[1] ?? '', { schema: 'yaml-1.1' })
  return {
    data: parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : {},
    content: match[2] ?? '',
  }
}

const collectNotesToPublish = async (): Promise<Note[]> => {
  const notes: Note[] = []
  for await (const abs of traverseDirectory(VAULT)) {
    const { data, content } = parseFrontMatter(await readFile(abs, 'utf8'))
    if (isPublished(data)) notes.push({ rel: relative(VAULT, abs), abs, data, content })
  }
  return notes
}

// ~~~~~~~~~~~~~ EXPORT

const md = new Marked({ renderer: { html: () => '' } })

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;')
   .replace(/</g, '&lt;')
   .replace(/>/g, '&gt;')
   .replace(/"/g, '&quot;')
   .replace(/'/g, '&#39;')

const slugify = (s: string) =>
  s.normalize('NFKD')
    .replace(/ß/g, 'ss')
    .replace(/[\u0300-\u036f]/g, '')   // strip combining marks
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const outputPath = (rel: string) => {
  const parts = rel.replace(/\.md$/, '').split(/[\\/]/)
  return join(OUTPUT_DIR, ...parts.map((p) => slugify(p) || 'untitled')) + '.html'
}

const titleOf = (note: Note) =>
  String(note.data.title ?? note.rel.replace(/\.md$/, '').split(/[\\/]/).pop())

const page = (title: string, body: string) => `<!doctype html>
<html lang="${escapeHtml(String(/* per-note override */ 'en'))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body>${body}</body>
</html>
`

const renderMarkdownNotes = async (notes: Note[]) => {
  const seen = new Map<string, string>()

  for (const note of notes) {
    const path = outputPath(note.rel)

    const clash = seen.get(path)
    if (clash) {
      throw new Error(`Slug collision: "${note.rel}" and "${clash}" both map to ${path}`)
    }
    seen.set(path, note.rel)

    const body = await md.parse(note.content)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, page(titleOf(note), body), 'utf8')
  }
}

const notes = await collectNotesToPublish()
await rm(OUTPUT_DIR, { recursive: true, force: true })
await renderMarkdownNotes(notes)
