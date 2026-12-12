// The Workers entry end to end, in workerd: registration, consent, the
// GitHub sign-in, tokens and the MCP endpoint. GitHub and Google are
// answered by the test.

import { createExecutionContext, reset, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetTokens } from '../../src/core/google.js';
import { forgetSites } from '../../src/core/search-console/client.js';
import { redirectAllowed } from '../../src/server/signin.js';
import worker from '../../src/server/workers.js';
import { SITES, SITES_ROUTE, fakeFetch, googleToken, json, serviceAccountKey, sitesList, type FakeFetch } from '../helpers.js';

const ORIGIN = 'https://signals.example.com';
const TOOLS = [ 'sites', 'search_analytics', 'compare_periods', 'page_history', 'top_movers', 'inspect_url', 'sitemaps_list', 'sitemaps_get', 'sitemaps_submit', 'site_info' ];
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

let net: FakeFetch;
let testEnv: Env;
const logs: Record<string, unknown>[] = [];

// Who GitHub says signed in.
let githubUser = { id: 583231, login: 'octocat' };

beforeEach( async () => {
	// Empty KV: no test sees another's clients or grants.
	await reset();
	forgetTokens();
	forgetSites();
	logs.length = 0;
	githubUser = { id: 583231, login: 'octocat' };
	net = fakeFetch( [
		[ 'github.com/login/oauth/access_token', json( { access_token: 'gho_once', token_type: 'bearer' } ) ],
		[ 'api.github.com/user', () => json( githubUser ) ],
		[ 'oauth2.googleapis.com/token', googleToken() ],
		[ SITES_ROUTE, sitesList() ],
		[ 'searchAnalytics/query', json( { rows: [ { keys: [ 'wp cron' ], clicks: 1, impressions: 9, ctr: 0.11, position: 4 } ] } ) ],
	] );
	vi.spyOn( globalThis, 'fetch' ).mockImplementation( net.fetch );
	vi.spyOn( console, 'log' ).mockImplementation( ( line: unknown ) => {
		try {
			logs.push( JSON.parse( String( line ) ) as Record<string, unknown> );
		} catch {
			// Not one of ours.
		}
	} );
	testEnv = { ...env, GOOGLE_SERVICE_ACCOUNT_KEY: await serviceAccountKey() };
} );

afterEach( () => {
	vi.restoreAllMocks();
	vi.useRealTimers();
} );

async function send( request: Request, e: Env = testEnv ): Promise<Response> {
	const ctx = createExecutionContext();
	const res = await worker.fetch( request, e, ctx );
	await waitOnExecutionContext( ctx );
	return res;
}

const cookies = ( res: Response ): string => res.headers.getSetCookie().map( ( c ) => c.split( ';' )[ 0 ] ).join( '; ' );

async function s256( verifier: string ): Promise<string> {
	const hash = new Uint8Array( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( verifier ) ) );
	return btoa( String.fromCharCode( ...hash ) ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/, '' );
}

async function register( redirectUri = CALLBACK, e: Env = testEnv ): Promise<Response> {
	return send( new Request( `${ ORIGIN }/oauth/register`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify( { client_name: 'Claude', redirect_uris: [ redirectUri ], token_endpoint_auth_method: 'none', grant_types: [ 'authorization_code', 'refresh_token' ], response_types: [ 'code' ] } ),
	} ), e );
}

// The whole sign-in. Returns the response that ends it: a redirect back to
// the client, with a code when the login was let in.
async function signIn( e: Env = testEnv ): Promise<{ clientId: string; verifier: string; back: URL; consentHtml: string }> {
	const { client_id: clientId } = await ( await register( CALLBACK, e ) ).json() as { client_id: string };
	const verifier = 'verifier-'.padEnd( 50, 'x' );
	const authorize = new URL( `${ ORIGIN }/authorize` );
	authorize.search = new URLSearchParams( {
		response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 'client-state',
		code_challenge: await s256( verifier ), code_challenge_method: 'S256', resource: `${ ORIGIN }/mcp`,
	} ).toString();

	const page = await send( new Request( authorize ), e );
	expect( page.status ).toBe( 200 );
	const consentHtml = await page.text();
	const handle = /name="handle" value="([^"]+)"/.exec( consentHtml )![ 1 ]!;

	const approved = await send( new Request( authorize, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies( page ) },
		body: new URLSearchParams( { handle, decision: 'approve' } ),
	} ), e );
	expect( approved.status ).toBe( 302 );
	const github = new URL( approved.headers.get( 'Location' )! );
	expect( `${ github.origin }${ github.pathname }` ).toBe( 'https://github.com/login/oauth/authorize' );
	expect( github.searchParams.get( 'redirect_uri' ) ).toBe( `${ ORIGIN }/callback` );
	expect( github.searchParams.get( 'client_id' ) ).toBe( 'test-client-id' );

	const done = await send( new Request( `${ ORIGIN }/callback?code=gh-code&state=${ encodeURIComponent( github.searchParams.get( 'state' )! ) }`, { headers: { Cookie: cookies( approved ) } } ), e );
	expect( done.status ).toBe( 302 );
	return { clientId, verifier, back: new URL( done.headers.get( 'Location' )! ), consentHtml };
}

