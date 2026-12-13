import { generateKeyPairSync } from 'node:crypto';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// A service account key made for this run and never written anywhere, so
// that the Worker has one bound the way a deployment does.
const throwawayKey = JSON.stringify( {
	type: 'service_account',
	client_email: 'reader@example.iam.gserviceaccount.com',
	private_key: generateKeyPairSync( 'rsa', { modulusLength: 2048 } ).privateKey.export( { type: 'pkcs8', format: 'pem' } ),
	token_uri: 'https://oauth2.googleapis.com/token',
} );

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
								GOOGLE_SERVICE_ACCOUNT_KEY: throwawayKey,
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
