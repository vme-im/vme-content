import {
  normalizeIssueBody,
  extractImageUrls,
  extractText,
  hasImage,
} from './markdownImages'

describe('markdownImages', () => {
  describe('normalizeIssueBody', () => {
    it('转换 GitHub 默认生成的 HTML <img> 标签（Issue #225 实例）', () => {
      const input =
        '<img width="1144" height="1375" alt="e657d98787ab2963cd48c2e52383e404" src="https://github.com/user-attachments/assets/e5565f96-57cb-4c4a-9766-3f9a60a7081d" />'
      expect(normalizeIssueBody(input)).toBe(
        '![e657d98787ab2963cd48c2e52383e404](https://github.com/user-attachments/assets/e5565f96-57cb-4c4a-9766-3f9a60a7081d)',
      )
    })

    it('无 alt 属性或空 alt 时输出 ![](src)', () => {
      expect(
        normalizeIssueBody('<img src="https://example.com/a.png" />'),
      ).toBe('![](https://example.com/a.png)')
      expect(
        normalizeIssueBody('<img alt="" src="https://example.com/a.png">'),
      ).toBe('![](https://example.com/a.png)')
    })

    it('支持大小写不敏感、单引号、无引号属性、任意属性顺序与非自闭合标签', () => {
      expect(
        normalizeIssueBody(
          "<IMG SRC='http://example.com/a.jpg' ALT='single quotes'>",
        ),
      ).toBe('![single quotes](http://example.com/a.jpg)')

      expect(
        normalizeIssueBody(
          '<img width=100 src=https://example.com/b.png height=200>',
        ),
      ).toBe('![](https://example.com/b.png)')

      expect(
        normalizeIssueBody('<img src=https://example.com/c.png/>'),
      ).toBe('![](https://example.com/c.png)')
    })

    it('支持多行属性与属性值内的 > 字符', () => {
      const multiline = `<img
        width="800"
        alt="a > b"
        src="https://example.com/multi.png"
      />`
      expect(normalizeIssueBody(multiline)).toBe(
        '![a > b](https://example.com/multi.png)',
      )
    })

    it('处理 alt 中的换行与方括号，避免破坏 Markdown 语法', () => {
      const input =
        '<img alt="第一行\n第二行 [梗图]" src="https://example.com/a.png" />'
      const normalized = normalizeIssueBody(input)
      expect(normalized).toBe(
        '![第一行 第二行 \\[梗图\\]](https://example.com/a.png)',
      )
      expect(extractImageUrls(normalized)).toEqual(['https://example.com/a.png'])
      expect(extractText(normalized)).toBe('')
    })

    it('支持多图与图文混排', () => {
      const input = [
        '开头文案',
        '<img src="https://example.com/1.png" alt="图1" />',
        '中间文案 ![图2](https://example.com/2.png)',
        '<img src="https://example.com/3.png">',
      ].join('\n')

      expect(normalizeIssueBody(input)).toBe(
        [
          '开头文案',
          '![图1](https://example.com/1.png)',
          '中间文案 ![图2](https://example.com/2.png)',
          '![](https://example.com/3.png)',
        ].join('\n'),
      )
    })

    it('安全边界：拒绝转换非 http(s) 协议或缺失 src 的 <img>', () => {
      const jsImg = '<img src="javascript:alert(1)" alt="xss" />'
      const dataImg = '<img src="data:image/png;base64,AAAA" alt="inline" />'
      const ftpImg = '<img src="ftp://example.com/a.png" />'
      const dataSrcOnly = '<img data-src="https://example.com/a.png" />'
      const noSrc = '<img alt="only alt" />'

      expect(normalizeIssueBody(jsImg)).toBe(jsImg)
      expect(normalizeIssueBody(dataImg)).toBe(dataImg)
      expect(normalizeIssueBody(ftpImg)).toBe(ftpImg)
      expect(normalizeIssueBody(dataSrcOnly)).toBe(dataSrcOnly)
      expect(normalizeIssueBody(noSrc)).toBe(noSrc)
    })

    it('不破坏围栏代码块与行内代码内部的示例 <img>', () => {
      const input = [
        '行内示例：`<img src="https://example.com/inline.png" />` 保留原样。',
        '',
        '```html',
        '<img src="https://example.com/fence.png" alt="demo" />',
        '```',
        '',
        '外部真实图片：<img src="https://example.com/real.png" alt="real" />',
      ].join('\n')

      expect(normalizeIssueBody(input)).toBe(
        [
          '行内示例：`<img src="https://example.com/inline.png" />` 保留原样。',
          '',
          '```html',
          '<img src="https://example.com/fence.png" alt="demo" />',
          '```',
          '',
          '外部真实图片：![real](https://example.com/real.png)',
        ].join('\n'),
      )
    })

    it('老 Markdown 图片与纯文本保持字节级完全不变，且具有幂等性', () => {
      const oldMarkdown =
        '疯狂星期四文案\r\n\r\n![](https://r2.vme.im/memes/1769668837806-caf68c5fa55d.jpg)\r\n结尾'
      const normalized = normalizeIssueBody(oldMarkdown)
      expect(normalized).toBe(oldMarkdown)
      expect(normalizeIssueBody(normalized)).toBe(normalized)
    })
  })

  describe('extractImageUrls & hasImage', () => {
    it('统一提取 Markdown 图片与 HTML <img> 的 URL', () => {
      const input = [
        '![md](https://example.com/md.png)',
        '<img width="100" src="http://example.com/html.jpg" />',
        '<img src="data:image/png;base64,AAA" />',
        '`<img src="https://example.com/code.png" />`',
      ].join('\n')

      expect(extractImageUrls(input)).toEqual([
        'https://example.com/md.png',
        'http://example.com/html.jpg',
      ])
      expect(hasImage(input)).toBe(true)
    })

    it('无合法图片时 hasImage 返回 false', () => {
      expect(hasImage('')).toBe(false)
      expect(hasImage('纯文本疯狂星期四')).toBe(false)
      expect(hasImage('<img src="javascript:alert(1)" />')).toBe(false)
      expect(hasImage('`<img src="https://example.com/code.png" />`')).toBe(
        false,
      )
    })
  })

  describe('extractText', () => {
    it('剥离 Markdown 图片与 HTML <img> 并保留纯文本', () => {
      const input =
        '  前面文字 <img width="100" alt="a" src="https://example.com/1.png" /> 中间 ![b](https://example.com/2.png) 后面文字  '
      expect(extractText(input)).toBe('前面文字  中间  后面文字')
    })

    it('纯图片（HTML 或 Markdown）提取文本为空串', () => {
      expect(
        extractText(
          '<img width="1144" height="1375" alt="e657d98787ab2963cd48c2e52383e404" src="https://github.com/user-attachments/assets/e5565f96-57cb-4c4a-9766-3f9a60a7081d" />',
        ),
      ).toBe('')
      expect(extractText('![](https://example.com/a.png)')).toBe('')
      expect(extractText('<img src="data:image/png;base64,AAA" />')).toBe('')
    })

    it('保留代码块内的示例文本', () => {
      const input = '示例 `<img src="https://example.com/a.png" />`'
      expect(extractText(input)).toBe(
        '示例 `<img src="https://example.com/a.png" />`',
      )
    })
  })
})
