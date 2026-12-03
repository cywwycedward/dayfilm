/**
 * 截图采集模块
 * 
 * MVP: 使用 screenshot-desktop 截取主显示器
 * 未来: 可升级为窗口级截图（需要 active-win + 裁剪）
 */

import screenshot from 'screenshot-desktop'
import sharp from 'sharp'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

export interface ScreenshotConfig {
  baseDir: string          // %APPDATA%/dayfilm/screenshots
  quality: number          // JPEG 质量，默认 90
  skipIdle: boolean        // 跳过空闲状态截图
  idleThresholdMs: number  // 空闲阈值，默认 60000 (60s)
}

export interface ScreenshotResult {
  path: string             // 相对路径：screenshots/YYYY-MM-DD/timestamp.jpg
  sizeBytes: number
  width: number
  height: number
}

const DEFAULT_CONFIG: ScreenshotConfig = {
  baseDir: '',
  quality: 90,
  skipIdle: true,
  idleThresholdMs: 60000
}

/**
 * 截图服务
 */
export class ScreenshotService {
  private config: ScreenshotConfig

  constructor(config: Partial<ScreenshotConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config }
  }

  /**
   * 截取当前主显示器并保存为 JPEG
   * @param day - 本地日期 YYYY-MM-DD
   * @param timestamp - Unix 毫秒时间戳
   * @param idleMs - 空闲时长（毫秒）
   * @returns 截图结果或 null（失败/跳过）
   */
  async capture(day: string, timestamp: number, idleMs: number): Promise<ScreenshotResult | null> {
    // 跳过空闲状态截图
    if (this.config.skipIdle && idleMs >= this.config.idleThresholdMs) {
      return null
    }

    try {
      // 截取主显示器
      const imgBuffer = await screenshot({ format: 'png' })

      // 转换为 JPEG 并压缩
      const jpegBuffer = await sharp(imgBuffer)
        .jpeg({ quality: this.config.quality })
        .toBuffer()

      // 获取图像尺寸
      const metadata = await sharp(jpegBuffer).metadata()
      const width = metadata.width || 0
      const height = metadata.height || 0

      // 保存到文件
      const relativePath = `screenshots/${day}/${timestamp}.jpg`
      const fullPath = join(this.config.baseDir, relativePath)
      
      // 确保目录存在
      const dir = dirname(fullPath)
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }

      writeFileSync(fullPath, jpegBuffer)

      return {
        path: relativePath,
        sizeBytes: jpegBuffer.length,
        width,
        height
      }
    } catch (error) {
      console.error('[ScreenshotService] Capture failed:', error instanceof Error ? error.message : error)
      return null
    }
  }

  /**
   * 更新配置
   */
  updateConfig(config: Partial<ScreenshotConfig>): void {
    this.config = { ...this.config, ...config }
  }
}
