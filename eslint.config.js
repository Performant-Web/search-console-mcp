import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
	// .github/scripts are copied from the factory and tested by checks.yml.
	{ ignores: [ 'dist/', '.wrangler/', 'worker-configuration.d.ts', 'node_modules/', '.github/', 'src/env.d.ts' ] },
	js.configs.recommended,
	...tseslint.configs.recommended,
	{
		rules: {
			'@typescript-eslint/no-unused-vars': [ 'error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' } ],
			'@typescript-eslint/consistent-type-imports': [ 'error', { fixStyle: 'inline-type-imports' } ],
			'no-console': [ 'error', { allow: [ 'log' ] } ],
		},
	},
);
