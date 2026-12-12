import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
	// .github/scripts are copied from the factory and tested by checks.yml.
	{ ignores: [ 'dist/', '.wrangler/', 'worker-configuration.d.ts', 'node_modules/', '.github/', 'src/server/env.d.ts' ] },
	js.configs.recommended,
	...tseslint.configs.recommended,
	{
		rules: {
			'@typescript-eslint/no-unused-vars': [ 'error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' } ],
			'@typescript-eslint/consistent-type-imports': [ 'error', { fixStyle: 'inline-type-imports' } ],
			'no-console': [ 'error', { allow: [ 'log' ] } ],
		},
	},
	{
		// The core runs anywhere: web standards and the MCP SDK only.
		files: [ 'src/core/**' ],
		rules: {
			'no-console': 'error',
			'no-restricted-imports': [ 'error', { patterns: [
				{ group: [ 'node:*', 'cloudflare:*', '@cloudflare/*', 'hono', 'hono/*' ], message: 'src/core uses web standard APIs only, so it runs on every host.' },
				{ group: [ '../server/*', '../../server/*' ], message: 'src/core does not depend on a host.' },
			] } ],
			'no-restricted-globals': [ 'error', 'process', 'Buffer', '__dirname', 'require' ],
		},
	},
	{
		// Plain Node programs: the stdio entry and what tests it.
		files: [ 'bin/**', 'test/**/*.mjs' ],
		languageOptions: { globals: { console: 'readonly', fetch: 'writable', Response: 'readonly', Request: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', crypto: 'readonly', btoa: 'readonly', atob: 'readonly', setTimeout: 'readonly', globalThis: 'readonly' } },
	},
);
