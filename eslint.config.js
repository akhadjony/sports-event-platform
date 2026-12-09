// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Architecture boundaries (hexagonal layering), enforced by the linter rather than by convention:
 *
 *   domain  <-  application  <-  infrastructure
 *                    ^
 *                   http
 *
 * Only the composition root and the process entrypoints may wire layers together.
 */
const layer = (
  /** @type {string[]} */ forbiddenLayers,
  /** @type {string[]} */ forbiddenPackages,
) => ({
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        ...forbiddenLayers.map((name) => ({
          group: [`**/${name}/**`],
          message: `This layer must not depend on "${name}". See docs/architecture.md.`,
        })),
        ...(forbiddenPackages.length > 0
          ? [
              {
                group: forbiddenPackages,
                message: 'This layer must stay free of I/O and framework dependencies.',
              },
            ]
          : []),
      ],
    },
  ],
});

export default defineConfig(
  {
    ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'src/infrastructure/db/db-types.ts'],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/consistent-type-definitions': ['error', 'interface'],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: true },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.test.ts', 'src/**/*.test-d.ts'],
    rules: {
      '@typescript-eslint/explicit-module-boundary-types': 'error',
    },
  },
  {
    files: ['src/domain/**/*.ts'],
    rules: layer(
      ['application', 'infrastructure', 'http'],
      ['node:*', 'kysely', 'kysely/*', 'pg', 'fastify', 'fastify-*', '@fastify/*', 'zod', 'zod/*'],
    ),
  },
  {
    files: ['src/application/**/*.ts'],
    rules: layer(
      ['infrastructure', 'http'],
      ['kysely', 'kysely/*', 'pg', 'fastify', 'fastify-*', '@fastify/*'],
    ),
  },
  {
    files: ['src/http/**/*.ts'],
    rules: layer(['infrastructure'], ['kysely', 'kysely/*', 'pg']),
  },
  {
    files: ['src/infrastructure/**/*.ts'],
    rules: layer(['http'], ['fastify', 'fastify-*', '@fastify/*']),
  },
  {
    files: ['**/*.test.ts', '**/*.test-d.ts', 'test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    files: ['scripts/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
);
