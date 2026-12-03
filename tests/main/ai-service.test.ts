/**
 * AI 服务测试
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-ai-test-'))
    service = new AiService({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2-vl:2b',
      timeout: 30000,
      screenshotBaseDir: tempDir
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
    rmSync(tempDir, { recursive: true, force: true })
  })

  describe('配置验证', () => {
    test('接受 localhost', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://localhost:11434/v1',
          model: 'test',
          timeout: 30000,
          screenshotBaseDir: tempDir
        })
      }).not.toThrow()
    })

    test('接受 127.0.0.1', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'test',
          timeout: 30000,
          screenshotBaseDir: tempDir
        })
      }).not.toThrow()
    })

    test('接受 IPv6 loopback', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://[::1]:11434/v1',
          model: 'test',
          timeout: 30000,
          screenshotBaseDir: tempDir
        })
      }).not.toThrow()
    })

    test('拒绝非 loopback 地址', () => {
      expect(() => {
        new AiService({
          baseUrl: 'http://192.168.1.100:11434/v1',
          model: 'test',
          timeout: 30000,
          screenshotBaseDir: tempDir
        })
      }).toThrow(/must be loopback/)
    })

    test('拒绝云端地址', () => {
      expect(() => {
        new AiService({
          baseUrl: 'https://api.openai.com/v1',
          model: 'test',
          timeout: 30000,
          screenshotBaseDir: tempDir
        })
      }).toThrow(/must be loopback/)
    })

    test('拒绝空 baseUrl', () => {
      expect(() => {
        new AiService({
          baseUrl: '',
          model: 'test',
          timeout: 30000,
          screenshotBaseDir: tempDir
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
      expect(result.usedImage).toBe(false)
    })
    
    test('分类时包含截图图像', async () => {
      // 创建一个模拟截图文件
      const { mkdirSync, writeFileSync } = await import('node:fs')
      const screenshotsDir = join(tempDir, 'screenshots', '2026-11-30')
      mkdirSync(screenshotsDir, { recursive: true })
      writeFileSync(join(screenshotsDir, '1234.jpg'), Buffer.from('fake-image-data'))
      
      const OpenAI = await import('openai')
      const mockCreate = vi.fn().mockResolvedValue({
        choices: [{ message: { content: '1' } }]
      })
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      mockInstance.chat.completions.create = mockCreate

      const result = await service.classifySample({
        screenshotPath: 'screenshots/2026-11-30/1234.jpg',
        title: 'dayfilm - Visual Studio Code',
        exe: 'Code',
        projects: mockProjects
      })

      expect(result.usedImage).toBe(true)
      expect(mockCreate).toHaveBeenCalled()
      
      // 验证发送的内容包含图像
      const call = mockCreate.mock.calls[0][0]
      const content = call.messages[0].content
      expect(Array.isArray(content)).toBe(true)
      if (Array.isArray(content)) {
        expect(content.length).toBeGreaterThan(1)
        expect(content.some((part: any) => part.type === 'image_url')).toBe(true)
      }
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
      expect(result.usedImage).toBe(false)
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
      expect(result.usedImage).toBe(false)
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
      expect(result.usedImage).toBe(false)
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
      expect(result.usedImage).toBe(false)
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
      expect(result.usedImages).toBe(false)
    })
    
    test('摘要时包含截图图像', async () => {
      // 创建模拟截图文件
      const { mkdirSync, writeFileSync } = await import('node:fs')
      const screenshotsDir = join(tempDir, 'screenshots', '2026-11-30')
      mkdirSync(screenshotsDir, { recursive: true })
      writeFileSync(join(screenshotsDir, '1234.jpg'), Buffer.from('fake-image-1'))
      writeFileSync(join(screenshotsDir, '1235.jpg'), Buffer.from('fake-image-2'))
      
      const OpenAI = await import('openai')
      const mockCreate = vi.fn().mockResolvedValue({
        choices: [{ message: { content: '正在编写测试' } }]
      })
      const mockInstance = vi.mocked(OpenAI.default).mock.results[0].value
      mockInstance.chat.completions.create = mockCreate

      const result = await service.generateSummary({
        projectId: 1,
        projectName: 'Dayfilm 开发',
        projectDescription: '开发 Dayfilm 应用',
        screenshotPaths: ['screenshots/2026-11-30/1234.jpg', 'screenshots/2026-11-30/1235.jpg'],
        titles: ['test1', 'test2'],
        startTime: Date.now() - 600000,
        endTime: Date.now()
      })

      expect(result.usedImages).toBe(true)
      expect(mockCreate).toHaveBeenCalled()
      
      // 验证发送的内容包含图像
      const call = mockCreate.mock.calls[0][0]
      const content = call.messages[0].content
      expect(Array.isArray(content)).toBe(true)
      if (Array.isArray(content)) {
        expect(content.length).toBeGreaterThan(1)
        expect(content.filter((part: any) => part.type === 'image_url').length).toBe(2)
      }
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
      expect(result.usedImages).toBe(false)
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
      expect(result.usedImages).toBe(false)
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
