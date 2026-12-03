/**
 * AI 服务测试
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AiService, type Project } from '../../src/main/ai-service'

// Mock OpenAI
vi.mock('openai', () => {
  const MockOpenAI = vi.fn(function(this: any) {
    this.models = {
      list: vi.fn().mockResolvedValue({ data: [] })
    }
    this.chat = {
      completions: {
        create: vi.fn().mockResolvedValue({
          choices: [{ message: { content: '1' } }]
        })
      }
    }
    return this
  })
  
  return {
    default: MockOpenAI
  }
})

describe('AiService', () => {
  let service: AiService
  const mockProjects: Project[] = [
    { id: 1, name: 'Dayfilm 开发', description: '开发 Dayfilm 应用' },
    { id: 2, name: '学习 SQLite', description: '学习数据库技术' }
  ]

  beforeEach(() => {
    service = new AiService({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2-vl:2b',
      timeout: 30000
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('配置验证', () => {
    test('接受 localhost', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://localhost:11434/v1',
          model: 'test',
          timeout: 30000
        })
      }).not.toThrow()
    })

    test('接受 127.0.0.1', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'test',
          timeout: 30000
        })
      }).not.toThrow()
    })

    test('接受 IPv6 loopback', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://[::1]:11434/v1',
          model: 'test',
          timeout: 30000
        })
      }).not.toThrow()
    })

    test('拒绝非 loopback 地址', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://192.168.1.100:11434/v1',
          model: 'test',
          timeout: 30000
        })
      }).toThrow(/must be loopback/)
    })

    test('拒绝云端地址', () => {
      expect(() => {
        new AiService({
          baseUrl: 'https://api.openai.com/v1',
          model: 'test',
          timeout: 30000
        })
      }).toThrow(/must be loopback/)
    })

    test('拒绝空 baseUrl', () => {
      expect(() => {
        new AiService({
          baseUrl: '',
          model: 'test',
          timeout: 30000
        })
      }).toThrow(/baseUrl is required/)
    })
  })

  describe('健康检查', () => {
    test('成功连接时返回 true', async () => {
      const result = await service.healthCheck()
      expect(result).toBe(true)
    })

    test('连接失败时返回 false', async () => {
      const OpenAI = await import('openai')
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      mockInstance.models.list.mockRejectedValueOnce(new Error('Connection failed'))

      const result = await service.healthCheck()
      expect(result).toBe(false)
    })
  })

  describe('分类', () => {
    test('成功分类到项目', async () => {
      const result = await service.classifySample({
        screenshotPath: null,
        title: 'dayfilm - Visual Studio Code',
        exe: 'Code',
        projects: mockProjects
      })

      expect(result.projectId).toBe(1) // Dayfilm 开发
      expect(result.confidence).toBeGreaterThan(0)
      expect(result.latencyMs).toBeGreaterThanOrEqual(0)
    })

    test('无匹配项目时返回 null', async () => {
      const OpenAI = await import('openai')
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      mockInstance.chat.completions.create.mockResolvedValueOnce({
        choices: [{ message: { content: '0' } }]
      })

      const result = await service.classifySample({
        screenshotPath: null,
        title: 'Unrelated Window',
        exe: 'Unknown',
        projects: mockProjects
      })

      expect(result.projectId).toBeNull()
      expect(result.confidence).toBe(0)
    })

    test('项目列表为空时返回 null', async () => {
      const result = await service.classifySample({
        screenshotPath: null,
        title: 'test',
        exe: 'test',
        projects: []
      })

      expect(result.projectId).toBeNull()
      expect(result.confidence).toBe(0)
    })

    test('API 失败时降级到关键词匹配', async () => {
      const OpenAI = await import('openai')
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      mockInstance.chat.completions.create.mockRejectedValueOnce(new Error('API error'))

      const result = await service.classifySample({
        screenshotPath: null,
        title: 'Working on Dayfilm project',
        exe: 'Code',
        projects: mockProjects
      })

      // 应该通过关键词 "dayfilm" 匹配到项目 1
      expect(result.projectId).toBe(1)
      expect(result.reasoning).toContain('fallback')
    })

    test('降级策略：关键词匹配', () => {
      const result = service.classifySampleFallback({
        screenshotPath: null,
        title: 'Learning SQLite database',
        exe: 'Chrome',
        projects: mockProjects
      })

      expect(result.projectId).toBe(2) // 学习 SQLite
      expect(result.reasoning).toBe('fallback:keyword')
    })

    test('降级策略：无匹配', () => {
      const result = service.classifySampleFallback({
        screenshotPath: null,
        title: 'Random window',
        exe: 'Notepad',
        projects: mockProjects
      })

      expect(result.projectId).toBeNull()
      expect(result.reasoning).toBe('fallback:no-match')
    })
  })

  describe('摘要生成', () => {
    test('成功生成摘要', async () => {
      const OpenAI = await import('openai')
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      mockInstance.chat.completions.create.mockResolvedValueOnce({
        choices: [{ message: { content: '正在调试 DayCache 模块' } }]
      })

      const result = await service.generateSummary({
        projectId: 1,
        projectName: 'Dayfilm 开发',
        projectDescription: '开发 Dayfilm 应用',
        screenshotPaths: [],
        titles: ['dayfilm - Visual Studio Code', 'DayCache.test.ts'],
        startTime: Date.now() - 600000,
        endTime: Date.now()
      })

      expect(result.summary).toBeTruthy()
      expect(result.summary.length).toBeLessThanOrEqual(50)
      expect(result.confidence).toBeGreaterThan(0)
      expect(result.latencyMs).toBeGreaterThanOrEqual(0)
    })

    test('摘要超过 50 字符时截断', async () => {
      const OpenAI = await import('openai')
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      const longSummary = '这是一个非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常长的摘要'
      mockInstance.chat.completions.create.mockResolvedValueOnce({
        choices: [{ message: { content: longSummary } }]
      })

      const result = await service.generateSummary({
        projectId: 1,
        projectName: 'Test',
        projectDescription: 'Test',
        screenshotPaths: [],
        titles: ['test'],
        startTime: Date.now() - 60000,
        endTime: Date.now()
      })

      expect(result.summary.length).toBeLessThanOrEqual(50)
    })

    test('API 失败时降级到确定性摘要', async () => {
      const OpenAI = await import('openai')
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      mockInstance.chat.completions.create.mockRejectedValueOnce(new Error('API error'))

      const result = await service.generateSummary({
        projectId: 1,
        projectName: 'Dayfilm 开发',
        projectDescription: 'Test',
        screenshotPaths: [],
        titles: ['test'],
        startTime: Date.now() - 600000,
        endTime: Date.now()
      })

      expect(result.summary).toContain('Dayfilm 开发')
      expect(result.summary).toContain('10 分钟')
      expect(result.confidence).toBeLessThan(0.5)
    })

    test('降级策略：确定性摘要', () => {
      const result = service.generateSummaryFallback({
        projectId: 1,
        projectName: 'Test Project',
        projectDescription: 'Test',
        screenshotPaths: [],
        titles: ['window1', 'window2'],
        startTime: Date.now() - 900000, // 15 分钟前
        endTime: Date.now()
      })

      expect(result.summary).toContain('Test Project')
      expect(result.summary).toContain('15 分钟')
      expect(result.confidence).toBe(0.3)
    })
  })

  describe('配置更新', () => {
    test('可以更新配置', () => {
      expect(() => {
        service.updateConfig({
          baseUrl: 'http://localhost:11435/v1',
          timeout: 60000
        })
      }).not.toThrow()
    })

    test('更新为非 loopback 地址时抛出错误', () => {
      expect(() => {
        service.updateConfig({
          baseUrl: 'https://api.openai.com/v1'
        })
      }).toThrow(/must be loopback/)
    })
  })
})
