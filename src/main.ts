import { createApp } from 'vue'
import App from './App.vue'
import './styles/theme.css'

// 标题用的霞鹜文楷（屏幕阅读版，简体国标字形）。字体按字拆成小块，浏览器只下载页面上用到的字
import 'lxgw-wenkai-screen-webfont/lxgwwenkaigbscreen.css'

createApp(App).mount('#app')
