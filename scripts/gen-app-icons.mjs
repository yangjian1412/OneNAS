// 生成 App 图标的 Android 资源与设置页预览图。
// 用法: node scripts/gen-app-icons.mjs
// 输入: assets/icons/icon2.png icon3.jpg icon4.png（用户提供的整幅方形图）
// 输出:
//   android/app/src/main/res/mipmap-*/ic_launcher_altN(.webp|_foreground.webp)
//   assets/icons/preview-*.png（设置页选择器用的 192px 预览）
// 同时打印每张图四角的采样色 —— 用作 adaptive icon 的 background（与整幅图的
// 边缘色一致，安全区外的圆角填充就不会看出接缝）。
import sharp from 'sharp'
import path from 'path'
import fs from 'fs'

const ROOT = path.resolve(import.meta.dirname, '..')
const ICONS_DIR = path.join(ROOT, 'assets', 'icons')
const RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res')

// variant -> 源文件（default 用现有 SVG，不在这生成前景，只生成预览）
const VARIANTS = [
  { id: 'alt2', src: 'icon2.png' },
  { id: 'alt3', src: 'icon3.jpg' },
  { id: 'alt4', src: 'icon4.png' },
]

// 启动器 legacy 位图（API 24-25）：整幅图直接缩放
const RASTER_SIZES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }
// adaptive 前景画布（108dp）； artwork 只占 66%（安全区 72dp），四周留透明，
// 由 background 纯色填充 —— 整幅方形图不被圆形/圆角遮罩裁掉内容
const FG_SIZES = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 }
const SAFE_RATIO = 0.66

async function cornerColors(buf) {
  const img = sharp(buf)
  const { width, height } = await img.metadata()
  const pts = [[2, 2], [width - 3, 2], [2, height - 3], [width - 3, height - 3]]
  const out = []
  for (const [x, y] of pts) {
    const px = await sharp(buf).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer()
    out.push({ x, y, hex: `#${[px[0], px[1], px[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}` })
  }
  return out
}

async function main() {
  for (const v of VARIANTS) {
    const srcPath = path.join(ICONS_DIR, v.src)
    const buf = fs.readFileSync(srcPath)
    console.log(`\n== ${v.id} (${v.src}) 角点采样 ==`)
    for (const c of await cornerColors(buf)) console.log(`  ${c.x},${c.y} -> ${c.hex}`)

    for (const [dpi, size] of Object.entries(RASTER_SIZES)) {
      const dir = path.join(RES, `mipmap-${dpi}`)
      fs.mkdirSync(dir, { recursive: true })
      await sharp(buf).resize(size, size, { fit: 'cover' })
        .webp({ quality: 92 })
        .toFile(path.join(dir, `ic_launcher_${v.id}.webp`))
    }

    for (const [dpi, canvas] of Object.entries(FG_SIZES)) {
      const inner = Math.round(canvas * SAFE_RATIO)
      const art = await sharp(buf).resize(inner, inner, { fit: 'cover' }).png().toBuffer()
      const dir = path.join(RES, `mipmap-${dpi}`)
      fs.mkdirSync(dir, { recursive: true })
      await sharp({ create: { width: canvas, height: canvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: art, gravity: 'centre' }])
        .webp({ quality: 92 })
        .toFile(path.join(dir, `ic_launcher_${v.id}_foreground.webp`))
    }

    // 设置页预览：整幅图缩到 192（预览 UI 自己加圆角）
    await sharp(buf).resize(192, 192, { fit: 'cover' }).png().toFile(path.join(ICONS_DIR, `preview-${v.id}.png`))
    console.log(`  -> mipmap webp + preview-${v.id}.png 已生成`)
  }

  // 默认图标预览：白底 + 现有 SVG 前景按 66% 居中，模拟真实 adaptive 外观
  const svg = fs.readFileSync(path.join(ROOT, 'assets', 'cbi--nas-v2.svg'))
  const canvas = 192
  const inner = Math.round(canvas * SAFE_RATIO)
  const art = await sharp(svg).resize(inner, inner).png().toBuffer()
  await sharp({ create: { width: canvas, height: canvas, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
    .composite([{ input: art, gravity: 'centre' }])
    .png()
    .toFile(path.join(ICONS_DIR, 'preview-default.png'))
  console.log('\n== default ==\n  -> preview-default.png 已生成')
}

main().catch((e) => { console.error(e); process.exit(1) })
