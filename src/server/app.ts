// The hosted server's MCP endpoint, as a Hono app. It needs only fetch and
// Web Crypto, so it is the same on every host. What differs per host is the
// entry file, which says where the settings come from and who is calling;
// the Workers entry is workers.ts.
//
// Stateless: every request gets its own MCP server and a plain JSON answer,
// so there is nothing to keep between requests.

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono, type Context, type Env as HonoEnv } from 'hono';
import { createServer, loadModules, type CallLog, type Config } from '../core/index.js';

export interface AppOptions<E extends HonoEnv> {
	// The deployment's settings, read from wherever the host keeps them.
	config( c: Context<E> ): Config;
	// Who is calling, as the host's sign-in established it. Null is refused:
	// this app never serves a request nobody signed in for.
	login( c: Context<E> ): string | null | undefined;
	log?: ( line: CallLog | { event: 'error'; error: string; at: string } ) => void;
}

export function createApp<E extends HonoEnv>( { config, login, log = ( line ) => console.log( JSON.stringify( line ) ) }: AppOptions<E> ): Hono<E> {
	const app = new Hono<E>();

	app.all( '/mcp', async ( c ) => {
		const who = login( c );
		if ( ! who ) {
			return c.json( { error: 'unauthorized', error_description: 'Sign in first.' }, 401 );
		}
		const server = createServer( { modules: loadModules( config( c ) ), login: who, log } );
		const transport = new WebStandardStreamableHTTPServerTransport( { sessionIdGenerator: undefined, enableJsonResponse: true } );
		// What the transport refuses (a missing Accept header, a body that is
		// not JSON-RPC, an unknown protocol version) is answered by the SDK
		// with its own status; this is the line that says why.
		server.onerror = ( error ) => log( { event: 'error', error: error.message, at: new Date().toISOString() } );
		await server.connect( transport );
		return await transport.handleRequest( c.req.raw );
	} );

	// A wrong setting (no key, an unknown module) is the deployment's to fix:
	// say which, in the log and in the answer. Settings never hold the key's text.
	app.onError( ( error, c ) => {
		log( { event: 'error', error: error.message, at: new Date().toISOString() } );
		return c.json( { error: 'server_error', error_description: error.message }, 500 );
	} );

	return app;
}
