import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Two sets of tests. Nothing in either reaches Google or GitHub: every
// outbound request is answered by the test.
//   workers: the core and the hosted server, inside workerd, the runtime
//            Cloudflare runs.
//   node:    bin/stdio.mjs, started as a real program by a real MCP client.
export default defineConfig( {
	test: {
		projects: [
			{
				plugins: [
					cloudflareTest( {
						wrangler: { configPath: './wrangler.jsonc' },
						miniflare: {
							// A second namespace stands in for another person's deployment.
							kvNamespaces: [ 'OAUTH_KV', 'OTHER_KV' ],
							bindings: {
								GITHUB_CLIENT_ID: 'test-client-id',
								GITHUB_CLIENT_SECRET: 'test-client-secret',
								ALLOWED_GITHUB_LOGIN: 'octocat',
							},
						},
					} ),
				],
				test: { name: 'workers', include: [ 'test/core/**/*.test.ts', 'test/server/**/*.test.ts' ] },
			},
			{ test: { name: 'node', environment: 'node', include: [ 'test/stdio.test.mjs' ] } },
		],
	},
} );
