// frontend/app/src/router/index.js

import { createRouter, createWebHistory } from 'vue-router';
import NProgress from 'nprogress';
import 'nprogress/nprogress.css';
import { useUserStore } from '@/stores/user';

NProgress.configure({ showSpinner: false });

const routes = [
  { path: '/password', name: 'password', component: () => import('../views/PasswordView.vue'), meta: { roles: ['STYLIST', 'CASHIER'] } },
  { path: '/my-services', name: 'my-services', component: () => import('../views/MyServiceRecords.vue'), meta: { roles: ['STYLIST'] } },
  {
    path: '/login',
    name: 'login',
    component: () => import('../views/LoginView.vue'),
    meta: { isPublic: true }
  },
  {
    path: '/b/:code',
    name: 'booking',
    component: () => import('../views/BookingView.vue'),
    meta: { isPublic: true }
  },
  {
    path: '/transactions',
    name: 'transactions',
    component: () => import('../views/TransactionView.vue'),
    meta: { roles: ['ADMIN', 'MANAGER', 'CASHIER'] }
  },
  {
    path: '/members',
    name: 'members',
    component: () => import('../views/MemberView.vue'),
    meta: { roles: ['ADMIN', 'MANAGER'] }
  },
  {
    path: '/outreach',
    name: 'outreach',
    component: () => import('../views/OutreachView.vue'),
    meta: { roles: ['ADMIN', 'MANAGER'] }
  },
  {
    path: '/appointments',
    name: 'appointments',
    component: () => import('../views/AppointmentView.vue'),
    meta: { roles: ['ADMIN', 'MANAGER', 'STYLIST'] }
  },
  {
    path: '/packages',
    name: 'packages',
    component: () => import('../views/PackageView.vue'),
    meta: { roles: ['ADMIN', 'MANAGER', 'CASHIER'] }
  },
  {
    path: '/sms-notifications',
    name: 'sms-notifications',
    component: () => import('../views/SmsNotificationView.vue'),
    meta: { roles: ['ADMIN'] }
  },
  {
    path: '/reports',
    name: 'reports',
    component: () => import('../views/ReportView.vue'),
    meta: { roles: ['ADMIN', 'MANAGER'] }
  },
  {
    path: '/salaries',
    name: 'salaries',
    component: () => import('../views/SalaryView.vue'),
    meta: { roles: ['ADMIN', 'MANAGER'] }
  },
  {
    path: '/member-migrations',
    name: 'member-migrations',
    component: () => import('../views/MemberMigrationView.vue'),
    meta: { roles: ['ADMIN'] }
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('../views/SettingsView.vue'),
    // 权限元信息：只有 ADMIN 可以访问
    meta: { roles: ['ADMIN'] }
  },
  {
    path: '/',
    redirect: () => ['MANAGER', 'STYLIST'].includes(useUserStore().userRole) ? '/appointments' : '/transactions'
  },
  { 
    path: '/:pathMatch(.*)*', 
    name: 'NotFound', 
    component: () => import('../views/NotFoundView.vue') 
  }
];

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
});

// vue-router 5 风格：return 值代替 next() 回调
router.beforeEach(async (to) => {
  NProgress.start();
  const userStore = useUserStore();

  // 访问受保护页且当前未登录时，先用 httpOnly cookie 里的 refresh token 尝试续期，
  // 让"信任设备"在有效期内免去重新登录（cookie 缺失/过期则续期失败，落到下方跳登录）
  if (!to.meta.isPublic && !userStore.isLoggedIn) {
    await userStore.refreshAccessToken();
  }

  const isLoggedIn = userStore.isLoggedIn;
  const userRole = userStore.userRole;

  if (to.meta.isPublic) {
    if (isLoggedIn && to.name === 'login') return { path: '/' };
    return true;
  }

  if (!isLoggedIn) {
    return { name: 'login', query: { redirect: to.fullPath } };
  }

  if (to.meta.roles && !to.meta.roles.includes(userRole)) {
    return { name: 'NotFound', query: { unauthorized: '1' } };
  }

  return true;
});

router.afterEach(() => {
  NProgress.done();
});

export default router;
