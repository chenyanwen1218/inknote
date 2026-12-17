import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * 站点放在哪里：本地开发是 /，放到 GitHub Pages 的项目网站时是 /仓库名/。
 * 构建时用环境变量 BASE_PATH 传进来，例如 BASE_PATH=/inknote/ npm run build
 */
const BASE = (process.env.BASE_PATH ?? '/').replace(/\/*$/, '/')

export default defineConfig({
  base: BASE,
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) }
  },
  plugins: [
    vue(),
    {
      // 手写文字框用的几套字体（@fontsource）：每个字体块都附带一份 .woff 备用格式，现在的浏览器都认 woff2，
      // 把备用的去掉，构建出来的文件少一半（见 src/ink/fonts.ts）
      name: 'inknote:fontsource-woff2-only',
      enforce: 'pre',
      transform(code, id) {
        const file = id.split(String.fromCharCode(92)).join('/').split('?')[0]
        if (file.includes('/@fontsource/') && file.endsWith('/400.css')) {
          return code.replace(/,\s*url\([^)]+\.woff\)\s*format\('woff'\)/g, '')
        }
      }
    },
    {
      // 霞鹜文楷的字体文件按字拆成了很多小块，样式里没写 font-display。
      // 加上 swap：字体还没下载完时先用系统字体显示标题，下载完再换，标题不会空白一下
      name: 'inknote:font-display-swap',
      enforce: 'pre',
      transform(code, id) {
        if (/lxgw-wenkai-screen-webfont\/.+\.css$/.test(id.replace(/\\/g, '/'))) {
          return code.replace(/@font-face\s*\{/g, '@font-face{font-display:swap;')
        }
      }
    }
  ],
  build: {
    // 单个 JS 文件不压得太狠，iPad 上构建更快
    target: 'safari16',
    chunkSizeWarningLimit: 1200
  }
})
