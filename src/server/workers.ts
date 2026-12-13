// The Cloudflare Workers entry.
//
//   /mcp                     the MCP endpoint (needs a token this Worker issued)
//   /authorize, /callback    consent, then GitHub sign-in for the one allowed login
//   /oauth/token, /oauth/register, /.well-known/…   answered by the OAuth library
//
// Settings and secrets: wrangler.jsonc and README.md.

import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { createApp } from './app.js';
import { redirectAllowed, settings, signIn, type Props } from './signin.js';

const mcp = createApp<{ Bindings: Env }>( {
	config: ( c ) => settings( c.env ),
	// Set by the OAuth library from the token, after it has checked it.
	login: ( c ) => ( c.executionCtx as ExecutionContext & { props?: Props } ).props?.login,
} );

// The provider needs this Worker's own address (its tokens are bound to
// `<origin>/mcp`), so it is built on the first request to each origin.
const providers = new Map<string, OAuthProvider<Env>>();

function provider( origin: string ): OAuthProvider<Env> {
	let p = providers.get( origin );
	if ( ! p ) {
		p = new OAuthProvider<Env>( {
			apiRoute: '/mcp',
			apiHandler: { fetch: ( request, env, ctx ) => Promise.resolve( mcp.fetch( request, env, ctx ) ) },
			defaultHandler: { fetch: ( request, env, ctx ) => Promise.resolve( signIn.fetch( request, env, ctx ) ) },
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
				return { code: 'invalid_redirect_uri', description: 'This server only registers Claude (claude.ai) and apps on this computer.' };
			},
		} );
		providers.set( origin, p );
	}
	return p;
}

export default {
	// The one place every request passes. An error thrown past the handlers
	// (inside the OAuth library: reading the token or its grant from KV,
	// opening the grant's props; or anything the handlers let through) would
	// otherwise be a bare 500 with no line saying why.
	async fetch( request: Request, env: Env, ctx: ExecutionContext ): Promise<Response> {
		const url = new URL( request.url );
		try {
			return await provider( url.origin ).fetch( request, env, ctx );
		} catch ( error ) {
			const message = ( error instanceof Error ? error.message : String( error ) ) || 'unknown error';
			console.log( JSON.stringify( { event: 'error', where: `${ request.method } ${ url.pathname }`, error: message, at: new Date().toISOString() } ) );
			// The MCP endpoint says what failed; the sign-in pages point at the log.
			const said = url.pathname === '/mcp' ? message : 'Something went wrong on this server. Its log has the reason.';
			return Response.json( { error: 'server_error', error_description: said }, { status: 500, headers: { 'Cache-Control': 'no-store' } } );
		}
	},
} satisfies ExportedHandler<Env>;
