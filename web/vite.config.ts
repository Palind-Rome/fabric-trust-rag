/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // 与仓库根目录的 .env / .env.example 共用同一份配置（仅 VITE_ 前缀变量会暴露给浏览器）
  envDir: '..',
  server: {
    port: 5173,
    // 端口被占用时直接报错，避免悄悄换端口后与后端 CORS_ORIGINS 不一致
    strictPort: true,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.{ts,mjs}'],
  },
});
