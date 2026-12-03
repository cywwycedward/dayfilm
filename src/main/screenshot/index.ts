/**
 * 截图采集模块
 * 
 * 使用 active-win 获取活跃窗口边界，然后使用 screenshot-desktop + sharp 裁剪
 * 如果活跃窗口获取失败，且 allowFullScreen=true，则降级为全屏截图
 */

import screenshot from 'screenshot-desktop'
import activeWin from 'active-win'
import sharp from 'sharp'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

export interface ScreenshotConfig {
  baseDir: string          // %APPDATA%/dayfilm/screenshots
  quality: number          // JPEG 质量，默认 90
  skipIdle: boolean        // 跳过空闲状态截图
  idleThresholdMs: number  // 空闲阈值，默认 60000 (60s)
  allowFullScreen: boolean // 允许全屏截图（当窗口级失败时）
}

export interface ScreenshotResult {
  path: string             // 相对路径：screenshots/YYYY-MM-DD/timestamp.jpg
  sizeBytes: number
  width: number
  height: number
  isFullScreen: boolean    // 是否为全屏截图
}

const DEFAULT_CONFIG: ScreenshotConfig = {
  baseDir: '',
  quality: 90,
  skipIdle: true,
  idleThresholdMs: 60000,
  allowFullScreen: false   // 默认不允许全屏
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
   * 截取当前活跃窗口并保存为 JPEG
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
      // 尝试获取活跃窗口
      const activeWindow = await activeWin()
      
      if (activeWindow && activeWindow.bounds) {
        // 成功获取窗口边界，截取并裁剪
        return await this.captureWindow(day, timestamp, activeWindow.bounds)
      } else {
        // 无法获取窗口边界，检查是否允许全屏
        if (this.config.allowFullScreen) {
          console.warn('[ScreenshotService] Active window not available, falling back to full screen')
          return await this.captureFullScreen(day, timestamp)
        } else {
          console.warn('[ScreenshotService] Active window not available and full screen not allowed')
          return null
        }
      }
    } catch (error) {
      console.error('[ScreenshotService] Capture failed:', error instanceof Error ? error.message : error)
      
      // 失败时，如果允许全屏，尝试降级
      if (this.config.allowFullScreen) {
        try {
          return await this.captureFullScreen(day, timestamp)
        } catch {
          return null
        }
      }
      
      return null
    }
  }

  /**
   * 截取并裁剪窗口
   */
  private async captureWindow(
    day: string,
    timestamp: number,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<ScreenshotResult | null> {
    try {
      // 截取整个屏幕
      const imgBuffer = await screenshot({ format: 'png' })
      
      // 获取屏幕尺寸
      const screenMetadata = await sharp(imgBuffer).metadata()
      const screenWidth = screenMetadata.width || 1920
      const screenHeight = screenMetadata.height || 1080

      // 确保裁剪区域在屏幕范围内
      const left = Math.max(0, Math.min(bounds.x, screenWidth - 1))
      const top = Math.max(0, Math.min(bounds.y, screenHeight - 1))
      const width = Math.min(bounds.width, screenWidth - left)
      const height = Math.min(bounds.height, screenHeight - top)
      
      // 如果裁剪区域太小，返回 null
      if (width < 1 || height < 1) {
        console.warn('[ScreenshotService] Window bounds too small or out of screen')
        return null
      }

      // 裁剪到窗口区域
      const croppedBuffer = await sharp(imgBuffer)
        .extract({ left, top, width, height })
        .jpeg({ quality: this.config.quality })
        .toBuffer()

      // 获取图像尺寸
      const metadata = await sharp(croppedBuffer).metadata()
      const finalWidth = metadata.width || 0
      const finalHeight = metadata.height || 0

      // 保存到文件
      const relativePath = `screenshots/${day}/${timestamp}.jpg`
      const fullPath = join(this.config.baseDir, relativePath)
      
      const dir = dirname(fullPath)
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }

      writeFileSync(fullPath, croppedBuffer)

      return {
        path: relativePath,
        sizeBytes: croppedBuffer.length,
        width: finalWidth,
        height: finalHeight,
        isFullScreen: false
      }
    } catch (error) {
      console.error('[ScreenshotService] Window capture failed:', error instanceof Error ? error.message : error)
      return null
    }
  }

  /**
   * 截取全屏（降级方案）
   */
  private async captureFullScreen(day: string, timestamp: number): Promise<ScreenshotResult | null> {
    try {
      const imgBuffer = await screenshot({ format: 'png' })

      // 转换为 JPEG 并压缩
      const jpegBuffer = await sharp(imgBuffer)
        .jpeg({ quality: this.config.quality })
        .toBuffer()

      const metadata = await sharp(jpegBuffer).metadata()
      const width = metadata.width || 0
      const height = metadata.height || 0

      const relativePath = `screenshots/${day}/${timestamp}.jpg`
      const fullPath = join(this.config.baseDir, relativePath)
      
      const dir = dirname(fullPath)
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }

      writeFileSync(fullPath, jpegBuffer)

      return {
        path: relativePath,
        sizeBytes: jpegBuffer.length,
        width,
        height,
        isFullScreen: true
      }
    } catch (error) {
      console.error('[ScreenshotService] Full screen capture failed:', error instanceof Error ? error.message : error)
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
