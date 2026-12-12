import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// The tests run inside workerd, the runtime Cloudflare runs, with the
// top-level (local) settings of wrangler.jsonc. Nothing reaches Google or
// GitHub: every outbound request is answered by the test.
export default defineConfig( {
	plugins: [
		cloudflareTest( {
			wrangler: { configPath: './wrangler.jsonc' },
			miniflare: {
				// A second namespace stands in for another person's deployment.
				kvNamespaces: [ 'OAUTH_KV', 'OTHER_KV' ],
				bindings: {
					GITHUB_CLIENT_ID: 'test-client-id',
					GITHUB_CLIENT_SECRET: 'test-client-secret',
				},
			},
		} ),
	],
	test: { include: [ 'test/**/*.test.ts' ] },
} );
