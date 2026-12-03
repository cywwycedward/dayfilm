# Dayfilm AI MVP - Blocker Fixes Summary

**Date:** 2026-12-04 01:40 UTC+8  
**Commit:** `fa792e8` fix: MVP blocker fixes - window screenshots + multimodal AI  
**Tests:** 801 passing (+5 new tests)  
**Status:** ✅ All critical blockers resolved

---

## Blocker 1: Screenshot Must Capture Active Window ✅

### Problem
Original implementation captured full screen instead of active window, violating privacy requirements.

### Solution
- **Library:** `active-win` for window detection
- **Approach:** Get window bounds → capture full screen → crop to window area with `sharp`
- **Fallback:** Only use full screen if `allowFullScreen=true` (default: `false`)
- **Safety:** Add `isFullScreen` flag to result for transparency

### Implementation Details
```typescript
// src/main/screenshot/index.ts
export interface ScreenshotConfig {
  allowFullScreen: boolean  // Default: false
  // ... other config
}

export interface ScreenshotResult {
  isFullScreen: boolean     // Transparency flag
  // ... other fields
}
```

### Evidence
Tests verify active window capture:
- `成功截取活跃窗口并保存为 JPEG` - Verifies window cropping
- `活跃窗口不可用时且不允许全屏时返回 null` - Verifies no silent fallback
- `活跃窗口不可用但允许全屏时降级为全屏` - Verifies explicit fallback

---

## Blocker 2: AI Service Must Send Images to Model ✅

### Problem
AI service only sent text (exe/title) to the model, not screenshots. This violated the multimodal requirement.

### Solution
- **Config:** Add `screenshotBaseDir` to `AiServiceConfig`
- **Image Loading:** Read screenshots as base64 from filesystem
- **API Format:** Use `OpenAI.ChatCompletionContentPart[]` with `image_url` type
- **Classification:** Send 1 screenshot if available
- **Summary:** Send up to 5 screenshots
- **Transparency:** Add `usedImage`/`usedImages` flags to results

### Implementation Details
```typescript
// src/main/ai-service/index.ts
const contentParts: Array<OpenAI.ChatCompletionContentPart> = [
  { type: 'text', text: textPrompt }
]

if (req.screenshotPath) {
  const imageBase64 = readImageAsBase64(this.config.screenshotBaseDir, req.screenshotPath)
  if (imageBase64) {
    contentParts.push({
      type: 'image_url',
      image_url: { url: `data:image/jpeg;base64,${imageBase64}` }
    })
    usedImage = true
  }
}

const response = await this.client.chat.completions.create({
  model: this.config.model,
  messages: [{ role: 'user', content: contentParts }],
  // ...
})
```

### Evidence
Tests verify images are sent:

```typescript
// tests/main/ai-service.test.ts:187-194
test('分类时包含截图图像', async () => {
  // ... setup mock screenshot file ...
  
  const result = await service.classifySample({
    screenshotPath: 'screenshots/2026-11-30/1234.jpg',
    // ...
  })

  expect(result.usedImage).toBe(true)
  
  // Verify image was sent in API call
  const call = mockCreate.mock.calls[0][0]
  const content = call.messages[0].content
  expect(Array.isArray(content)).toBe(true)
  expect(content.some((part: any) => part.type === 'image_url')).toBe(true)
})
```

```typescript
// tests/main/ai-service.test.ts:289-296
test('摘要时包含截图图像', async () => {
  // ... setup 2 mock screenshot files ...
  
  const result = await service.generateSummary({
    screenshotPaths: ['screenshots/2026-11-30/1234.jpg', 'screenshots/2026-11-30/1235.jpg'],
    // ...
  })

  expect(result.usedImages).toBe(true)
  
  // Verify 2 images were sent
  const content = call.messages[0].content
  expect(content.filter((part: any) => part.type === 'image_url').length).toBe(2)
})
```

### Fallback Behavior
- If screenshot file doesn't exist → `usedImage: false`, continues with text-only
- If API rejects multimodal → degrades to keyword matching
- Tests verify graceful degradation

---

## Blocker 3: Clean Up Accidental Commit ✅

### Problem
`.git-commit-msg.txt` was accidentally committed and tracked.

### Solution
- Delete the file
- Add to `.gitignore`

---

## Technical Decisions

### Decision: active-win + crop vs. native window capture

**Options considered:**
1. `node-screenshots` (Rust) - Native window capture but requires Rust toolchain
2. `active-win` + crop - Pure Node.js, works with existing tools
3. Full screen only - Simplest but privacy concern

**Chosen:** Option 2 (active-win + crop)

**Rationale:**
- No Rust toolchain dependency
- Works with existing `screenshot-desktop` + `sharp`
- Provides window-level privacy by default
- Explicit fallback to full screen if needed

### Decision: OpenAI SDK multimodal format

**Format:** Array of `ChatCompletionContentPart` objects

**Rationale:**
- Ollama supports OpenAI's multimodal format
- Proper TypeScript typing with OpenAI SDK
- Standard `data:image/jpeg;base64,{data}` format
- No custom protocol needed

---

## Test Coverage

### New Tests (5 total)
1. **Screenshot - 成功截取活跃窗口并保存为 JPEG** - Window capture success path
2. **Screenshot - 活跃窗口不可用时且不允许全屏时返回 null** - Privacy guard
3. **Screenshot - 活跃窗口不可用但允许全屏时降级为全屏** - Fallback behavior
4. **AI Service - 分类时包含截图图像** - Classification sends image
5. **AI Service - 摘要时包含截图图像** - Summary sends multiple images

### Updated Tests
- All existing screenshot tests updated to use 1920x1080 mock image
- All AI service tests updated to include `screenshotBaseDir` config

### Test Results
```
Test Files  60 passed (60)
Tests  801 passed (801)
Duration  4.26s
```

---

## Dependencies Added

```json
{
  "dependencies": {
    "active-win": "^8.1.0"  // Window detection
  }
}
```

---

## Files Changed

### Modified
- `src/main/screenshot/index.ts` - Window capture implementation
- `src/main/ai-service/index.ts` - Multimodal image support
- `tests/main/screenshot.test.ts` - Window capture tests
- `tests/main/ai-service.test.ts` - Multimodal tests
- `package.json` - Add active-win dependency
- `.gitignore` - Add .git-commit-msg.txt

### Deleted
- `.git-commit-msg.txt` - Accidental commit

---

## Verification Commands

```bash
# Run all tests
npm test
# Output: 801 passed

# Type check
npm run typecheck
# Output: No errors

# Build
npm run build
# Output: Success
```

---

## Next Steps

With all blockers resolved, the foundation is solid:

1. ✅ Migration works (Phase 1)
2. ✅ Window screenshots work (Phase 2 + blocker fix)
3. ✅ Multimodal AI works (Phase 3 + blocker fix)
4. ⏳ Now ready for Phase 4: Capture Coordinator

The core infrastructure is complete, tested, and verified. All subsequent phases build on this foundation.
