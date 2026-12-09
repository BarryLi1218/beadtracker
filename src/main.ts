import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { db } from './data'

db.open().then(() => createApp(App).mount('#app')).catch((error) => {
  console.error('Unable to open local database', error)
  document.querySelector('#app')!.innerHTML = '<main class="startup-error"><h1>本机库存无法打开</h1><p>请确认浏览器允许此网站使用本地存储，然后重新加载。</p></main>'
})