async function tokens( e: Env = testEnv ): Promise<{ access_token: string; refresh_token: string; expires_in: number; clientId: string }> {
	const { clientId, verifier, back } = await signIn( e );
	const res = await send( new Request( `${ ORIGIN }/oauth/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams( { grant_type: 'authorization_code', code: back.searchParams.get( 'code' )!, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier, resource: `${ ORIGIN }/mcp` } ),
	} ), e );
	expect( res.status ).toBe( 200 );
	return { ...( await res.json() as { access_token: string; refresh_token: string; expires_in: number } ), clientId };
}

function mcp( method: string, params: unknown, token?: string, e: Env = testEnv ): Promise<Response> {
	return send( new Request( `${ ORIGIN }/mcp`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...( token ? { Authorization: `Bearer ${ token }` } : {} ) },
		body: JSON.stringify( { jsonrpc: '2.0', id: 1, method, params } ),
	} ), e );
}

describe( 'discovery', () => {
	it( 'publishes the metadata a client needs, for this origin', async () => {
		const resource = await ( await send( new Request( `${ ORIGIN }/.well-known/oauth-protected-resource/mcp` ) ) ).json() as Record<string, unknown>;
		expect( resource ).toMatchObject( { resource: `${ ORIGIN }/mcp`, authorization_servers: [ ORIGIN ] } );
		const server = await ( await send( new Request( `${ ORIGIN }/.well-known/oauth-authorization-server` ) ) ).json() as Record<string, unknown>;
		expect( server ).toMatchObject( {
			issuer: ORIGIN, authorization_endpoint: `${ ORIGIN }/authorize`, token_endpoint: `${ ORIGIN }/oauth/token`, registration_endpoint: `${ ORIGIN }/oauth/register`,
			code_challenge_methods_supported: [ 'S256' ],
		} );
	} );
} );

describe( 'the MCP endpoint', () => {
	it( 'refuses a call with no token and points at the metadata', async () => {
		const res = await mcp( 'tools/list', {} );
		expect( res.status ).toBe( 401 );
		expect( res.headers.get( 'WWW-Authenticate' ) ).toContain( `resource_metadata="${ ORIGIN }/.well-known/oauth-protected-resource/mcp"` );
		expect( net.calls ).toHaveLength( 0 );
	} );

	it( 'refuses a made-up token', async () => {
		expect( ( await mcp( 'tools/list', {}, 'user:grant:secret' ) ).status ).toBe( 401 );
	} );

	it( 'signs in the allowed login and answers tools/list and tools/call', async () => {
		const { access_token: token, refresh_token: refresh, expires_in: expires } = await tokens();
		expect( refresh ).toBeTruthy();
		expect( expires ).toBeLessThanOrEqual( 3600 );

		const init = await ( await mcp( 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, token ) ).json() as { result: { serverInfo: { name: string }; capabilities: unknown } };
		expect( init.result.serverInfo.name ).toBe( 'sitesignals' );
		expect( init.result.capabilities ).toEqual( { tools: {} } );

		const list = await ( await mcp( 'tools/list', {}, token ) ).json() as { result: { tools: { name: string }[] } };
		expect( list.result.tools.map( ( t ) => t.name ) ).toEqual( TOOLS );

		const sites = await ( await mcp( 'tools/call', { name: 'sites', arguments: {} }, token ) ).json() as { result: { content: { text: string }[] } };
		expect( JSON.parse( sites.result.content[ 0 ]!.text ) ).toEqual( { siteEntry: SITES } );

		const call = await ( await mcp( 'tools/call', { name: 'search_analytics', arguments: { siteUrl: 'https://shop.example.org/', dimensions: [ 'query' ], startDate: '2026-11-13', endDate: '2026-12-10' } }, token ) ).json() as { result: { content: { text: string }[]; isError?: boolean } };
		expect( call.result.isError ).toBeUndefined();
		expect( JSON.parse( call.result.content[ 0 ]!.text ) ).toEqual( { rows: [ { keys: [ 'wp cron' ], clicks: 1, impressions: 9, ctr: 0.11, position: 4 } ] } );
		// The property in the request to Google is the one asked for.
		expect( net.to( 'searchAnalytics' )[ 0 ]!.url ).toContain( encodeURIComponent( 'https://shop.example.org/' ) );

		const line = logs.find( ( l ) => l.event === 'tool' && l.tool === 'search_analytics' )!;
		expect( line ).toMatchObject( { tool: 'search_analytics', login: 'octocat', google: 200, ok: true, params: { dimensions: [ 'query' ] } } );
		expect( JSON.stringify( logs ) ).not.toContain( token );
		expect( JSON.stringify( logs ) ).not.toMatch( /gho_once|google-token/ );
	} );

	it( 'refuses a write without confirm through the endpoint too', async () => {
		const { access_token: token } = await tokens();
		const call = await ( await mcp( 'tools/call', { name: 'sitemaps_submit', arguments: { siteUrl: 'sc-domain:example.com', feedpath: 'https://example.com/sitemap.xml' } }, token ) ).json() as { result: { content: { text: string }[]; isError?: boolean } };
		expect( call.result.isError ).toBe( true );
		expect( call.result.content[ 0 ]!.text ).toMatch( /was not run/ );
		expect( net.to( 'googleapis.com' ) ).toHaveLength( 0 );
	} );

	it( 'refuses a site the service account cannot read, through the endpoint too', async () => {
		const { access_token: token } = await tokens();
		const call = await ( await mcp( 'tools/call', { name: 'search_analytics', arguments: { siteUrl: 'sc-domain:other.com' } }, token ) ).json() as { result: { content: { text: string }[]; isError?: boolean } };
		expect( call.result.isError ).toBe( true );
		expect( call.result.content[ 0 ]!.text ).toMatch( /^Refused\. siteUrl: "sc-domain:other\.com" is not a property this service account can read.*It can read: sc-domain:example\.com, https:\/\/shop\.example\.org\/\./ );
		expect( net.to( 'searchAnalytics' ) ).toHaveLength( 0 );
		expect( logs.find( ( l ) => l.event === 'tool' ) ).toMatchObject( { tool: 'search_analytics', login: 'octocat', ok: false } );
	} );

	it( 'keeps sitemaps_delete off unless the deployment sets ALLOW_WRITES=true', async () => {
		const { access_token: token } = await tokens();
		const args = { name: 'sitemaps_delete', arguments: { siteUrl: 'sc-domain:example.com', feedpath: 'https://example.com/sitemap.xml', confirm: true } };
		const off = await ( await mcp( 'tools/call', args, token ) ).json() as { result: { content: { text: string }[]; isError?: boolean } };
		expect( off.result.isError ).toBe( true );
		expect( off.result.content[ 0 ]!.text ).toMatch( /switched off in this deployment/ );
		expect( net.to( 'googleapis.com' ) ).toHaveLength( 0 );

		const on = { ...testEnv, ALLOW_WRITES: 'true' };
		const list = await ( await mcp( 'tools/list', {}, token, on ) ).json() as { result: { tools: { name: string; annotations: { destructiveHint: boolean } }[] } };
		expect( list.result.tools.find( ( t ) => t.name === 'sitemaps_delete' )?.annotations.destructiveHint ).toBe( true );
	} );

	it( 'answers a wrong setting with what to fix, and logs it', async () => {
		const { access_token: token } = await tokens();
		const res = await mcp( 'tools/list', {}, token, { ...testEnv, MODULES: 'search-console,ga4' } );
		expect( res.status ).toBe( 500 );
		expect( await res.json() ).toEqual( { error: 'server_error', error_description: 'MODULES: "ga4" is not a module of this version. It has: search-console.' } );
		expect( logs.find( ( l ) => l.event === 'error' ) ).toMatchObject( { error: expect.stringContaining( 'MODULES' ) as string } );
	} );

	it( 'refuses an expired token, and a refresh gets a new one', async () => {
		const { access_token: token, refresh_token: refresh, clientId } = await tokens();
		vi.useFakeTimers( { now: Date.now() + 2 * 3600_000, toFake: [ 'Date' ] } );
		expect( ( await mcp( 'tools/list', {}, token ) ).status ).toBe( 401 );
		const res = await send( new Request( `${ ORIGIN }/oauth/token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams( { grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId } ),
		} ) );
		const fresh = await res.json() as { access_token: string };
		expect( ( await mcp( 'tools/list', {}, fresh.access_token ) ).status ).toBe( 200 );
	} );

	it( 'refuses a token issued by another deployment', async () => {
		// The other deployment has its own KV namespace.
		const other = { ...testEnv, OAUTH_KV: ( env as unknown as { OTHER_KV: KVNamespace } ).OTHER_KV };
		const { access_token: theirs } = await tokens( other );
		expect( ( await mcp( 'tools/list', {}, theirs, other ) ).status ).toBe( 200 );
		expect( ( await mcp( 'tools/list', {}, theirs ) ).status ).toBe( 401 );
	} );
} );

