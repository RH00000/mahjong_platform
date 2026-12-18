import { defineConfig } from 'vitest/config';

// One file at a time: the storage tests share one test database and wipe it before each test.
export default defineConfig({ test: { fileParallelism: false } });
