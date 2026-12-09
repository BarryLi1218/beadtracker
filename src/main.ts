import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import App from './App.vue'
import './style.css'
import './mobile-more.css'
import { db } from './data'

const router = createRouter({
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes: [{ path: '/:section?', component: App }],
})

db.open().then(() => createApp(App).use(router).mount('#app')).catch((error) => {
  console.error('Unable to open local database', error)
  document.querySelector('#app')!.innerHTML = '<main class="startup-error"><h1>本机数据库无法打开</h1><p>请确认浏览器允许此网站使用本地存储，然后重新加载。</p></main>'
})
