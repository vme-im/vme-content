// utils.test.ts
import {
  minDistance,
  isSimilar,
  getIssueLabels,
  findSimilarIssue,
  normalizeIssueBody,
  extractImageUrls,
  extractText,
  hasImage,
} from '.'
import { readSnapshotIssues } from './snapshotReader'

// Mock @actions/github
jest.mock('@actions/github', () => ({
  getOctokit: jest.fn().mockReturnValue({
    rest: {
      issues: {
        createComment: jest.fn().mockResolvedValue({}),
        addLabels: jest.fn().mockResolvedValue({}),
        removeLabel: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
        listLabelsOnIssue: jest.fn().mockResolvedValue({
          data: [{ name: 'bug' }, { name: '待审' }, { name: 'enhancement' }],
        }),
      },
    },
  }),
  context: {
    repo: {
      owner: '测试所有者',
      repo: '测试仓库',
    },
  },
}))

// 模拟环境变量
const originalEnv = process.env
beforeAll(() => {
  process.env = { ...originalEnv, GITHUB_TOKEN: 'fake-token' }
})

afterAll(() => {
  process.env = originalEnv
})

// Jest模拟fs模块与snapshotReader
jest.mock('fs')
jest.mock('./snapshotReader', () => ({
  readSnapshotIssues: jest.fn().mockResolvedValue([]),
}))

describe('工具函数', () => {
  // minDistance 测试用例
  describe('minDistance', () => {
    test('计算两个字符串之间的正确距离', () => {
      expect(minDistance('中国', '中华')).toBe(1)
      expect(minDistance('', 'abc')).toBe(3)
      expect(minDistance('书', '')).toBe(1)
      expect(minDistance('编程', '程序')).toBe(2)
    })
  })

  // isSimilar 测试用例
  describe('isSimilar', () => {
    test('正确判断相似性', () => {
      expect(isSimilar('你好，世界！', '你好世界')).toBeTruthy()
      expect(isSimilar('你好，世界！', '再见，世界！')).toBeFalsy()
    })
  })

  // getIssueLabels 测试用例
  describe('getIssueLabels', () => {
    test('正确获取issue标签', async () => {
      const labels = await getIssueLabels(123)
      expect(labels).toEqual(['bug', '待审', 'enhancement'])
    })
  })

  describe('markdownImages 重导出与 findSimilarIssue 图片查重', () => {
    test('重导出函数工作正常', () => {
      const html = '<img alt="x" src="https://example.com/x.png" />'
      expect(normalizeIssueBody(html)).toBe('![x](https://example.com/x.png)')
      expect(extractImageUrls(html)).toEqual(['https://example.com/x.png'])
      expect(extractText(html)).toBe('')
      expect(hasImage(html)).toBe(true)
    })

    test('findSimilarIssue 支持 HTML <img> 与 Markdown 图片互相查重', async () => {
      ;(readSnapshotIssues as jest.Mock).mockResolvedValueOnce([
        {
          id: 'old-1',
          title: '系统觉醒',
          body: '![](https://github.com/user-attachments/assets/e5565f96-57cb-4c4a-9766-3f9a60a7081d)',
          url: 'https://github.com/vme-im/vme-content/issues/225',
        },
      ])

      const found = await findSimilarIssue(
        '<img width="1144" height="1375" alt="dup" src="https://github.com/user-attachments/assets/e5565f96-57cb-4c4a-9766-3f9a60a7081d" />',
      )
      expect(found?.id).toBe('old-1')
    })

    test('findSimilarIssue 在历史记录为 HTML <img> 时也能查出重复', async () => {
      ;(readSnapshotIssues as jest.Mock).mockResolvedValueOnce([
        {
          id: 'old-2',
          title: '历史未归一化图',
          body: '<img src="https://example.com/dup.png" />',
          url: 'https://github.com/vme-im/vme-content/issues/224',
        },
      ])

      const found = await findSimilarIssue('![](https://example.com/dup.png)')
      expect(found?.id).toBe('old-2')
    })
  })
})
