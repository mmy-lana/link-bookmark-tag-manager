/**
 * Application router.
 *
 * Both views are loaded lazily so the initial bundle only carries the runtime,
 * the shell is fetched on demand and the authentication screen never ships with
 * the library code in the same chunk.
 */
import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'dashboard',
    component: () => import('@/views/DashboardView.vue'),
    meta: { title: 'Library' }
  },
  {
    path: '/auth',
    name: 'auth',
    component: () => import('@/views/AuthView.vue'),
    meta: { title: 'Account' }
  },
  {
    // Unknown deep links fall back to the library instead of a blank screen.
    path: '/:pathMatch(.*)*',
    redirect: { name: 'dashboard' }
  }
];

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
  scrollBehavior: () => ({ top: 0 })
});

router.afterEach((to) => {
  const title = to.meta.title;
  document.title = typeof title === 'string' ? `${title} · Linkbook` : 'Linkbook';
});

export default router;