describe( 'sign-in', () => {
	it( 'shows who is asking and where access goes, escaped', async () => {
		const { consentHtml } = await signIn();
		expect( consentHtml ).toContain( 'Allow Claude to use this sitesignals server?' );
		expect( consentHtml ).toContain( '<strong>claude.ai</strong>' );
	} );

	it( 'refuses any other GitHub login, logs it and stores nothing about it', async () => {
		githubUser = { id: 42, login: 'someone-else' };
		const { back } = await signIn();
		expect( `${ back.origin }${ back.pathname }` ).toBe( CALLBACK );
		expect( back.searchParams.get( 'error' ) ).toBe( 'access_denied' );
		expect( back.searchParams.get( 'code' ) ).toBeNull();
		expect( back.searchParams.get( 'state' ) ).toBe( 'client-state' );
		expect( logs.find( ( l ) => l.event === 'signin_refused' ) ).toMatchObject( { login: 'someone-else' } );
		const stored = await testEnv.OAUTH_KV.list();
		expect( stored.keys.filter( ( k ) => /^(grant|token):/.test( k.name ) ) ).toEqual( [] );
		expect( JSON.stringify( stored.keys ) ).not.toContain( 'someone-else' );
	} );

	it( 'lets nobody in while no login is named', async () => {
		for ( const login of [ '', '   ' ] ) {
			const { back } = await signIn( { ...testEnv, ALLOWED_GITHUB_LOGIN: login } );
			expect( back.searchParams.get( 'error' ) ).toBe( 'access_denied' );
			expect( back.searchParams.get( 'code' ) ).toBeNull();
		}
	} );

	it( 'matches the allowed login whatever its capitals', async () => {
		githubUser = { id: 583231, login: 'OctoCat' };
		expect( ( await signIn() ).back.searchParams.get( 'code' ) ).toBeTruthy();
	} );

	it( 'sends the person back with access_denied when they cancel', async () => {
		const { client_id: clientId } = await ( await register() ).json() as { client_id: string };
		const authorize = `${ ORIGIN }/authorize?${ new URLSearchParams( { response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 's', code_challenge: await s256( 'v'.repeat( 50 ) ), code_challenge_method: 'S256' } ) }`;
		const page = await send( new Request( authorize ) );
		const handle = /name="handle" value="([^"]+)"/.exec( await page.text() )![ 1 ]!;
		const denied = await send( new Request( authorize, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies( page ) }, body: new URLSearchParams( { handle, decision: 'deny' } ) } ) );
		expect( new URL( denied.headers.get( 'Location' )! ).searchParams.get( 'error' ) ).toBe( 'access_denied' );
		expect( net.calls ).toHaveLength( 0 );
	} );

	it( 'refuses a consent form posted without the page\'s cookie', async () => {
		const { client_id: clientId } = await ( await register() ).json() as { client_id: string };
		const authorize = `${ ORIGIN }/authorize?${ new URLSearchParams( { response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 's', code_challenge: await s256( 'v'.repeat( 50 ) ), code_challenge_method: 'S256' } ) }`;
		const page = await send( new Request( authorize ) );
		const handle = /name="handle" value="([^"]+)"/.exec( await page.text() )![ 1 ]!;
		const forged = await send( new Request( authorize, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams( { handle, decision: 'approve' } ) } ) );
		expect( forged.status ).toBe( 400 );
		expect( forged.headers.get( 'Location' ) ).toBeNull();
	} );

	it( 'only registers Claude and apps on this computer', async () => {
		expect( ( await register( 'https://evil.example/callback' ) ).status ).toBe( 400 );
		expect( ( await register( 'http://localhost:53124/callback' ) ).status ).toBe( 201 );
		expect( redirectAllowed( 'https://claude.ai/api/mcp/auth_callback' ) ).toBe( true );
		expect( redirectAllowed( 'https://claude.com/api/mcp/auth_callback' ) ).toBe( true );
		expect( redirectAllowed( 'http://127.0.0.1:8123/cb' ) ).toBe( true );
		expect( redirectAllowed( 'https://claude.ai.evil.example/api/mcp/auth_callback' ) ).toBe( false );
		expect( redirectAllowed( 'https://claude.ai/other' ) ).toBe( false );
		expect( redirectAllowed( 'http://example.com/cb' ) ).toBe( false );
		expect( redirectAllowed( 'not a url' ) ).toBe( false );
	} );

	it( 'answers discovery and registration quickly', async () => {
		const started = Date.now();
		await send( new Request( `${ ORIGIN }/.well-known/oauth-authorization-server` ) );
		await register();
		expect( Date.now() - started ).toBeLessThan( 10_000 );
	} );
} );
