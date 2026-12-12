// search-console-mcp: one Claude connector, one Search Console property.
//
//   /mcp                     the MCP endpoint (needs a token this Worker issued)
//   /authorize, /callback    consent, then GitHub sign-in for the one allowed login
//   /oauth/token, /oauth/register, /.well-known/…   answered by the OAuth library
//   cron                     the daily pull of the numbers into the data repo
//
// Config and secrets: wrangler.jsonc and README.md.

import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { handleDefault, redirectAllowed, type Props } from './auth/handler';
import { google } from './google';
import { handleMcp } from './mcp/handler';
import { appJwt, dataRepo, installationToken, splitRepo } from './pull/github';
import { propertyFolder } from './pull/plan';
import { runPull } from './pull/run';
import { readSitemaps } from './pull/sitemap';

const BACKFILL_KEY = 'pull:backfill';

function mcpHandler( request: Request, env: Env, ctx: ExecutionContext ): Promise<Response> {
	const props = ( ctx as ExecutionContext & { props?: Props } ).props;
	return handleMcp( request, {
		google: google( { saKey: env.GOOGLE_SA_KEY, siteUrl: env.SITE_URL } ),
		login: props?.login ?? '',
		log: ( line ) => console.log( JSON.stringify( line ) ),
	} );
}

// The provider needs this Worker's own address (its tokens are bound to
// `<origin>/mcp`), so it is built on the first request to each origin.
const providers = new Map<string, OAuthProvider<Env>>();

function provider( origin: string ): OAuthProvider<Env> {
	let p = providers.get( origin );
	if ( ! p ) {
		p = new OAuthProvider<Env>( {
			apiRoute: '/mcp',
			apiHandler: { fetch: mcpHandler },
			defaultHandler: { fetch: ( request, env ) => handleDefault( request, env ) },
			authorizeEndpoint: '/authorize',
			tokenEndpoint: '/oauth/token',
			clientRegistrationEndpoint: '/oauth/register',
			clientIdMetadataDocumentEnabled: true,
			resourceMetadata: { resource: `${ origin }/mcp`, authorization_servers: [ origin ] },
			// A client that could never be sent back to is not registered at all.
			clientRegistrationCallback: ( { clientMetadata } ) => {
				const uris = ( clientMetadata as { redirect_uris?: unknown } ).redirect_uris;
				if ( Array.isArray( uris ) && uris.length > 0 && uris.every( ( u ) => typeof u === 'string' && redirectAllowed( u ) ) ) {
					return;
				}
				return { code: 'invalid_redirect_uri', description: 'This deployment only registers Claude (claude.ai) and apps on this computer.' };
			},
		} );
		providers.set( origin, p );
	}
	return p;
}

const number = ( value: string | undefined, fallback: number ): number => {
	const n = Number( value );
	return value !== undefined && value !== '' && Number.isFinite( n ) && n >= 0 ? Math.floor( n ) : fallback;
};

async function pull( scheduledTime: number, env: Env ): Promise<void> {
	if ( ! env.DATA_REPO ) {
		return; // The daily pull is off for this deployment.
	}
	const hour = new Date( scheduledTime ).getUTCHours();
	const mode = hour === number( env.PULL_HOUR_UTC, 11 ) ? 'daily' : 'backfill';
	const flag = `done:${ propertyFolder( env.SITE_URL ) }`;
	if ( mode === 'backfill' && await env.OAUTH_KV.get( BACKFILL_KEY ) === flag ) {
		return;
	}
	const at = new Date( scheduledTime ).toISOString();
	try {
		const { owner, repo } = splitRepo( env.DATA_REPO );
		const token = await installationToken( { jwt: await appJwt( { appId: env.DATA_APP_ID, privateKey: env.DATA_APP_PRIVATE_KEY } ), owner, repo } );
		const result = await runPull( {
			mode,
			now: scheduledTime,
			google: google( { saKey: env.GOOGLE_SA_KEY, siteUrl: env.SITE_URL } ),
			repo: dataRepo( { token, owner, repo, branch: env.DATA_BRANCH || 'main' } ),
			config: {
				rowLimit: Math.min( 25000, Math.max( 1, number( env.ROW_LIMIT, 1000 ) ) ),
				inspectPerDay: number( env.INSPECT_PER_DAY, 20 ),
				backfillDays: number( env.BACKFILL_DAYS_PER_RUN, 6 ),
			},
			sitemaps: ( paths ) => readSitemaps( paths, fetch ),
		} );
		if ( mode === 'backfill' && result.complete ) {
			await env.OAUTH_KV.put( BACKFILL_KEY, flag );
		}
		console.log( JSON.stringify( { event: 'pull', ok: true, at, ...result } ) );
	} catch ( e ) {
		// One line for the log, then fail the invocation so it shows as an
		// error in the Cloudflare dashboard.
		console.log( JSON.stringify( { event: 'pull', ok: false, at, mode, error: ( e as Error ).message } ) );
		throw e;
	}
}

export default {
	fetch( request: Request, env: Env, ctx: ExecutionContext ): Promise<Response> {
		return provider( new URL( request.url ).origin ).fetch( request, env, ctx );
	},
	async scheduled( controller: ScheduledController, env: Env ): Promise<void> {
		await pull( controller.scheduledTime, env );
	},
} satisfies ExportedHandler<Env>;
