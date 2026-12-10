// Markdown 与 GitHub HTML <img> 图片的统一解析与归一化（单一真相源）
//
// 职责：
// - normalizeIssueBody: 将 HTML <img ...> 归一化为标准 Markdown ![alt](src)
// - extractImageUrls: 统一提取所有合法 http(s) 图片 URL
// - extractText: 剥离所有图片（Markdown 与 HTML <img>）后返回纯文本
// - hasImage: 判断正文是否包含合法 http(s) 图片

const HTML_IMG_TAG_REGEX = /<img(?=\s|\/?>)(?:"[^"]*"|'[^']*'|[^'">])*>/gi
const HTML_ATTR_REGEX =
  /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

const MARKDOWN_IMAGE_HTTP_REGEX =
  /!\[(?:\\.|[^\]\r\n])*\]\((https?:\/\/[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/gi
const MARKDOWN_IMAGE_ANY_REGEX = /!\[(?:\\.|[^\]\r\n])*\]\([^)\r\n]*\)/g

/**
 * 仅对非代码区域（跳过围栏代码块 ```/~~~ 与行内代码 `...`）执行变换，
 * 代码区域内的字节原样保留。
 */
function transformOutsideCode(
  input: string,
  transform: (plainSegment: string) => string,
): string {
  const len = input.length
  let i = 0
  let plainStart = 0
  const chunks: string[] = []

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      chunks.push(transform(input.slice(plainStart, end)))
    }
  }

  while (i < len) {
    // 1. 检查行首围栏代码块（``` 或 ~~~）
    if (i === 0 || input[i - 1] === '\n') {
      const nextNl = input.indexOf('\n', i)
      const lineEnd = nextNl === -1 ? len : nextNl + 1
      const line = input.slice(i, lineEnd)
      const fenceMatch =
        /^[ ]{0,3}(`{3,})[^`\r\n]*\r?\n?$/.exec(line) ||
        /^[ ]{0,3}(~{3,})[^\r\n]*\r?\n?$/.exec(line)

      if (fenceMatch) {
        flushPlain(i)
        const fenceChar = fenceMatch[1][0]
        const fenceLen = fenceMatch[1].length
        const closeFenceRegex = new RegExp(
          `^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*\\r?\\n?$`,
        )

        let pos = lineEnd
        let blockEnd = len
        while (pos < len) {
          const nl = input.indexOf('\n', pos)
          const currEnd = nl === -1 ? len : nl + 1
          const currLine = input.slice(pos, currEnd)
          if (closeFenceRegex.test(currLine)) {
            blockEnd = currEnd
            break
          }
          pos = currEnd
        }

        chunks.push(input.slice(i, blockEnd))
        i = blockEnd
        plainStart = i
        continue
      }
    }

    // 2. 检查行内代码（`...` / ``...``）
    if (input[i] === '`') {
      // 统计前置反斜杠数量，奇数个表示被转义的字面反引号
      let backslashes = 0
      let b = i - 1
      while (b >= 0 && input[b] === '\\') {
        backslashes++
        b--
      }
      if (backslashes % 2 === 1) {
        i++
        continue
      }

      let tickLen = 0
      while (i + tickLen < len && input[i + tickLen] === '`') {
        tickLen++
      }

      const closePos = findClosingBackticks(input, i + tickLen, tickLen)
      if (closePos !== -1) {
        flushPlain(i)
        chunks.push(input.slice(i, closePos + tickLen))
        i = closePos + tickLen
        plainStart = i
        continue
      }

      i += tickLen
      continue
    }

    i++
  }

  flushPlain(len)
  return chunks.join('')
}

/**
 * 在同一段落内（不跨越空行）查找长度恰好等于 tickLen 的闭合反引号序列。
 */
function findClosingBackticks(
  input: string,
  start: number,
  tickLen: number,
): number {
  const len = input.length
  let j = start
  while (j < len) {
    // 行内代码不跨越空行
    if (input[j] === '\n') {
      const rest = input.slice(j + 1)
      if (/^[ \t]*\r?\n/.test(rest)) {
        return -1
      }
    }
    if (input[j] === '`') {
      let runLen = 0
      while (j + runLen < len && input[j + runLen] === '`') {
        runLen++
      }
      if (runLen === tickLen) {
        return j
      }
      j += runLen
      continue
    }
    j++
  }
  return -1
}

function sanitizeAlt(alt: string | undefined): string {
  if (!alt) return ''
  return alt
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
}

function sanitizeHttpSrc(rawSrc: string | undefined): string | null {
  if (!rawSrc) return null
  const trimmed = rawSrc.trim()
  if (!/^https?:\/\/\S/i.test(trimmed)) {
    return null
  }
  return trimmed
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\s+/g, '%20')
}

function convertHtmlImgTag(tag: string): string {
  const inner = tag.replace(/^<img/i, '').replace(/\s*\/?>$/, '')
  let src: string | undefined
  let alt: string | undefined

  HTML_ATTR_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = HTML_ATTR_REGEX.exec(inner)) !== null) {
    const name = match[1].toLowerCase()
    const value = match[2] ?? match[3] ?? match[4] ?? ''
    if (name === 'src' && src === undefined) {
      src = value
    } else if (name === 'alt' && alt === undefined) {
      alt = value
    }
  }

  const safeSrc = sanitizeHttpSrc(src)
  if (!safeSrc) {
    return tag
  }

  const safeAlt = sanitizeAlt(alt)
  return `![${safeAlt}](${safeSrc})`
}

/**
 * 将正文中的 HTML <img>（仅 http/https）归一化为标准 Markdown 图片 ![alt](src)。
 * 对纯 Markdown / 纯文本、非 http(s) 协议的 <img> 及代码块内部内容保持原样不变。
 */
export function normalizeIssueBody(body: string): string {
  if (!body) return ''
  return transformOutsideCode(body, (segment) =>
    segment.replace(HTML_IMG_TAG_REGEX, convertHtmlImgTag),
  )
}

/**
 * 统一提取正文中的所有图片 URL（覆盖 Markdown 图片与 HTML <img>，跳过代码块）。
 */
export function extractImageUrls(body: string): string[] {
  if (!body) return []
  const normalized = normalizeIssueBody(body)
  const urls: string[] = []

  transformOutsideCode(normalized, (segment) => {
    MARKDOWN_IMAGE_HTTP_REGEX.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = MARKDOWN_IMAGE_HTTP_REGEX.exec(segment)) !== null) {
      urls.push(match[1])
    }
    return segment
  })

  return urls
}

/**
 * 移除正文中所有图片（Markdown 图片与 HTML <img>，保留代码块内示例文本）后 trim 返回纯文本。
 */
export function extractText(body: string): string {
  if (!body) return ''
  const normalized = normalizeIssueBody(body)
  return transformOutsideCode(normalized, (segment) =>
    segment
      .replace(MARKDOWN_IMAGE_ANY_REGEX, '')
      .replace(HTML_IMG_TAG_REGEX, ''),
  ).trim()
}

/**
 * 判断正文是否包含合法图片（覆盖 Markdown 图片与 HTML <img>）。
 */
export function hasImage(body: string): boolean {
  return extractImageUrls(body).length > 0
}
